import json
import threading
import time
import urllib.error
import urllib.request

import uvicorn

from app.auth import create_access_token
from tests.helpers import LibraryTestCase, make_audio


class ApiTest(LibraryTestCase):
    """Runs the real application, including its startup."""

    def setUp(self):
        super().setUp()
        self.track_id = self.add_track(make_audio(self.album / "Song.mp3", 30), duration=30)
        self.before = self.music_files()
        self.execute("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'a', 'x', 'admin'), (2, 'u', 'x', 'user')")
        from app.main import app
        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=18085, log_level="warning"))
        thread = threading.Thread(target=self.server.run, daemon=True)
        thread.start()
        while not self.server.started:
            time.sleep(0.05)
        self.tokens = {role: create_access_token({"user_id": i}) for i, role in ((1, "admin"), (2, "user"))}

        def stop():
            self.server.should_exit = True
            thread.join(10)
        self.addCleanup(stop)

    def call(self, method, path, role=None, body=None):
        request = urllib.request.Request(
            f"http://127.0.0.1:18085{path}", method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {self.tokens[role]}"} if role else {})},
        )
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as e:
            return e.code, None

    def test_startup_access_rules_and_removed_endpoints(self):
        self.assertEqual(self.music_files(), self.before, "startup must not change music files")
        self.assertNotIn("AutoHealer", [t.name for t in threading.enumerate()])

        report = {"track_id": self.track_id, "error": "decode"}
        self.assertEqual(self.call("POST", "/api/library/report-broken", None, report)[0], 401)
        self.assertEqual(self.call("POST", "/api/library/report-broken", "user", report)[0], 200)
        self.assertEqual(self.call("POST", "/api/library/report-broken", "user", {"track_id": 999999})[0], 404)
        self.assertEqual(self.call("POST", "/api/library/report-broken", "user", {**report, "error": "x" * 5000})[0], 422)
        self.assertEqual(self.report(self.track_id)["report_count"], 1)

        for method, path in (
            ("GET", "audit"), ("GET", "status"), ("GET", "search?q=a"), ("GET", "quarantine"),
            ("POST", f"track/{self.track_id}/audio"), ("POST", "batch-audio"), ("POST", "quarantine/1/restore"),
        ):
            with self.subTest(path):
                self.assertEqual(self.call(method, f"/api/dev/repair/{path}", None)[0], 401)
                self.assertEqual(self.call(method, f"/api/dev/repair/{path}", "user")[0], 403)
        status, body = self.call("GET", "/api/dev/repair/quarantine", "admin")
        self.assertEqual((status, body["files"], body["auto_repair"]["enabled"]), (200, [], False))
        self.assertEqual(self.call("POST", "/api/dev/repair/quarantine/1/restore", "admin")[0], 409)

        for method, path in (("GET", "health"), ("POST", "heal"), ("POST", f"heal-track/{self.track_id}")):
            with self.subTest(path):
                self.assertIn(self.call(method, f"/api/library/{path}", "admin")[0], (404, 405))
        self.assertEqual(self.music_files(), self.before)
