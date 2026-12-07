"""Поиск и выбор потока. Подписанные CDN-ссылки запрашиваются в момент просмотра."""
import json
import os
import re
import time
from threading import Lock
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class VideoError(Exception):
    retryable = True


class ConfigurationError(VideoError):
    retryable = False


class QualityUnavailable(VideoError):
    code = "quality_unavailable"

    def __init__(self):
        super().__init__("Для этого ролика недоступно выбранное качество.")


class LiveUnavailable(VideoError):
    code = "live_unavailable"
    retryable = False

    def __init__(self):
        super().__init__("RUTUBE не открыл этот эфир для вашего подключения.")


HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; Lampa Showoff/1.0)"}
LIMIT = 20
RUTUBE_ID = re.compile(r"[0-9a-f]{32}")
RUTUBE_TV_LIST = "https://rutube.ru/api/v2/video/stream/tvbroadcastinfo/?tvprogramm=false&alias=all&category=1&per_page=300&page="
RUTUBE_LIVE_DENIED = {401, 403, 404, 410, 451}
VK_ID = re.compile(r"-?[1-9][0-9]*_[1-9][0-9]*")
VK_EMBED_HOSTS = {"vk.com", "vk.ru", "vkvideo.ru"}
VK_GUEST_CLIENT_ID = "52461373"
VK_GUEST_QUERY = urlencode({"v": "5.282", "client_id": VK_GUEST_CLIENT_ID})
VK_GUEST_LOCK = Lock()
vk_guest_session = None


def is_vk_embed(url):
    return (url.scheme == "https" and url.hostname in VK_EMBED_HOSTS
            and url.username is None and url.port in (None, 443) and url.path == "/video_ext.php")


class ProviderRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        source = urlsplit(req.full_url)
        target = urlsplit(newurl)
        same_origin = (target.scheme, target.netloc) == (source.scheme, source.netloc)
        vk_embed_redirect = req.get_method() == "GET" and is_vk_embed(source) and is_vk_embed(target)
        if not (same_origin or vk_embed_redirect):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


PROVIDER_OPENER = build_opener(ProviderRedirectHandler())


def fetch(url, form=None):
    data = urlencode(form).encode() if form is not None else None
    with PROVIDER_OPENER.open(Request(url, data=data, headers=HEADERS), timeout=12) as response:
        body = response.read(6 * 1024 * 1024 + 1)
        if len(body) > 6 * 1024 * 1024:
            raise VideoError("Слишком большой ответ источника.")
        return body


def fetch_json(url, form=None):
    try:
        payload = json.loads(fetch(url) if form is None else fetch(url, form))
    except ValueError as error:
        raise VideoError("Источник вернул неверный JSON.") from error
    if not isinstance(payload, dict):
        raise VideoError("Источник вернул неверный JSON.")
    return payload


def vk_guest_token(rejected=None):
    global vk_guest_session
    with VK_GUEST_LOCK:
        if vk_guest_session is not None:
            token, expires_at = vk_guest_session
            if token != rejected and expires_at > time.time() + 60:
                return token
        vk_guest_session = None
        payload = fetch_json("https://login.vk.com/?act=get_anonym_token", {"client_id": VK_GUEST_CLIENT_ID})
        session = payload.get("data") or payload.get("response")
        if not isinstance(session, dict):
            raise VideoError("VK не открыл гостевую сессию.")
        token = session.get("access_token")
        if not isinstance(token, str) or not token:
            raise VideoError("VK не открыл гостевую сессию.")
        expires_at = session.get("expired_at")
        if isinstance(expires_at, (int, float)):
            vk_guest_session = token, expires_at
        return token


def vk_guest_call(url, params):
    token = vk_guest_token()
    payload = fetch_json(url, dict(params, access_token=token))
    error = payload.get("error")
    if isinstance(error, dict) and error.get("error_code") == 5:
        token = vk_guest_token(rejected=token)
        payload = fetch_json(url, dict(params, access_token=token))
    return payload


