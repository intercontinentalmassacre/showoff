import json
import os
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import call, patch
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import providers
import server


class ProviderTests(unittest.TestCase):
    def test_rutube_catalog_keeps_only_public_live_channels_and_merges_pages(self):
        channel = {"id": "a" * 32, "title": " RUTUBE  TV ", "is_livestream": True, "stream_type": "broadcast",
                   "author": {"avatar_url": "https://pic.rtbcdn.ru/author.jpg"},
                   "thumbnail_url": "https://pic.rtbcdn.ru/channel.jpg",
                   "broadcast_category": [{"id": 1, "name": "Все прямые эфиры"}, {"name": " ВСЕ  ПРЯМЫЕ ЭФИРЫ "},
                                          {"id": 4, "name": " Федеральные "}, {"name": "федеральные"},
                                          {"id": 5, "name": "Кино  и  сериалы"}, {"name": " "}, None]}
        filtered = [dict(channel, id="b" * 32, is_paid=True), dict(channel, id="c" * 32, origin_type="ifrm"),
                    dict(channel, id="d" * 32, is_adult=True), dict(channel, id="e" * 32, is_livestream=False)]
        fallback = dict(channel, id="f" * 32, thumbnail_url="http://pic.rtbcdn.ru/insecure.jpg", broadcast_category=None)
        feeds = [{"results": [channel, *filtered], "has_next": True},
                 {"results": [channel, fallback], "has_next": False}]
        with patch.object(providers, "fetch_json", side_effect=feeds) as request:
            items = providers.rutube_channels()
        self.assertEqual(items, [
            {"id": channel["id"], "title": "RUTUBE TV", "thumbnail": channel["thumbnail_url"],
             "groups": ["Федеральные", "Кино и сериалы"]},
            {"id": fallback["id"], "title": "RUTUBE TV", "thumbnail": channel["author"]["avatar_url"], "groups": []},
        ])
        self.assertEqual(request.call_args_list, [call(providers.RUTUBE_TV_LIST + str(page)) for page in (1, 2)])

    def test_rutube_live_reads_hls_and_respects_access(self):
        allowed = {"stream_type": "broadcast", "acl_access": {"allowed": True}, "has_video": True,
                   "live_streams": {"hls": [{"url": "https://third-party.example/live.m3u8"},
                                           {"url": "https://bl.rutube.ru/live.m3u8?temporary_token=x"}]}}
        with patch.object(providers, "fetch_json", return_value=allowed):
            self.assertEqual(providers.rutube_live_streams("a" * 32), ["https://bl.rutube.ru/live.m3u8?temporary_token=x"])
        for unavailable in (dict(allowed, acl_access={"allowed": False}), dict(allowed, drm_token="protected")):
            with patch.object(providers, "fetch_json", return_value=unavailable):
                with self.assertRaises(providers.LiveUnavailable):
                    providers.rutube_live_streams("a" * 32)
        denial = HTTPError("https://rutube.ru/", 403, "Forbidden", None, None)
        with patch.object(providers, "fetch_json", side_effect=denial):
            with self.assertRaises(providers.LiveUnavailable):
                providers.rutube_live_streams("a" * 32)

    def test_rutube_respects_playback_access(self):
        payload = {
            "acl_access": {"allowed": False},
            "video_balancer": {"m3u8": "https://cdn.example/video.m3u8"},
        }
        with patch.object(providers, "fetch", return_value=json.dumps(payload)):
            with self.assertRaisesRegex(providers.VideoError, "RUTUBE ограничил доступ"):
                providers.resolve("rutube", "a" * 32)

    def test_vk_ignores_restricted_search_results(self):
        items = [
            {"owner_id": -42, "id": 7, "title": "Серия 1", "content_restricted": 1},
            {"owner_id": -42, "id": 8, "title": "Серия 2"},
            {"owner_id": -42, "id": 9, "title": "Серия 3", "upcoming": 1},
            {"owner_id": -42, "id": 10, "title": "Название", "live": 1},
        ]
        with patch.object(providers, "vk", return_value=items):
            self.assertEqual([item["id"] for item in providers.search("vk", "Название")], ["-42_8"])

    def test_vk_play_selects_matching_video_and_highest_available_mp4(self):
        items = [
            {"owner_id": -42, "id": 6, "files": {"mp4_720": "https://cdn.example/other.mp4"}},
            {"owner_id": -42, "id": 7, "files": {
                "mp4_720": "https://cdn.example/720.mp4",
                "mp4_2160": "https://cdn.example/2160.mp4",
            }},
        ]
        with patch.object(providers, "vk", return_value=items):
            self.assertEqual(providers.resolve("vk", "-42_7"), ("https://cdn.example/2160.mp4", "mp4"))

    def test_vk_prefers_fmp4_playlist_and_falls_back_to_other_hls(self):
        files = {"hls_fmp4": "https://cdn.example/fmp4.m3u8", "hls": "https://cdn.example/video.m3u8"}
        self.assertEqual(providers.vk_stream(files), (files["hls_fmp4"], "m3u8"))
        files["hls_fmp4"] = None
        self.assertEqual(providers.vk_stream(files), (files["hls"], "m3u8"))

    def test_vk_embed_ignores_unparseable_player_options(self):
        stream = "https://cdn.example/video.m3u8"
        script = 'playerParams = {notJson}; playerParams = {"params": [null, {"hls": "%s"}]};' % stream
        with patch.object(providers, "fetch", return_value=script.encode()):
            actual = providers.vk_embed_stream("https://vkvideo.ru/video_ext.php?oid=-42&id=7")
        self.assertEqual(actual, (stream, "m3u8"))

    def test_vk_embed_redirect_allows_official_hosts(self):
        handler = providers.ProviderRedirectHandler()
        request = Request("https://vk.com/video_ext.php?oid=-42&id=7")
        allowed = "https://vkvideo.ru/video_ext.php?oid=-42&id=7"
        response = handler.redirect_request(request, None, 302, "", {}, allowed)
        self.assertEqual(response.full_url, allowed)
        self.assertIsNone(handler.redirect_request(request, None, 302, "", {}, "https://example.com/"))

    def test_vk_api_post_does_not_redirect_to_another_host(self):
        handler = providers.ProviderRedirectHandler()
        request = Request("https://api.vk.com/method/video.search", data=b"q=test")
        target = "https://api.vk.ru/method/video.search"
        self.assertIsNone(handler.redirect_request(request, None, 302, "", {}, target))

    def test_vk_guest_search_and_play_reuse_session(self):
        sample = {"owner_id": -42, "id": 7, "title": "Серия 1"}
        stream = "https://cdn.example/video.m3u8"
        responses = [
            {"data": {"access_token": "guest-sample", "expired_at": time.time() + 3600}},
            {"response": {"catalog_videos": [{"video": sample}]}},
            {"response": {"items": [dict(sample, files={"hls": stream})]}},
        ]
        with patch.dict(os.environ, VK_ACCESS_TOKEN=""), patch.object(providers, "vk_guest_session", None):
            with patch.object(providers, "fetch_json", side_effect=responses) as fetch_json:
                results = providers.search("vk", "Название")
                self.assertEqual([item["id"] for item in results], ["-42_7"])
                self.assertEqual(providers.resolve("vk", results[0]["id"]), (stream, "m3u8"))
        guest_params = "?" + providers.VK_GUEST_QUERY
        self.assertEqual(fetch_json.call_args_list, [
            call("https://login.vk.com/?act=get_anonym_token", {"client_id": providers.VK_GUEST_CLIENT_ID}),
            call("https://api.vkvideo.ru/method/catalog.getVideoSearchWeb2" + guest_params,
                 {"q": "Название", "count": 20, "content_type": "video", "access_token": "guest-sample"}),
            call("https://api.vk.com/method/video.getByIds" + guest_params,
                 {"videos": "-42_7", "video_fields": "files", "access_token": "guest-sample"}),
        ])

    def test_vk_guest_renews_a_rejected_session_once(self):
        expires_at = time.time() + 3600
        responses = [
            {"error": {"error_code": 5}},
            {"data": {"access_token": "new-guest", "expired_at": expires_at}},
            {"response": {"catalog": {}}},
        ]
        with patch.dict(os.environ, VK_ACCESS_TOKEN=""):
            with patch.object(providers, "vk_guest_session", ("old-guest", expires_at)):
                with patch.object(providers, "fetch_json", side_effect=responses) as fetch_json:
                    self.assertEqual(providers.search("vk", "Название"), [])
        self.assertEqual(fetch_json.call_count, 3)
        self.assertEqual(fetch_json.call_args_list[0].args[1]["access_token"], "old-guest")
        self.assertEqual(fetch_json.call_args_list[2].args[1]["access_token"], "new-guest")

    def test_vk_user_token_preserves_video_search(self):
        with patch.dict(os.environ, VK_ACCESS_TOKEN="configured-token"):
            with patch.object(providers, "fetch_json", return_value={"response": {"items": []}}) as fetch_json:
                self.assertEqual(providers.search("vk", "Название"), [])
        fetch_json.assert_called_once_with(
            "https://api.vk.com/method/video.search",
            {"q": "Название", "count": 20, "sort": 2, "adult": 0, "access_token": "configured-token", "v": "5.199"},
        )

    def test_vk_invalid_user_token_falls_back_to_public_search_and_play(self):
        error = {"error": {"error_code": 5}}
        token = "invalid-user-token"
        video = {"owner_id": -42, "id": 7, "title": "Серия 1"}
        stream = "https://cdn.example/video.m3u8"
        responses = [
            error,
            {"data": {"access_token": "guest-sample", "expired_at": time.time() + 3600}},
            {"response": {"catalog_videos": [{"video": video}]}},
            error,
            {"response": {"items": [dict(video, files={"hls_fmp4": stream})]}},
        ]
        with patch.dict(os.environ, VK_ACCESS_TOKEN=token), patch.object(providers, "vk_guest_session", None):
            with patch.object(providers, "fetch_json", side_effect=responses) as fetch_json:
                results = providers.search("vk", "Название")
                self.assertEqual([item["id"] for item in results], ["-42_7"])
                self.assertEqual(providers.resolve("vk", results[0]["id"]), (stream, "m3u8"))
            self.assertEqual(os.environ["VK_ACCESS_TOKEN"], token)
        paths = [entry.args[0].split("?")[0] for entry in fetch_json.call_args_list]
        self.assertEqual(paths, [
            "https://api.vk.com/method/video.search",
            "https://login.vk.com/",
            "https://api.vkvideo.ru/method/catalog.getVideoSearchWeb2",
            "https://api.vk.com/method/video.get",
            "https://api.vk.com/method/video.getByIds",
        ])

    def test_vk_access_control_errors_do_not_start_guest_search(self):
        for code in (14, 15, 17):
            with self.subTest(code=code), patch.dict(os.environ, VK_ACCESS_TOKEN="configured-token"):
                with patch.object(providers, "fetch_json", return_value={"error": {"error_code": code}}) as fetch:
                    with self.assertRaises(providers.ConfigurationError):
                        providers.search("vk", "Название")
                fetch.assert_called_once()

    def test_rutube_search_normalizes_preview_and_episode_metadata(self):
        source = {
            "id": "a" * 32,
            "title": "Сериал, 2 сезон, 03 серия — Полное название",
            "thumbnail_url": "https://pic.rutube.example/cover.jpg",
            "season": "2",
            "episode": 3,
            "episode_title": "  Полное название  ",
        }
        live = dict(source, id="b" * 32, is_livestream=True, stream_type="broadcast")
        with patch.object(providers, "fetch_json", return_value={"results": [live, source]}):
            item, = providers.search("rutube", "Сериал")
        self.assertEqual(item["title"], source["title"])
        self.assertEqual(item["thumbnail"], source["thumbnail_url"])
        self.assertEqual((item["season"], item["episode"], item["episodeTitle"]), (2, 3, "Полное название"))

    def test_vk_preview_uses_row_size_and_falls_back_to_first_frame(self):
        cover = "https://cdn.example/cover-320.jpg"
        frame = "https://cdn.example/frame-480.jpg"
        images = [
            {"width": 1280, "height": 720, "url": "https://cdn.example/cover-1280.jpg"},
            {"width": 320, "height": 240, "url": "https://cdn.example/cover-square.jpg"},
            {"width": "320", "height": 180, "url": cover},
            {"width": 320, "height": 180, "url": "http://cdn.example/insecure.jpg"},
        ]
        video = {"image": images, "first_frame": [{"width": 480, "height": 270, "url": frame}],
                 "episodes": [{"time": 0, "text": "Первая глава"}]}
        self.assertEqual(providers.video_metadata(video, "vk"), {"thumbnail": cover})
        video["image"] = [{"url": "data:image/jpeg;base64,abc"}, None]
        self.assertEqual(providers.video_metadata(video, "vk"), {"thumbnail": frame})

    def test_rutube_reports_only_muxed_qualities_and_resolves_exact_variant(self):
        master = "https://cdn.example/master.m3u8"
        selected = "https://cdn.example/720.m3u8"
        playlist = (
            b'#EXTM3U\n'
            b'#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"\n360.m3u8\n'
            b'#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\n720.m3u8\n'
            b'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.640029"\nvideo-only.m3u8\n'
        )
        video = {"video_balancer": {"m3u8": master}}
        bodies = {master: playlist, selected: b"#EXTM3U\n#EXTINF:4,\npart.ts\n"}
        with patch.object(providers, "fetch_json", return_value=video):
            with patch.object(providers, "fetch", side_effect=bodies.__getitem__):
                self.assertEqual(providers.qualities("rutube", "a" * 32), [720, 360])
                self.assertEqual(providers.resolve("rutube", "a" * 32), (master, "m3u8"))
                self.assertEqual(providers.resolve("rutube", "a" * 32, 720), (selected, "m3u8"))
                with self.assertRaisesRegex(providers.QualityUnavailable, "выбранное качество"):
                    providers.resolve("rutube", "a" * 32, 1080)

    def test_rutube_temporary_playlist_errors_do_not_mark_quality_unavailable(self):
        master = "https://cdn.example/master.m3u8"
        variant = "https://cdn.example/720.m3u8"
        playlist = (
            b'#EXTM3U\n'
            b'#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\n720.m3u8\n'
        )
        video = {"video_balancer": {"m3u8": master}}

        def fetch(url):
            if url == failed_url:
                raise URLError("Временно недоступно")
            return playlist

        with patch.object(providers, "fetch_json", return_value=video):
            with patch.object(providers, "fetch", side_effect=fetch):
                for failed_url in (master, variant):
                    with self.subTest(failed_url=failed_url):
                        with self.assertRaisesRegex(providers.VideoError, "Не удалось получить плейлист") as error:
                            providers.resolve("rutube", "a" * 32, 720)
                        self.assertNotIsInstance(error.exception, providers.QualityUnavailable)
            with patch.object(providers, "fetch", return_value=playlist.rsplit(b"720.m3u8", 1)[0]):
                with self.assertRaisesRegex(providers.VideoError, "Не удалось получить плейлист") as error:
                    providers.resolve("rutube", "a" * 32, 720)
                self.assertNotIsInstance(error.exception, providers.QualityUnavailable)

    def test_rutube_keeps_master_with_separate_audio_in_auto(self):
        master = "https://cdn.example/master.m3u8"
        playlist = (
            b'#EXTM3U\n'
            b'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",URI="sound.m3u8"\n'
            b'#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="sound"\n720.m3u8\n'
        )
        with patch.object(providers, "fetch_json", return_value={"video_balancer": {"m3u8": master}}):
            with patch.object(providers, "fetch", return_value=playlist):
                self.assertEqual(providers.qualities("rutube", "a" * 32), [])
                self.assertEqual(providers.resolve("rutube", "a" * 32), (master, "m3u8"))

    def test_quality_endpoint_returns_levels_and_play_selects_progressive_vk_file(self):
        audio_video = "https://cdn.example/720.mp4"
        master = "https://cdn.example/multitrack.m3u8"
        video = {"owner_id": -42, "id": 7, "files": {"mp4_720": audio_video, "hls_fmp4": master}}
        with ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as httpd:
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base = "http://127.0.0.1:%s" % httpd.server_port
            query = "?source=vk&id=-42_7"
            try:
                with patch.object(providers, "vk", return_value=[video]):
                    with urlopen(base + "/qualities" + query) as response:
                        self.assertEqual(json.load(response), {"qualities": [720]})
                    for quality, expected in (("", (master, "m3u8")), ("&quality=720", (audio_video, "mp4"))):
                        with urlopen(base + "/play" + query + quality) as response:
                            signed_path = json.load(response)["path"]
                        self.assertEqual(server.unpack_link(signed_path.split("/")[-1])[:2], expected)
                    with self.assertRaises(HTTPError) as invalid:
                        urlopen(base + "/play" + query + "&quality=high")
                    with invalid.exception as error:
                        self.assertEqual(error.code, 400)
                    with self.assertRaises(HTTPError) as unavailable:
                        urlopen(base + "/play" + query + "&quality=480")
                    with unavailable.exception as error:
                        self.assertEqual(error.code, 422)
                        detail = json.load(error)
                    self.assertEqual(detail["code"], "quality_unavailable")
                    self.assertEqual(detail["error"], "Для этого ролика недоступно выбранное качество.")
                with patch.object(providers, "vk", side_effect=URLError("Временно недоступно")):
                    with self.assertRaises(HTTPError) as offline:
                        urlopen(base + "/play" + query + "&quality=720")
                    with offline.exception as error:
                        self.assertEqual(error.code, 502)
                        self.assertNotIn("code", json.load(error))
            finally:
                httpd.shutdown()


if __name__ == "__main__":
    unittest.main()
