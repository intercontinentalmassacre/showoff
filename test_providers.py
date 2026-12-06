import json
import unittest
from unittest.mock import patch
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


if __name__ == "__main__":
    unittest.main()
