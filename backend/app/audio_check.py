"""
Read-only audio verification.

Decides whether a file is really broken by decoding all of it with FFmpeg. Anything
that could be caused by the environment (disk, timeout, killed process) is reported
as INCONCLUSIVE, never as BROKEN, because BROKEN can lead to a replacement.
"""

import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import mutagen
from mutagen.flac import FLAC
from mutagen.mp3 import MP3
from mutagen.mp4 import MP4

logger = logging.getLogger("AudioCheck")

HEALTHY = "healthy"
BROKEN = "broken"
INCONCLUSIVE = "inconclusive"

MIN_DECODED_RATIO = 0.95
DECODE_TIMEOUT_SECONDS = 900
IO_ERROR_MARKERS = (
    "input/output error",
    "no such file",
    "permission denied",
    "stale file handle",
    "transport endpoint",
    "cannot allocate memory",
)


@dataclass(frozen=True)
class AudioCheck:
    status: str
    detail: str
    decoded_seconds: float = 0.0
    declared_seconds: Optional[float] = None


def _mp3_declares_frame_count(path: Path, frame_offset: int) -> bool:
    with open(path, "rb") as f:
        f.seek(frame_offset)
        head = f.read(256)
    for marker in (b"Xing", b"Info"):
        pos = head.find(marker)
        if pos != -1:
            return bool(int.from_bytes(head[pos + 4:pos + 8], "big") & 1)
    return b"VBRI" in head


def get_declared_duration(path: Path) -> Optional[float]:
    """
    Duration written in the file header, or None when the format only allows an
    estimate. An estimate can be far off for a healthy file (e.g. VBR MP3 without a
    Xing header), so it must not be used as evidence of damage.
    """
    try:
        audio = mutagen.File(str(path))
        if isinstance(audio, MP3):
            if not _mp3_declares_frame_count(path, audio.info.frame_offset):
                return None
        elif not isinstance(audio, (FLAC, MP4)):
            return None
        length = float(audio.info.length or 0)
        return length if length > 0 else None
    except Exception:
        return None


def _parse_decoded_seconds(progress: str) -> float:
    decoded = 0.0
    for line in progress.splitlines():
        if line.startswith("out_time_us="):
            try:
                decoded = max(decoded, int(line.split("=", 1)[1]) / 1_000_000)
            except ValueError:
                pass  # FFmpeg prints N/A before the first frame
    return decoded


def check_audio_file(path: Path) -> AudioCheck:
    """Decode the whole file. Never modifies it."""
    path = Path(path)
    try:
        with open(path, "rb") as f:
            f.read(1)
    except OSError as e:
        return AudioCheck(INCONCLUSIVE, f"unreadable: {e.strerror}")

    cmd = [
        "ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-progress", "pipe:1",
        "-i", f"file:{path}", "-map", "0:a:0", "-f", "null", "-",
    ]
    try:
        result = subprocess.run(
            cmd, capture_output=True, text=True, errors="replace", timeout=DECODE_TIMEOUT_SECONDS
        )
    except (OSError, subprocess.SubprocessError) as e:
        return AudioCheck(INCONCLUSIVE, f"decoder unavailable: {type(e).__name__}")

    decoded = _parse_decoded_seconds(result.stdout)
    declared = get_declared_duration(path)

    if result.returncode < 0:
        return AudioCheck(INCONCLUSIVE, "decoder was killed", decoded, declared)
    if not path.is_file() or any(m in result.stderr.lower() for m in IO_ERROR_MARKERS):
        return AudioCheck(INCONCLUSIVE, "storage error while reading", decoded, declared)
    if result.returncode != 0 or decoded <= 0:
        return AudioCheck(BROKEN, "cannot be decoded", decoded, declared)
    if declared and decoded < declared * MIN_DECODED_RATIO:
        return AudioCheck(BROKEN, f"only {decoded:.1f}s of {declared:.1f}s can be decoded", decoded, declared)
    return AudioCheck(HEALTHY, "decoded completely", decoded, declared)
