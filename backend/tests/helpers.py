import hashlib
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from app.config import MUSIC_DIR, TRANSCODES_DIR
from app.database import get_db, init_db

_cache = Path(tempfile.mkdtemp(prefix="mattlab_audio_"))


def make_audio(path: Path, seconds: float, *extra: str) -> Path:
    """Generate a real audio file. Identical requests are served from a cache."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    cached = _cache / f"{seconds}{'_'.join(extra).replace(':', '')}{path.suffix}"
    if not cached.exists():
        subprocess.run(
            ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anoisesrc=r=44100:a=0.3", "-t", str(seconds), *extra, str(cached)],
            check=True,
        )
    shutil.copyfile(cached, path)
    return path


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def truncate(path: Path, ratio: float) -> Path:
    data = path.read_bytes()
    path.write_bytes(data[: int(len(data) * ratio)])
    return path


class LibraryTestCase(unittest.TestCase):
    """Starts every test with an empty library and database."""

    def setUp(self):
        for entry in MUSIC_DIR.iterdir():
            shutil.rmtree(entry) if entry.is_dir() else entry.unlink()
        init_db()
        with get_db() as conn:
            for table in ("quarantined_files", "broken_track_reports", "playlists", "users", "tracks", "albums", "artists"):
                conn.execute(f"DELETE FROM {table}")
            conn.execute("INSERT INTO artists (id, name) VALUES (1, 'The Artist')")
            conn.execute("INSERT INTO albums (id, title, artist_id) VALUES (1, 'The Album', 1)")
        self.album = MUSIC_DIR / "The Artist" / "The Album"
        self.album.mkdir(parents=True)

    def add_track(self, path: Path, title="Song", duration=20.0, **fields) -> int:
        stat = path.stat()
        values = {
            "title": title, "artist_id": 1, "album_id": 1, "duration_seconds": duration, "file_path": str(path),
            "file_format": path.suffix[1:], "file_size": stat.st_size, "bitrate": 900000, "mtime": stat.st_mtime,
            "gain_db": -3.5, **fields,
        }
        with get_db() as conn:
            return conn.execute(
                f"INSERT INTO tracks ({', '.join(values)}) VALUES ({', '.join('?' * len(values))})", tuple(values.values())
            ).lastrowid

    def add_broken_flac(self, name="Song", title="Song") -> int:
        return self.add_track(truncate(make_audio(self.album / f"{name}.flac", 20), 0.4), title=title)

    def track(self, track_id):
        return self.one("SELECT * FROM tracks WHERE id = ?", track_id)

    def report(self, track_id):
        return self.one("SELECT * FROM broken_track_reports WHERE track_id = ?", track_id)

    def one(self, sql, *params):
        with get_db() as conn:
            row = conn.execute(sql, params).fetchone()
        return dict(row) if row else None

    def execute(self, sql, *params):
        with get_db() as conn:
            conn.execute(sql, params)

    def music_files(self):
        """Every file in the music folder with a hash of its content (raw bytes make failures very slow to print)."""
        return {str(p.relative_to(MUSIC_DIR)): digest(p) for p in MUSIC_DIR.rglob("*") if p.is_file()}
