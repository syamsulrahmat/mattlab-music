import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import audio_check
from app.audio_check import BROKEN, HEALTHY, INCONCLUSIVE, check_audio_file, get_declared_duration
from tests.helpers import make_audio, truncate


class AudioCheckTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)

    def test_healthy_files_of_every_format(self):
        for ext in ("flac", "mp3", "m4a", "ogg", "opus", "wav", "aac"):
            with self.subTest(ext):
                self.assertEqual(check_audio_file(make_audio(self.dir / f"a.{ext}", 20)).status, HEALTHY)

    def test_healthy_30_and_180_second_songs(self):
        for seconds in (30, 180):
            self.assertEqual(check_audio_file(make_audio(self.dir / f"{seconds}.mp3", seconds)).status, HEALTHY)

    def test_truncated_flac_and_mp3_are_broken(self):
        for ext in ("flac", "mp3"):
            with self.subTest(ext):
                result = check_audio_file(truncate(make_audio(self.dir / f"a.{ext}", 20), 0.5))
                self.assertEqual(result.status, BROKEN)
                self.assertAlmostEqual(result.declared_seconds, 20, delta=0.5)

    def test_truncated_m4a_empty_and_garbage_files_are_broken(self):
        truncate(make_audio(self.dir / "a.m4a", 20), 0.5)
        (self.dir / "empty.mp3").write_bytes(b"")
        (self.dir / "garbage.flac").write_bytes(b"not audio" * 5000)
        for name in ("a.m4a", "empty.mp3", "garbage.flac"):
            with self.subTest(name):
                self.assertEqual(check_audio_file(self.dir / name).status, BROKEN)

    def test_vbr_mp3_without_length_header_is_not_judged_by_an_estimate(self):
        path = make_audio(self.dir / "vbr.mp3", 20, "-q:a", "9", "-write_xing", "0")
        self.assertIsNone(get_declared_duration(path))
        self.assertEqual(check_audio_file(path).status, HEALTHY)

    def test_file_name_that_looks_like_an_option_or_url(self):
        for name in ("-y.mp3", "http:x.mp3", "50% [a]'b\".mp3"):
            with self.subTest(name):
                self.assertEqual(check_audio_file(make_audio(self.dir / name, 20)).status, HEALTHY)

    def test_missing_file_is_inconclusive(self):
        self.assertEqual(check_audio_file(self.dir / "gone.mp3").status, INCONCLUSIVE)

    def test_environment_problems_are_inconclusive(self):
        path = make_audio(self.dir / "a.mp3", 20)

        def finished(code, stderr=""):
            return mock.Mock(return_value=subprocess.CompletedProcess([], code, stdout="", stderr=stderr))

        cases = {
            "killed": finished(-9),
            "disk error": finished(1, "a.mp3: Input/output error"),
            "timeout": mock.Mock(side_effect=subprocess.TimeoutExpired("ffmpeg", 1)),
            "no ffmpeg": mock.Mock(side_effect=FileNotFoundError()),
        }
        for name, run in cases.items():
            with self.subTest(name), mock.patch.object(audio_check.subprocess, "run", run):
                self.assertEqual(check_audio_file(path).status, INCONCLUSIVE)
