import json
import shutil
import threading
import time
from unittest import mock

from app import auto_healer, quarantine, repair_service
from app.audio_check import AudioCheck, INCONCLUSIVE
from app.config import MUSIC_DIR
from app.database import get_db
from tests.helpers import LibraryTestCase, digest, make_audio

HOUR = 3600
DAY = 86400


def itunes(title="Song", artist="The Artist", seconds=20.0, album="The Album"):
    return {"trackName": title, "artistName": artist, "trackTimeMillis": int(seconds * 1000), "collectionName": album}


class AutoHealerTest(LibraryTestCase):
    """Only the network is faked: iTunes results, YouTube search results, and the download itself."""

    def setUp(self):
        super().setUp()
        self.now = time.time()
        self.official = [itunes()]
        self.videos = [{"id": "v1", "title": "The Artist - Song", "uploader": "The Artist - Topic", "duration": 20}]
        self.download_seconds = 20
        self.downloads = 0
        test = self

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def read(self):
                return json.dumps({"results": test.official}).encode()

        class FakeYoutube:
            def __init__(self, options):
                self.options = options

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def extract_info(self, *_, **__):
                return {"entries": test.videos}

            def download(self, _):
                test.downloads += 1
                make_audio(self.options["outtmpl"].replace("%(ext)s", "mp3"), test.download_seconds)

        for target, name, value in (
            (repair_service.urllib.request, "urlopen", lambda *a, **k: FakeResponse()),
            (repair_service.yt_dlp, "YoutubeDL", FakeYoutube),
            # The test songs are short to keep decoding fast.
            (repair_service, "MIN_OFFICIAL_SECONDS", 1),
        ):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def run_at(self, seconds):
        auto_healer.run_once(self.now + seconds)

    def heal(self, start=0):
        """Two runs: the first check, then the second check and the replacement."""
        self.run_at(start + 1)
        self.run_at(start + 1 + HOUR)

    def test_broken_track_is_replaced_and_keeps_id_playlist_and_favorite(self):
        track_id = self.add_broken_flac()
        self.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'u', 'x')")
        self.execute("INSERT INTO playlists (id, user_id, name) VALUES (1, 1, 'p')")
        self.execute("INSERT INTO playlist_tracks (playlist_id, track_id) VALUES (1, ?)", track_id)
        self.execute("INSERT INTO favorites (user_id, track_id) VALUES (1, ?)", track_id)
        auto_healer.enqueue_report(track_id, "player")

        before = self.music_files()
        self.run_at(1)
        self.assertEqual(self.music_files(), before, "one failed check must not change anything")
        self.assertEqual(self.report(track_id)["status"], "suspect")
        self.run_at(60)
        self.assertEqual(self.music_files(), before, "the second check must wait")

        self.run_at(1 + HOUR)
        self.assertEqual(self.track(track_id)["file_format"], "mp3")
        self.assertEqual(self.report(track_id)["status"], "replaced")
        self.assertEqual(self.one("SELECT track_id FROM playlist_tracks")["track_id"], track_id)
        self.assertEqual(self.one("SELECT track_id FROM favorites")["track_id"], track_id)
        self.assertEqual(len(quarantine.list_held()), 1)

        self.heal(DAY)
        self.assertEqual(self.downloads, 1, "a repaired track is not repaired again")

    def test_healthy_track_is_never_touched_by_reports(self):
        ids = [self.add_track(make_audio(self.album / f"{s}.mp3", s), title=str(s), duration=s) for s in (20, 30, 180)]
        before = self.music_files()
        for _ in range(20):
            for track_id in ids:
                auto_healer.enqueue_report(track_id, "player", "decode")
        with mock.patch.object(auto_healer, "check_audio_file", wraps=auto_healer.check_audio_file) as check:
            for run in range(4):
                self.run_at(1 + run * HOUR)
                for track_id in ids:
                    auto_healer.enqueue_report(track_id, "player", "decode")
        self.assertEqual(check.call_count, len(ids), "one check per file, however many reports")
        self.assertEqual(self.music_files(), before)
        self.assertEqual({self.report(i)["status"] for i in ids}, {"healthy"})

    def test_track_that_recovers_between_checks_is_not_replaced(self):
        track_id = self.add_broken_flac()
        auto_healer.enqueue_report(track_id, "player")
        self.run_at(1)
        make_audio(self.album / "Song.flac", 20)
        self.run_at(1 + HOUR)
        self.assertEqual(self.report(track_id)["status"], "healthy")
        self.assertEqual(self.downloads, 0)

    def test_changed_file_needs_two_new_checks(self):
        track_id = self.add_broken_flac()
        auto_healer.enqueue_report(track_id, "player")
        self.run_at(1)
        self.execute("UPDATE tracks SET mtime = mtime + 5 WHERE id = ?", track_id)
        self.run_at(1 + HOUR)
        self.assertEqual(self.report(track_id)["status"], "suspect")
        self.assertEqual(self.downloads, 0)

    def test_replacement_is_rejected_without_a_verified_match(self):
        cases = {
            "no official data": {"official": []},
            "other title": {"official": [itunes(title="Another Song")]},
            "other artist": {"official": [itunes(artist="Someone Else")]},
            "other version length": {"official": [itunes(seconds=40)]},
            "no video": {"videos": []},
            "video of another song": {"videos": [{"id": "v", "title": "The Artist - Hit", "uploader": "x", "duration": 20}]},
            "live video": {"videos": [{"id": "v", "title": "The Artist - Song (Live)", "uploader": "x", "duration": 20}]},
            "video too long": {"videos": [{"id": "v", "title": "The Artist - Song", "uploader": "x", "duration": 27}]},
            "download too long": {"download_seconds": 30},
        }
        for name, settings in cases.items():
            with self.subTest(name):
                self.doCleanups()
                self.setUp()
                for key, value in settings.items():
                    setattr(self, key, value)
                track_id = self.add_broken_flac()
                before = self.music_files()
                auto_healer.enqueue_report(track_id, "player")
                self.heal()
                self.assertEqual(self.music_files(), before)
                self.assertEqual((self.report(track_id)["status"], self.report(track_id)["attempts"]), ("waiting", 1))

    def test_broken_download_is_rejected(self):
        track_id = self.add_broken_flac()
        before = self.music_files()
        auto_healer.enqueue_report(track_id, "player")
        real_check = repair_service.check_audio_file
        with mock.patch.object(
            repair_service, "check_audio_file",
            lambda p: AudioCheck("broken", "x") if "extracted" in str(p) else real_check(p),
        ):
            self.heal()
        self.assertEqual(self.downloads, 1)
        self.assertEqual(self.music_files(), before)

    def test_gives_up_after_three_attempts_a_week_apart(self):
        self.official = []
        track_id = self.add_broken_flac()
        auto_healer.enqueue_report(track_id, "player")
        self.heal()
        self.run_at(3 * DAY)
        self.assertEqual(self.report(track_id)["attempts"], 1)
        self.run_at(8 * DAY)
        self.run_at(16 * DAY)
        self.assertEqual((self.report(track_id)["status"], self.report(track_id)["attempts"]), ("gave_up", 3))
        auto_healer.enqueue_report(track_id, "player")
        self.assertEqual(self.report(track_id)["status"], "gave_up")

    def test_at_most_five_replacements_in_24_hours(self):
        ids = [self.add_broken_flac(f"S{i}") for i in range(7)]
        for track_id in ids:
            auto_healer.enqueue_report(track_id, "player")
        self.heal()
        self.run_at(3 * HOUR)
        done = [i for i in ids if self.report(i)["status"] == "replaced"]
        self.assertEqual(len(done), 5)
        self.run_at(25 * HOUR)
        self.assertEqual({self.report(i)["status"] for i in ids}, {"replaced"})

    def test_full_quarantine_pauses_without_using_up_attempts(self):
        track_id = self.add_broken_flac()
        before = self.music_files()
        auto_healer.enqueue_report(track_id, "player")
        with mock.patch.object(quarantine, "MAX_QUARANTINE_BYTES", 10):
            self.heal()
            self.assertEqual(self.music_files(), before)
            self.assertEqual((self.report(track_id)["status"], self.report(track_id)["attempts"]), ("suspect", 0))
        self.run_at(2 * HOUR)
        self.assertEqual(self.report(track_id)["status"], "replaced")

    def test_nothing_happens_when_the_music_folder_is_empty(self):
        track_id = self.add_broken_flac()
        auto_healer.enqueue_report(track_id, "player")
        shutil.rmtree(self.album.parent)
        self.heal()
        self.assertEqual(self.report(track_id)["status"], "pending")

    def test_missing_file_is_left_to_the_scanner(self):
        track_id = self.add_broken_flac()
        auto_healer.enqueue_report(track_id, "player")
        (self.album / "Song.flac").unlink()
        self.heal()
        self.assertEqual(self.report(track_id)["status"], "pending")
        self.assertEqual(self.downloads, 0)

    def test_inconclusive_checks_never_lead_to_a_replacement(self):
        track_id = self.add_broken_flac()
        auto_healer.enqueue_report(track_id, "player")
        self.run_at(1)
        with mock.patch.object(auto_healer, "check_audio_file", return_value=AudioCheck(INCONCLUSIVE, "disk")):
            self.run_at(1 + HOUR)
        self.assertEqual((self.report(track_id)["status"], self.downloads), ("suspect", 0))

    def test_error_resets_the_state_and_next_run_continues(self):
        track_id = self.add_broken_flac()
        auto_healer.enqueue_report(track_id, "player")
        with mock.patch.object(auto_healer, "check_audio_file", side_effect=RuntimeError("boom")):
            self.run_at(1)
        self.assertFalse(auto_healer.get_healer_status()["is_running"])
        with mock.patch.object(quarantine, "purge_expired", side_effect=RuntimeError("boom")):
            with self.assertRaises(RuntimeError):
                self.run_at(2)
        self.assertFalse(auto_healer.get_healer_status()["is_running"])
        self.heal(10)
        self.assertEqual(self.report(track_id)["status"], "replaced")

    def test_abnormally_small_file_is_checked_once(self):
        path = make_audio(self.album / "Quiet.mp3", 90, "-b:a", "64k")
        self.assertLess(path.stat().st_size, 1_000_000)
        track_id = self.add_track(path, duration=90)
        with mock.patch.object(auto_healer, "check_audio_file", wraps=auto_healer.check_audio_file) as check:
            for run in range(3):
                self.run_at(1 + run * HOUR)
        self.assertEqual(check.call_count, 1)
        self.assertEqual(self.report(track_id)["status"], "healthy")

    def test_restored_track_is_never_repaired_automatically_again(self):
        track_id = self.add_broken_flac()
        auto_healer.enqueue_report(track_id, "player")
        self.heal()
        quarantine.restore(quarantine.list_held()[0]["id"])
        before = self.music_files()
        auto_healer.enqueue_report(track_id, "player")
        self.heal(2 * DAY)
        self.assertEqual(self.music_files(), before)

    def test_worker_starts_only_when_enabled(self):
        names = lambda: [t.name for t in threading.enumerate()]
        self.assertFalse(auto_healer.start_auto_healer())
        self.assertNotIn("AutoHealer", names())
        with mock.patch.object(auto_healer, "AUTO_REPAIR_ENABLED", True):
            self.assertTrue(auto_healer.start_auto_healer())
        self.assertIn("AutoHealer", names())

    def test_batch_leaves_healthy_suspects_alone_and_resets_after_an_error(self):
        self.add_track(make_audio(self.album / "Three.mp3", 180), title="Three", duration=180)
        before = self.music_files()
        with mock.patch.object(repair_service, "BATCH_SECOND_CHECK_DELAY_SECONDS", 0):
            repair_service._batch_worker("audio")
            self.assertEqual(repair_service.get_repair_status()["processed"], 1)
            self.assertEqual(self.music_files(), before)
            with mock.patch.object(repair_service, "_repair_if_proven_broken", side_effect=RuntimeError("boom")):
                repair_service._batch_worker("audio")
        self.assertFalse(repair_service.get_repair_status()["is_running"])

    def test_admin_repair_keeps_the_old_file(self):
        track_id = self.add_track(make_audio(self.album / "Song.flac", 20))
        content = digest(self.album / "Song.flac")
        result = repair_service.repair_track_audio(track_id)
        self.assertTrue(result["success"], result)
        self.assertIn(content, self.music_files().values())
