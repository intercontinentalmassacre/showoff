import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urljoin
from urllib.request import Request, urlopen

import providers
import server


class FakeCDN(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/master":
            data = b'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=200000\nlow/playlist\n'
        elif self.path == "/low/playlist":
            data = b'#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\npart.m4s\n'
        elif self.path == "/low/part.m4s" and self.headers.get("Range") == "bytes=0-2":
            self.send_response(206)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Range", "bytes 0-2/9")
            self.end_headers()
            self.wfile.write(b"abc")
            return
        else:
            return self.send_error(404)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


class PluginTests(unittest.TestCase):
    def serve(self, handler):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        httpd.public_url = ""
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        return "http://127.0.0.1:%s/" % httpd.server_port

    def test_signed_hls_links_relative_to_each_playlist(self):
        cdn = self.serve(FakeCDN)
        api = self.serve(server.Handler)
        link = server.media_link(cdn + "master", "m3u8", int(time.time()) + 60)
        master = urljoin(api + "media/", link)
        with urlopen(master) as response:
            variant = urljoin(master, response.read().decode().splitlines()[-1])
        with urlopen(variant) as response:
            playlist = response.read().decode()
        init = playlist.split('URI="')[1].split('"')[0]
        self.assertEqual(server.unpack_link(init)[0], cdn + "low/init.mp4")
        part = urljoin(variant, playlist.splitlines()[-1])
        with urlopen(Request(part, headers={"Range": "bytes=0-2"})) as response:
            self.assertEqual((response.status, response.read(), response.headers["Content-Range"]),
                             (206, b"abc", "bytes 0-2/9"))
        with self.assertRaises(HTTPError) as error:
            urlopen(master + "x")
        self.assertEqual(error.exception.code, 403)
        error.exception.close()

    def test_live_catalog_playlist_and_segment_use_stable_channel_entry(self):
        cdn = self.serve(FakeCDN)
        api = self.serve(server.Handler)
        channel_id = "a" * 32
        channel = {"id": channel_id, "title": "Прямой эфир", "thumbnail": "https://pic.rtbcdn.ru/logo.jpg"}
        with patch.object(server, "rutube_channels", return_value=[channel]), \
                patch.object(server, "rutube_live_streams", return_value=[cdn + "master"]):
            with urlopen(api + "channels?source=rutube") as response:
                self.assertEqual(json.load(response), {"items": [channel]})
            with urlopen(api + "channels.m3u") as response:
                playlist = response.read().decode().splitlines()
            link = api + "live/" + channel_id + ".m3u8"
            self.assertEqual(playlist[0], "#EXTM3U")
            self.assertEqual(playlist[-1], link)
            with urlopen(api + "play?source=rutube&live=1&id=" + channel_id) as response:
                self.assertEqual(urljoin(api, json.load(response)["path"]), link)
            with urlopen(link) as response:
                variant = urljoin(link, response.read().decode().splitlines()[-1])
            self.assertTrue(variant.startswith(api + "media/"))
            with urlopen(variant) as response:
                segment = urljoin(variant, response.read().decode().splitlines()[-1])
            with urlopen(Request(segment, headers={"Range": "bytes=0-2"})) as response:
                self.assertEqual((response.status, response.read()), (206, b"abc"))
        with patch.object(server, "rutube_live_streams", side_effect=providers.LiveUnavailable):
            with self.assertRaises(HTTPError) as error:
                urlopen(api + "play?source=rutube&live=1&id=" + channel_id)
            self.assertEqual(error.exception.code, 403)
            self.assertEqual(json.load(error.exception)["code"], "live_unavailable")
            error.exception.close()

    def test_vk_search_and_play(self):
        video = {"owner_id": -42, "id": 7, "title": "Серия 1", "duration": 120,
                 "files": {"mp4_720": "https://cdn.example/episode.mp4"}}
        with patch.object(providers, "vk", return_value=[video, video]) as api:
            items = providers.search("vk", "Название")
            self.assertEqual([item["id"] for item in items], ["-42_7"])
            api.assert_called_with("search", q="Название", sort=2, count=20, adult=0)
            self.assertEqual(providers.resolve("vk", items[0]["id"]), (video["files"]["mp4_720"], "mp4"))
            api.assert_called_with("get", videos="-42_7")

    def test_vk_embed_uses_video_stream(self):
        video = {"player": "https://vkvideo.ru/video_ext.php?oid=-42&id=7"}
        params = {"params": [{"hls": "https://cdn.example/main.m3u8",
                               "ads": "https://cdn.example/ad.m3u8"}]}
        html = ("<script>var playerParams = " + json.dumps(params) + ";</script>").encode()
        with patch.object(providers, "vk", return_value=[video]), patch.object(providers, "fetch", return_value=html):
            self.assertEqual(providers.resolve("vk", "-42_7"), (params["params"][0]["hls"], "m3u8"))


if __name__ == "__main__":
    unittest.main()
