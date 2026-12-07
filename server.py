"""Локальный сервер Lampa. Запуск: python3 server.py --bind 0.0.0.0"""
import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import socket
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urljoin, urlsplit
from urllib.request import Request, urlopen

from providers import (
    HEADERS, RUTUBE_ID, VK_ID, QualityUnavailable, VideoError, positive_int, qualities, resolve, search, web_url,
)

KEY = secrets.token_bytes(32)
PLUGIN = Path(__file__).with_name("showoff.js")
MIME_HLS = "application/vnd.apple.mpegurl"
URI_ATTRIBUTE = re.compile(r'([:,]URI=")([^"]+)(")')
MAX_PLAYLIST = 8 * 1024 * 1024


def media_link(url, extension, expiry):
    data = json.dumps([url, expiry], separators=(",", ":")).encode()
    encoded = base64.urlsafe_b64encode(data).rstrip(b"=").decode()
    name = encoded + "." + extension
    signature = hmac.new(KEY, name.encode(), hashlib.sha256).hexdigest()[:32]
    return signature + "." + name


def unpack_link(name):
    signature, encoded, ext = name.split(".")
    expected = hmac.new(KEY, (encoded + "." + ext).encode(), hashlib.sha256).hexdigest()[:32]
    if not hmac.compare_digest(signature, expected):
        raise ValueError()
    url, expiry = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    if expiry <= time.time():
        raise VideoError("Ссылка истекла. Откройте ролик заново.")
    return url, ext, expiry


def rewrite_playlist(body, base, expiry):
    lines = body.decode("utf-8-sig").splitlines()
    if not lines or lines[0].strip() != "#EXTM3U":
        raise VideoError("Источник вернул неверный плейлист.")

    def child(value, playlist=False):
        url = urljoin(base, value)
        if not web_url(url):  # Например, data: URI ключа.
            return value
        suffix = Path(urlsplit(url).path).suffix.lower().lstrip(".")
        ext = suffix if re.fullmatch(r"[a-z0-9]{1,6}", suffix) else "bin"
        if playlist:
            ext = "m3u8"
        return media_link(url, ext, expiry)

    variant = False
    for i, line in enumerate(lines):
        if line.startswith("#"):
            playlist = line.startswith(("#EXT-X-MEDIA:", "#EXT-X-I-FRAME-STREAM-INF:", "#EXT-X-RENDITION-REPORT:"))
            lines[i] = URI_ATTRIBUTE.sub(lambda m: m[1] + child(m[2], playlist) + m[3], line)
            if line.startswith("#EXT-X-STREAM-INF:"):
                variant = True
        elif line.strip():
            lines[i] = child(line.strip(), variant)
            variant = False
    return ("\n".join(lines) + "\n").encode()


class Handler(BaseHTTPRequestHandler):
    def log_request(self, code="-", size="-"):
        # Подписанные адреса CDN могут содержать временные ключи.
        pass

    def headers_for(self, status, mime, size=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
        self.send_header("Cache-Control", "no-store")
        if size is not None:
            self.send_header("Content-Length", str(size))

    def send_body(self, status, mime, body):
        self.headers_for(status, mime, len(body))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, data, status=200):
        self.send_body(status, "application/json; charset=utf-8", json.dumps(data, ensure_ascii=False).encode())

    def do_OPTIONS(self):
        self.headers_for(204, "text/plain", 0)
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Range")
        self.end_headers()

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        req = urlsplit(self.path)
        try:
            if req.path == "/showoff.js":
                host = self.headers.get("Host", "")
                if not re.fullmatch(r"[a-zA-Z0-9.\[\]:_-]+", host):
                    return self.json({"error": "Некорректный Host."}, 400)
                base = self.server.public_url or "http://" + host
                script = PLUGIN.read_text().replace('"__SHOWOFF_BASE_URL__"', json.dumps(base))
                self.send_body(200, "application/javascript; charset=utf-8", script.encode())
            elif req.path.startswith("/media/"):
                try:
                    url, extension, expiry = unpack_link(req.path[len("/media/"):])
                except (ValueError, UnicodeError):
                    return self.json({"error": "Неверная ссылка."}, 403)
                self.relay(url, extension, expiry)
            elif req.path in ("/search", "/play", "/qualities"):
                params = parse_qs(req.query)
                source = params.get("source", [""])[0]
                if source not in ("rutube", "vk"):
                    return self.json({"error": "Неизвестный источник."}, 400)
                if req.path == "/search":
                    query = params.get("q", [""])[0].strip()
                    if not 1 <= len(query) <= 250:
                        return self.json({"error": "Введите название до 250 символов."}, 400)
                    self.json({"items": search(source, query)})
                else:
                    video_id = params.get("id", [""])[0]
                    if not (RUTUBE_ID if source == "rutube" else VK_ID).fullmatch(video_id):
                        return self.json({"error": "Некорректный ID видео."}, 400)
                    if req.path == "/qualities":
                        return self.json({"qualities": qualities(source, video_id)})
                    value = params.get("quality", ["auto"])[0]
                    quality = positive_int(value)
                    if value != "auto" and quality is None:
                        return self.json({"error": "Некорректное качество."}, 400)
                    url, ext = resolve(source, video_id, quality)
                    self.json({"path": "/media/" + media_link(url, ext, int(time.time()) + 86400)})
            else:
                self.json({"error": "Адрес не найден."}, 404)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except QualityUnavailable as error:
            self.json({"error": str(error), "retryable": error.retryable, "code": error.code}, 422)
        except VideoError as error:
            self.json({"error": str(error), "retryable": error.retryable}, 422)
        except HTTPError as error:
            error.close()
            self.json({"error": "Источник вернул HTTP %d." % error.code}, error.code if error.code == 416 else 502)
        except (URLError, TimeoutError, OSError, ValueError, KeyError, TypeError):
            self.json({"error": "Не удалось получить ответ источника. Попробуйте ещё раз."}, 502)

    def relay(self, url, extension, expiry):
        headers = dict(HEADERS)
        if extension != "m3u8" and self.headers.get("Range"):
            headers["Range"] = self.headers["Range"]
        method = "GET" if extension == "m3u8" else self.command
        with urlopen(Request(url, headers=headers, method=method), timeout=20) as upstream:
            mime = upstream.headers.get_content_type()
            if extension == "m3u8" or "mpegurl" in mime:
                body = upstream.read(MAX_PLAYLIST + 1)
                if len(body) > MAX_PLAYLIST:
                    raise VideoError("Слишком большой плейлист.")
                self.send_body(200, MIME_HLS, rewrite_playlist(body, upstream.url, expiry))
            else:
                self.headers_for(upstream.status, mime, upstream.headers.get("Content-Length"))
                for key in ("Accept-Ranges", "Content-Range"):
                    if upstream.headers.get(key):
                        self.send_header(key, upstream.headers[key])
                self.end_headers()
                if self.command != "HEAD":
                    try:
                        shutil.copyfileobj(upstream, self.wfile, length=128 * 1024)
                    except (OSError, EOFError):
                        self.close_connection = True


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Сервер расширения Showoff для Lampa")
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--public-url", default=os.environ.get("SHOWOFF_PUBLIC_URL"),
                        help="Адрес сервера со стороны Lampa, включая префикс reverse proxy")
    args = parser.parse_args()
    with ThreadingHTTPServer((args.bind, args.port), Handler) as server:
        server.public_url = (args.public_url or "").rstrip("/")
        host = args.bind if args.bind != "0.0.0.0" else socket.gethostname()
        print("Плагин: %s/showoff.js" % (server.public_url or "http://%s:%d" % (host, server.server_port)), flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
