import os
import shutil
import time
from pathlib import Path
from unittest import mock

from app import quarantine
from app.config import MUSIC_DIR, QUARANTINE_DIR, TRANSCODES_DIR
from app.scanner import scan_music_library
from tests.helpers import LibraryTestCase, make_audio

REAL_RENAME = os.rename


class QuarantineTest(LibraryTestCase):
    def setUp(self):
        super().setUp()
        self.new_file = make_audio(MUSIC_DIR.parent / "download.mp3", 20)

    def install(self, track_id):
        return quarantine.install_replacement(self.track(track_id), self.new_file, 20.0, 128000, "auto", "test")

    def held_id(self):
        return self.one("SELECT id FROM quarantined_files WHERE status = 'held' ORDER BY id")["id"]

    def test_replaces_flac_and_keeps_the_original(self):
        track_id = self.add_broken_flac()
        original = Path(self.track(track_id)["file_path"])
        content = original.read_bytes()
        cached = TRANSCODES_DIR / f"{track_id}_128k.mp3"
        cached.write_bytes(b"old")

        target = self.install(track_id)

        track = self.track(track_id)
        self.assertEqual(track["file_path"], str(target))
        self.assertEqual((track["file_format"], track["gain_db"]), ("mp3", None))
        self.assertEqual(track["file_size"], target.stat().st_size)
        self.assertEqual(target.read_bytes(), self.new_file.read_bytes())
        self.assertFalse(original.exists())
        self.assertFalse(cached.exists())
        entry = self.one("SELECT * FROM quarantined_files")
        self.assertEqual(entry["status"], "held")
        self.assertEqual(Path(entry["quarantine_path"]).read_bytes(), content)

    def test_restore_brings_back_file_and_track_data(self):
        for ext in ("flac", "mp3"):  # mp3: old and new file share the same path
            with self.subTest(ext):
                self.setUp()
                track_id = self.add_track(make_audio(self.album / f"Song.{ext}", 20))
                before_files, before_track = self.music_files(), self.track(track_id)
                self.install(track_id)

                quarantine.restore(self.held_id())

                self.assertEqual(self.track(track_id), before_track)
                after = {k: v for k, v in self.music_files().items() if not k.startswith(".quarantine")}
                self.assertEqual(after, before_files)
                self.assertEqual(self.report(track_id)["status"], "ignored")

    def test_failure_at_every_step_leaves_everything_unchanged(self):
        for ext in ("flac", "mp3"):
            for failing_call in (1, 2):
                with self.subTest(ext=ext, rename=failing_call):
                    self.setUp()
                    track_id = self.add_track(make_audio(self.album / f"Song.{ext}", 20))
                    before = self.music_files(), self.track(track_id)
                    calls = []

                    def rename(src, dst):
                        calls.append(src)
                        if len(calls) == failing_call:
                            raise OSError("disk full")
                        REAL_RENAME(src, dst)

                    with mock.patch.object(quarantine.os, "rename", rename):
                        with self.assertRaises(quarantine.QuarantineError):
                            self.install(track_id)
                    self.assertEqual((self.music_files(), self.track(track_id)), before)

    def test_database_failure_after_moving_files_is_undone(self):
        for ext in ("flac", "mp3"):
            with self.subTest(ext):
                self.setUp()
                track_id = self.add_track(make_audio(self.album / f"Song.{ext}", 20))
                before = self.music_files(), self.track(track_id)
                self.execute("CREATE TRIGGER fail BEFORE UPDATE ON tracks BEGIN SELECT RAISE(ABORT, 'broken'); END")
                try:
                    with self.assertRaises(quarantine.QuarantineError):
                        self.install(track_id)
                finally:
                    self.execute("DROP TRIGGER fail")
                self.assertEqual((self.music_files(), self.track(track_id)), before)

    def test_crash_at_every_step_is_recovered(self):
        class Crash(BaseException):
            pass

        for ext in ("flac", "mp3"):
            for completed_moves in (0, 1, 2):
                with self.subTest(ext=ext, completed_moves=completed_moves):
                    self.setUp()
                    track_id = self.add_track(make_audio(self.album / f"Song.{ext}", 20))
                    before = self.music_files(), self.track(track_id)
                    calls = []

                    def rename(src, dst):
                        if len(calls) == completed_moves:
                            raise Crash()
                        calls.append(src)
                        REAL_RENAME(src, dst)
                        if len(calls) == 2:
                            raise Crash()

                    with mock.patch.object(quarantine.os, "rename", rename), \
                            mock.patch.object(quarantine, "_remove_staged"):
                        with self.assertRaises(Crash):
                            self.install(track_id)

                    self.assertEqual(quarantine.recover_interrupted(), 1)
                    self.assertEqual((self.music_files(), self.track(track_id)), before)
                    self.assertEqual(quarantine.recover_interrupted(), 0)

    def test_target_owned_by_another_track_or_file_is_refused(self):
        track_id = self.add_broken_flac()
        other = make_audio(self.album / "Song.mp3", 30)
        before = self.music_files()
        with self.assertRaises(quarantine.QuarantineError):
            self.install(track_id)
        self.assertEqual(self.music_files(), before)

        self.add_track(other, title="Other")
        other.unlink()  # still owned by the database
        with self.assertRaises(quarantine.QuarantineError):
            self.install(track_id)

    def test_track_changed_in_the_meantime_is_refused(self):
        track_id = self.add_broken_flac()
        stale = self.track(track_id)
        self.execute("UPDATE tracks SET mtime = mtime + 100 WHERE id = ?", track_id)
        before = self.music_files()
        with self.assertRaises(quarantine.QuarantineError):
            quarantine.install_replacement(stale, self.new_file, 20.0, 128000, "auto", "test")
        self.assertEqual(self.music_files(), before)

    def test_full_quarantine_refuses_but_never_deletes_early(self):
        first, second = self.add_broken_flac("One"), self.add_broken_flac("Two")
        self.install(first)
        with mock.patch.object(quarantine, "MAX_QUARANTINE_BYTES", quarantine.get_quarantine_bytes() + 1):
            before = self.music_files()
            with self.assertRaises(quarantine.QuarantineFull):
                self.install(second)
            self.assertEqual(self.music_files(), before)
            quarantine.restore(self.held_id())

    def test_purge_only_after_30_days(self):
        self.install(self.add_broken_flac())
        held = Path(self.one("SELECT quarantine_path FROM quarantined_files")["quarantine_path"])
        self.assertEqual(quarantine.purge_expired(time.time() + 29 * 86400), 0)
        self.assertTrue(held.exists())
        self.assertEqual(quarantine.purge_expired(time.time() + 31 * 86400), 1)
        self.assertFalse(held.exists())
        self.assertTrue((self.album / "Song.mp3").exists())
        self.assertEqual(quarantine.list_held(), [])

    def test_purge_never_leaves_the_quarantine_folder(self):
        track_id = self.add_broken_flac()
        self.install(track_id)
        victim = make_audio(self.album / "Healthy.mp3", 20)
        self.execute("UPDATE quarantined_files SET quarantine_path = ?", str(QUARANTINE_DIR / ".." / victim.relative_to(MUSIC_DIR)))
        quarantine.purge_expired(time.time() + 31 * 86400)
        self.assertTrue(victim.exists())

    def test_empty_music_folder_blocks_everything(self):
        track_id = self.add_broken_flac()
        self.install(track_id)
        track = self.track(track_id)
        shutil.rmtree(self.album.parent)  # only .quarantine is left, as with an unmounted disk
        before = self.music_files()
        self.assertFalse(quarantine.is_music_dir_ready())
        with self.assertRaises(quarantine.QuarantineError):
            quarantine.install_replacement(track, self.new_file, 20.0, 128000, "auto", "test")
        self.assertEqual(quarantine.purge_expired(time.time() + 31 * 86400), 0)
        self.assertEqual(self.music_files(), before)

    def test_scanner_ignores_quarantine_and_keeps_the_track(self):
        track_id = self.add_broken_flac()
        self.install(track_id)
        summary = scan_music_library()
        self.assertEqual((summary["total_files"], summary["added"], summary["deleted"]), (1, 0, 0))
        self.assertIsNotNone(self.track(track_id))
