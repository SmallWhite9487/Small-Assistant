import importlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from web_services.common import ApiError
from web_services.study import UserDataService
from web_services.visitors import VisitorService


class VisitorServiceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "HWID-IP.json"
        self.service = VisitorService(self.path)

    def test_ip_history_is_deduplicated_normalized_and_persistent(self):
        self.service.record("ABC123", "2001:0db8:0:0:0:0:0:1")
        with patch("web_services.visitors.atomic_text_writer") as writer:
            self.service.record("ABC123", "2001:db8::1")
            writer.assert_not_called()
        self.service.record("ABC123", "198.51.100.1")
        self.service.record("DEF456", "198.51.100.1")
        self.assertEqual(json.loads(self.path.read_text()), {
            "ABC123": ["2001:db8::1", "198.51.100.1"],
            "DEF456": ["198.51.100.1"],
        })
        restarted = VisitorService(self.path)
        self.assertEqual(restarted.summary(), {"online": 0})
        restarted.record("ABC123", "203.0.113.1")
        self.assertEqual(json.loads(self.path.read_text())["ABC123"], [
            "2001:db8::1", "198.51.100.1", "203.0.113.1",
        ])

    def test_tabs_share_identity_devices_sharing_ip_count_separately_and_expire(self):
        with patch("web_services.visitors.time.monotonic", return_value=100):
            self.service.record("ABC123", "198.51.100.1")
            self.service.record("ABC123", "198.51.100.1")
            self.service.record("DEF456", "198.51.100.1")
            self.assertEqual(self.service.summary()["online"], 2)
        with patch("web_services.visitors.time.monotonic", return_value=144.999):
            self.assertEqual(self.service.summary()["online"], 2)
        with patch("web_services.visitors.time.monotonic", return_value=145):
            self.assertEqual(self.service.summary()["online"], 0)
            self.service.record("ABC123", "198.51.100.1")
            self.assertEqual(self.service.summary(), {"online": 1})

    def test_concurrent_new_visits_do_not_lose_mappings(self):
        codes = [f"DEV{i:03}" for i in range(20)]
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(lambda code: self.service.record(code, "203.0.113.1"), codes))
        self.assertEqual(set(json.loads(self.path.read_text())), set(codes))

    def test_corrupt_data_and_failed_writes_do_not_overwrite_history(self):
        for content in ('{"broken"', '{"ABC123": "not-an-array"}'):
            with self.subTest(content=content):
                self.path.write_text(content)
                with self.assertRaises(ApiError):
                    self.service.record("ABC123", "198.51.100.1")
                self.assertEqual(self.path.read_text(), content)
        self.path.write_text('{"OLD123": ["203.0.113.1"]}')
        with patch("modules.atomic.os.replace", side_effect=OSError("disk unavailable")):
            with self.assertRaisesRegex(ApiError, "Could not save"):
                self.service.record("ABC123", "198.51.100.1")
        self.assertEqual(json.loads(self.path.read_text()), {"OLD123": ["203.0.113.1"]})
        self.assertEqual(list(self.path.parent.glob("*.tmp")), [])
        self.assertEqual(self.service.summary()["online"], 0)


class VisitorRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch("modules.data_paths.migrate_data"):
            cls.web = importlib.import_module("app")

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        self.service = VisitorService(root / "HWID-IP.json")
        self.environment = patch.dict(os.environ, {
            "WEB_ACCESS_KEY_SHA256": "a" * 64,
            "WEB_PROXY_HOPS": "0", "WEB_TRUST_CLOUDFLARE": "0",
        })
        self.environment.start()
        self.addCleanup(self.environment.stop)
        with patch.object(self.web, "migrate_data"):
            self.app = self.web.create_app(
                {"TESTING": True, "SECRET_KEY": "visitor-test-only"},
                {"visitors": self.service, "user_data": UserDataService(root / "profiles")},
            )
        self.client = self.app.test_client()
        self.addCleanup(self.app.extensions["request_log"].flush)

    def sign_in(self):
        with self.client.session_transaction() as state:
            state["authenticated"] = True

    def test_login_counts_without_sign_in_and_response_contains_only_count(self):
        response = self.client.get("/login", environ_base={"REMOTE_ADDR": "198.51.100.1"})
        self.assertEqual(response.status_code, 200)
        device = self.client.get_cookie("sa_device").value
        self.assertIn(device, json.loads(self.service.path.read_text()))
        response = self.client.post("/api/visitors/presence")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json, {"online": 1})
        self.assertEqual(self.client.get("/api/visitors").status_code, 401)
        self.assertEqual(self.client.get("/visitors").status_code, 302)
        self.assertEqual(self.client.get("/Data/user_data/HWID-IP.json").status_code, 302)
        self.assertIn("no-store", response.headers["Cache-Control"])

    def test_static_excluded_proxy_headers_not_blindly_trusted_and_cookie_reused(self):
        with self.client.get("/static/js/visitors.js") as response:
            self.assertEqual(response.status_code, 200)
        self.assertFalse(self.service.path.exists())
        self.client.get("/login", headers={"X-Forwarded-For": "203.0.113.99"},
                        environ_base={"REMOTE_ADDR": "198.51.100.2"})
        device = self.client.get_cookie("sa_device").value
        self.client.post("/api/visitors/presence", environ_base={"REMOTE_ADDR": "198.51.100.3"})
        self.assertEqual(json.loads(self.service.path.read_text()), {
            device: ["198.51.100.2", "198.51.100.3"],
        })
        self.assertEqual(self.client.post(
            "/api/visitors/presence", headers={"Origin": "https://untrusted.example"}
        ).status_code, 403)

    def test_records_are_server_only_even_after_sign_in(self):
        self.sign_in()
        response = self.client.post("/api/visitors/presence")
        self.assertEqual(response.json, {"online": 1})
        for path in ("/visitors", "/api/visitors", "/Data/user_data/HWID-IP.json"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 404)
        page = self.client.get("/")
        self.assertEqual(page.status_code, 200)
        self.assertNotIn(b'href="/visitors"', page.data)
        self.assertIn(b'id="visitor-online-count"', page.data)

    def test_trusted_local_cloudflare_address_is_stored_only_on_server(self):
        self.sign_in()
        with patch.dict(os.environ, {"WEB_TRUST_CLOUDFLARE": "1"}):
            self.app.wsgi_app = self.web.CloudflareRealIP(self.app.wsgi_app)
        response = self.client.post("/api/visitors/presence", headers={"CF-Connecting-IP": "203.0.113.8"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json, {"online": 1})
        device = self.client.get_cookie("sa_device").value
        self.assertEqual(json.loads(self.service.path.read_text()), {device: ["203.0.113.8"]})

    def test_tracking_failure_is_visible_without_breaking_page_rendering(self):
        self.sign_in()
        with patch.object(self.service, "record", side_effect=ApiError("Storage unavailable.", 500)):
            with self.assertLogs(self.app.logger, level="ERROR"):
                self.assertEqual(self.client.get("/").status_code, 200)
                response = self.client.post("/api/visitors/presence")
            self.assertEqual(response.status_code, 500)
            self.assertEqual(response.json["error"], "Storage unavailable.")


if __name__ == "__main__":
    unittest.main()