def vk(method, **params):
    token = os.environ.get("VK_ACCESS_TOKEN", "").strip()
    guest = not token
    field = "items"
    if token:
        payload = fetch_json("https://api.vk.com/method/video." + method,
                             dict(params, access_token=token, v="5.199"))
        error = payload.get("error")
        guest = isinstance(error, dict) and error.get("error_code") == 5
    if guest:
        if method == "search":
            url = "https://api.vkvideo.ru/method/catalog.getVideoSearchWeb2?" + VK_GUEST_QUERY
            payload = vk_guest_call(url, {"q": params["q"], "count": params["count"], "content_type": "video"})
            field = "catalog_videos"
        else:
            url = "https://api.vk.com/method/video.getByIds?" + VK_GUEST_QUERY
            payload = vk_guest_call(url, {"videos": params["videos"], "video_fields": "files"})

    error = payload.get("error")
    if isinstance(error, dict):
        code = error.get("error_code")
        if code in (5, 27, 28):
            if not guest:
                raise ConfigurationError("Укажите действующий пользовательский токен VK.")
            raise VideoError("VK отклонил гостевую сессию.")
        if code in (14, 17):
            raise ConfigurationError("VK требует подтвердить вход или пройти проверку в своём сервисе.")
        if code == 6:
            raise VideoError("Слишком много запросов к VK. Повторите позже.")
        if code in (7, 15, 30, 203, 204):
            if method == "search" and not guest:
                raise ConfigurationError("Токен VK не имеет доступа к поиску видео.")
            if method == "search":
                raise VideoError("VK ограничил гостевой поиск.")
            raise VideoError("VK ограничил доступ к этому видео.")
        if isinstance(code, int):
            raise VideoError("VK вернул ошибку %d." % code)
        raise VideoError("VK вернул ответ с неизвестной ошибкой.")
    response = payload.get("response")
    if not isinstance(response, dict):
        raise VideoError("VK вернул неверный список роликов.")
    if field == "catalog_videos" and field not in response and isinstance(response.get("catalog"), dict):
        return []
    items = response.get(field)
    if not isinstance(items, list):
        raise VideoError("VK вернул неверный список роликов.")
    if field == "catalog_videos":
        return [entry.get("video") for entry in items if isinstance(entry, dict)]
    return items


def rutube_available(video):
    return not any(video.get(key) for key in
                   ("is_paid", "is_deleted", "is_hidden", "is_locked", "is_audio"))


def rutube_channel_groups(categories):
    groups = []
    seen = {"все прямые эфиры"}
    for category in categories if isinstance(categories, list) else ():
        if not isinstance(category, dict) or category.get("id") in (1, "1"):
            continue
        name = category.get("name")
        if not isinstance(name, str):
            continue
        name = " ".join(name.split())
        key = name.casefold()
        if name and key not in seen:
            seen.add(key)
            groups.append(name)
    return groups


def rutube_channels():
    channels = {}
    for page in range(1, 6):
        feed = fetch_json(RUTUBE_TV_LIST + str(page))
        results = feed.get("results")
        if not isinstance(results, list):
            raise VideoError("RUTUBE вернул неверный список телеканалов.")
        for channel in results:
            if (not isinstance(channel, dict) or channel.get("stream_type") != "broadcast"
                    or not channel.get("is_livestream") or not rutube_available(channel)
                    or channel.get("is_adult") or channel.get("origin_type") == "ifrm"
                    or channel.get("common_subscription_product_codes")):
                continue
            channel_id = channel.get("id")
            title = channel.get("title")
            if not isinstance(channel_id, str) or not RUTUBE_ID.fullmatch(channel_id) or not isinstance(title, str):
                continue
            title = " ".join(title.split())
            if not title:
                continue
            author = channel.get("author")
            avatar = author.get("avatar_url") if isinstance(author, dict) else None
            channels.setdefault(channel_id, {
                "id": channel_id,
                "title": title,
                "thumbnail": https_thumbnail(channel.get("thumbnail_url")) or https_thumbnail(avatar),
                "groups": rutube_channel_groups(channel.get("broadcast_category")),
            })
        if not results or not feed.get("has_next"):
            break
    return list(channels.values())


def rutube_live_streams(video_id):
    try:
        payload = fetch_json("https://rutube.ru/api/play/options/%s/?format=json" % video_id)
    except HTTPError as error:
        if error.code not in RUTUBE_LIVE_DENIED:
            raise
        error.close()
        raise LiveUnavailable() from error

    access = payload.get("acl_access")
    if (payload.get("stream_type") != "broadcast" or not rutube_available(payload) or payload.get("is_adult")
            or payload.get("has_video") == 0 or payload.get("drm_token")
            or isinstance(access, dict) and access.get("allowed") in (False, "0", "false")):
        raise LiveUnavailable()
    streams = payload.get("live_streams")
    entries = streams.get("hls") if isinstance(streams, dict) else None
    urls = {}
    for entry in entries if isinstance(entries, list) else []:
        url = entry.get("url") if isinstance(entry, dict) and entry.get("is_video", True) else None
        if not web_url(url):
            continue
        parsed = urlsplit(url)
        if (parsed.scheme == "https" and parsed.port in (None, 443)
                and parsed.hostname.endswith((".rutube.ru", ".rtbcdn.ru"))
                and parsed.path.lower().endswith(".m3u8")):
            urls[url] = None
    if not urls:
        raise LiveUnavailable()
    return list(urls)


