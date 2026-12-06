import json
import os
import time
import unittest
from unittest.mock import call, patch
from urllib.request import Request

import providers


class ProviderTests(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
