"""Поиск и выбор потока. Подписанные CDN-ссылки запрашиваются в момент просмотра."""
import json
import os
import re
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen


class VideoError(Exception):
    retryable = True


class ConfigurationError(VideoError):
    retryable = False


HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; Lampa Showoff/1.0)"}
LIMIT = 20
RUTUBE_ID = re.compile(r"[0-9a-f]{32}")
VK_ID = re.compile(r"-?[1-9][0-9]*_[1-9][0-9]*")


def fetch(url, form=None):
    data = urlencode(form).encode() if form is not None else None
    with urlopen(Request(url, data=data, headers=HEADERS), timeout=12) as response:
        body = response.read(6 * 1024 * 1024 + 1)
        if len(body) > 6 * 1024 * 1024:
            raise VideoError("Слишком большой ответ источника.")
        return body


def vk(method, **params):
    token = os.environ.get("VK_ACCESS_TOKEN", "").strip()
    if not token:
        raise ConfigurationError("Для поиска нужен VK_ACCESS_TOKEN на сервере.")
    payload = json.loads(fetch("https://api.vk.com/method/video." + method,
                               dict(params, access_token=token, v="5.199")))
    if "error" in payload:
        code = payload["error"].get("error_code")
        errors = {5: "Токен VK недействителен.", 6: "Слишком много запросов. Повторите позже.",
                  7: "У токена VK нет доступа к видео.", 15: "VK запретил доступ для этого токена."}
        raise VideoError(errors.get(code, "VK вернул ошибку %s." % code))
    return payload["response"]["items"]


def search(source, query):
    result = []
    seen = set()
    if source == "rutube":
        params = urlencode({"query": query, "perpage": LIMIT})
        videos = json.loads(fetch("https://rutube.ru/api/search/video/?" + params))["results"]
    else:
        videos = vk("search", q=query, sort=2, count=LIMIT, adult=0)
    for video in videos:
        if source == "rutube":
            video_id = str(video.get("id", ""))
            if not RUTUBE_ID.fullmatch(video_id) or any(video.get(key) for key in
                    ("is_paid", "is_deleted", "is_hidden", "is_locked", "is_audio")):
                continue
            author = (video.get("author") or {}).get("name", "")
        else:
            video_id = "%s_%s" % (video.get("owner_id"), video.get("id"))
            if not VK_ID.fullmatch(video_id) or video.get("is_private") or video.get("can_view") == 0:
                continue
            author = video.get("owner_name", "")
        if video_id not in seen and video.get("title"):
            result.append({"id": video_id, "title": video["title"], "author": author,
                           "duration": video.get("duration") or 0})
            seen.add(video_id)
        if len(result) == LIMIT:
            break
    return result


def web_url(value):
    return isinstance(value, str) and urlsplit(value).scheme in ("https", "http") and bool(urlsplit(value).hostname)


def vk_stream(files):
    for key in ("hls", "hls_url", "hls_ondemand"):
        if web_url(files.get(key)):
            return files[key], "m3u8"
    for height in (1080, 720, 480, 360, 240, 144, 1440, 2160):
        for key in ("mp4_%d" % height, "url%d" % height, "cache%d" % height):
            if web_url(files.get(key)):
                return files[key], "mp4"


def resolve(source, video_id):
    if source == "rutube":
        url = "https://rutube.ru/api/play/options/%s/?format=json" % video_id
        options = json.loads(fetch(url)).get("video_balancer") or {}
        for key in ("m3u8", "hls", "default"):
            value = options.get(key)
            if web_url(value):
                path = urlsplit(value).path.lower()
                if key != "default" or path.endswith(".m3u8"):
                    return value, "m3u8"
                if path.endswith(".mp4"):
                    return value, "mp4"
    else:
        videos = vk("get", videos=video_id)
        if videos and not videos[0].get("is_private") and videos[0].get("can_view") != 0:
            video = videos[0]
            direct = vk_stream(video.get("files") or {})
            if direct:
                return direct
            player = video.get("player")
            if web_url(player):
                parts = urlsplit(player)
                if parts.hostname in ("vk.com", "vk.ru", "vkvideo.ru") and parts.path == "/video_ext.php":
                    html = fetch(player).decode("utf-8", "replace")
                    match = re.search(r"\bplayerParams\s*=\s*", html)
                    if match:
                        params, _ = json.JSONDecoder().raw_decode(html[match.end():])
                        for entry in params.get("params", []):
                            direct = vk_stream(entry)
                            if direct:
                                return direct
    raise VideoError("Источник не выдал доступный HLS или MP4. Выберите другой ролик.")