def vk_available(video):
    flags = ("is_private", "is_deleted", "content_restricted", "processing", "converting", "upcoming")
    return video.get("can_view") not in (0, "0") and not any(video.get(key) for key in flags)


def positive_int(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,9}", value.strip()):
        value = int(value)
    if type(value) is int and value > 0:
        return value


def https_thumbnail(value):
    return value if web_url(value) and urlsplit(value).scheme == "https" else ""


def vk_thumbnail(video):
    for key in ("image", "first_frame"):
        images = video.get(key)
        if not isinstance(images, list):
            continue
        candidates = []
        for image in images:
            if not isinstance(image, dict):
                continue
            url = https_thumbnail(image.get("url"))
            if url:
                width = positive_int(image.get("width")) or 0
                height = positive_int(image.get("height")) or 0
                candidates.append((width < 320, abs(width - 320), abs(width * 9 - height * 16), url))
        if candidates:
            return min(candidates, key=lambda image: image[:3])[3]
    return ""


def video_metadata(video, source):
    thumbnail = https_thumbnail(video.get("thumbnail_url")) if source == "rutube" else vk_thumbnail(video)
    fields = {"thumbnail": thumbnail}
    for key in ("season", "episode"):
        value = positive_int(video.get(key))
        if value is not None:
            fields[key] = value
    title = video.get("episode_title")
    if isinstance(title, str) and title.strip():
        fields["episodeTitle"] = title.strip()
    return fields


def search(source, query):
    result = []
    seen = set()
    if source == "rutube":
        params = urlencode({"query": query, "perpage": LIMIT})
        videos = fetch_json("https://rutube.ru/api/search/video/?" + params).get("results")
    else:
        videos = vk("search", q=query, sort=2, count=LIMIT, adult=0)
    if not isinstance(videos, list):
        raise VideoError("Источник вернул неверный список роликов.")
    for video in videos:
        if not isinstance(video, dict):
            continue
        if source == "rutube":
            video_id = str(video.get("id", ""))
            if (not RUTUBE_ID.fullmatch(video_id) or not rutube_available(video)
                    or video.get("is_livestream") is True or video.get("stream_type") == "broadcast"):
                continue
            channel = video.get("author")
            author = channel.get("name") if isinstance(channel, dict) else ""
        else:
            video_id = "%s_%s" % (video.get("owner_id"), video.get("id"))
            if not VK_ID.fullmatch(video_id) or not vk_available(video) or video.get("live") in (1, "1"):
                continue
            author = video.get("owner_name")
        title = video.get("title")
        if video_id not in seen and isinstance(title, str) and title.strip():
            result.append({"id": video_id, "title": title.strip(), "author": author or "",
                           "duration": video.get("duration") or 0, **video_metadata(video, source)})
            seen.add(video_id)
        if len(result) == LIMIT:
            break
    return result


def web_url(value):
    if not isinstance(value, str) or re.search(r"[\x00-\x20\x7f]", value):
        return False
    try:
        parts = urlsplit(value)
        return (parts.scheme in ("https", "http") and parts.hostname is not None
                and parts.username is None and (parts.port is None or parts.port > 0))
    except ValueError:
        return False


def vk_stream(files):
    if not isinstance(files, dict):
        return None
    for key in ("hls_fmp4", "hls", "hls_url", "hls_ondemand"):
        if web_url(files.get(key)):
            return files[key], "m3u8"
    for height in (2160, 1440, 1080, 720, 480, 360, 240, 144):
        for key in ("mp4_%d" % height, "url%d" % height, "cache%d" % height):
            if web_url(files.get(key)):
                return files[key], "mp4"


def vk_embed_stream(player):
    if not web_url(player) or not is_vk_embed(urlsplit(player)):
        return None
    html = fetch(player).decode("utf-8", "replace")
    decoder = json.JSONDecoder()
    for match in re.finditer(r"\bplayerParams\s*=\s*(?=\{)", html):
        try:
            options, _ = decoder.raw_decode(html, match.end())
        except ValueError:
            continue
        entries = options.get("params")
        if not isinstance(entries, list):
            continue
        for entry in entries:
            direct = vk_stream(entry)
            if direct:
                return direct


def rutube_sources(video_id):
    payload = fetch_json("https://rutube.ru/api/play/options/%s/?format=json" % video_id)
    access = payload.get("acl_access")
    if (not rutube_available(payload) or payload.get("has_video") == 0
            or isinstance(access, dict) and access.get("allowed") == 0):
        raise VideoError("RUTUBE ограничил доступ к этому видео.")
    if payload.get("drm_token"):
        raise VideoError("Для этого видео RUTUBE требует DRM.")
    options = payload.get("video_balancer")
    if not isinstance(options, dict):
        return []
    sources = {}
    for key, extension in (("m3u8", "m3u8"), ("hls", "m3u8"), ("default", None), ("mp4", "mp4")):
        url = options.get(key)
        if not web_url(url):
            continue
        detected = urlsplit(url).path.lower().rsplit(".", 1)[-1]
        if detected in ("m3u8", "mp4"):
            extension = detected
        if extension:
            sources.setdefault(url, extension)
    return list(sources.items())


def hls_lines(url):
    try:
        lines = fetch(url).decode("utf-8-sig").splitlines()
    except HTTPError as error:
        error.close()
        return []
    except (URLError, TimeoutError, UnicodeError):
        return []
    if lines and lines[0].strip() == "#EXTM3U":
        return lines
    return []


def rutube_qualities(sources):
    variants = {}
    incomplete = False
    for url, extension in sources:
        if extension != "m3u8":
            continue
        lines = hls_lines(url)
        if not any(line.startswith(("#EXT-X-STREAM-INF:", "#EXTINF:")) for line in lines):
            incomplete = True
            continue
        # Отдельные аудио и субтитры подключаются через исходный мастер-плейлист.
        if any(line.startswith("#EXT-X-MEDIA:") for line in lines):
            continue
        stream_count = sum(line.startswith("#EXT-X-STREAM-INF:") for line in lines)
        entries = [(line, child.strip()) for line, child in zip(lines, lines[1:])
                   if line.startswith("#EXT-X-STREAM-INF:") and child.strip() and not child.lstrip().startswith("#")]
        if len(entries) != stream_count:
            incomplete = True
        for line, child in entries:
            height = re.search(r"\bRESOLUTION=\d+x(\d+)\b", line, re.I)
            codecs = re.search(r'\bCODECS="([^"]+)"', line, re.I)
            if not height or not codecs or re.search(r"[:,]AUDIO=", line, re.I):
                continue
            if not all(re.search(codec, codecs[1], re.I) for codec in (r"\bavc[13]\.", r"\bmp4a\.")):
                continue
            child_url = urljoin(url, child)
            if web_url(child_url):
                children = variants.setdefault(int(height[1]), [])
                if child_url not in children:
                    children.append(child_url)
    return variants, incomplete


def vk_videos(video_id):
    owner_id, item_id = video_id.split("_")
    for video in vk("get", videos=video_id):
        if not isinstance(video, dict) or not vk_available(video):
            continue
        if str(video.get("owner_id", owner_id)) == owner_id and str(video.get("id", item_id)) == item_id:
            yield video


def vk_qualities(files):
    if not isinstance(files, dict):
        return {}
    return {int(key[4:]): url for key, url in files.items()
            if re.fullmatch(r"mp4_[1-9][0-9]{0,8}", key) and web_url(url)}


def qualities(source, video_id):
    if source == "rutube":
        heights, incomplete = rutube_qualities(rutube_sources(video_id))
        if incomplete and not heights:
            raise VideoError("Не удалось получить список качеств RUTUBE. Попробуйте ещё раз.")
    else:
        video = next(vk_videos(video_id), {})
        heights = vk_qualities(video.get("files"))
    return sorted(heights, reverse=True)


def resolve(source, video_id, quality=None):
    if source == "rutube":
        sources = rutube_sources(video_id)
        if quality is None and sources:
            return sources[0]
        if quality is not None and sources:
            variants, incomplete = rutube_qualities(sources)
            candidates = variants.get(quality, [])
            for url in candidates:
                if any(line.startswith("#EXTINF:") for line in hls_lines(url)):
                    return url, "m3u8"
            if incomplete or candidates:
                raise VideoError("Не удалось получить плейлист RUTUBE. Попробуйте ещё раз.")
            raise QualityUnavailable()
    else:
        found = False
        for video in vk_videos(video_id):
            found = True
            files = video.get("files")
            if quality is not None:
                url = vk_qualities(files).get(quality)
                if url:
                    return url, "mp4"
                continue
            direct = vk_stream(files) or vk_embed_stream(video.get("player"))
            if direct:
                return direct
        if quality is not None and found:
            raise QualityUnavailable()
    raise VideoError("Источник не выдал доступный HLS или MP4. Выберите другой ролик.")
