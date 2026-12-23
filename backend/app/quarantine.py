"""
The only place that may replace a file in the music library.

The current file is moved to MUSIC_DIR/.quarantine (a rename inside the same share, so
nothing is copied) before the new file takes its place. Every exchange is recorded as
'moving' before any file is touched, so an interrupted exchange can be undone.
"""

import json
import logging
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.config import MUSIC_DIR, QUARANTINE_DIR, TRANSCODES_DIR
from app.database import get_db

logger = logging.getLogger("Quarantine")

RETENTION_SECONDS = 30 * 86400
MAX_QUARANTINE_BYTES = 10 * 1024 ** 3

TRACK_FIELDS = (
    "file_path", "file_format", "duration_seconds", "file_size", "bitrate", "mtime",
    "lufs_i", "gain_db", "true_peak",
)

_exchange_lock = threading.Lock()


class QuarantineError(Exception):
    """The exchange was refused or undone. The library is unchanged."""


class UndoFailed(QuarantineError):
    """Files are still in between. recover_interrupted() finishes the undo later."""


class QuarantineFull(QuarantineError):
    """No room until older entries expire."""


def is_music_dir_ready() -> bool:
    """False when the music folder is empty or unreadable, e.g. the disk is not mounted."""
    try:
        with os.scandir(MUSIC_DIR) as entries:
            return any(not e.name.startswith(".") for e in entries)
    except OSError:
        return False


def get_quarantine_bytes() -> int:
    with get_db() as conn:
        row = conn.execute(
            "SELECT COALESCE(SUM(size_bytes), 0) AS total FROM quarantined_files WHERE status = 'held'"
        ).fetchone()
    return row["total"]


def has_room_for(size_bytes: int) -> bool:
    return get_quarantine_bytes() + size_bytes <= MAX_QUARANTINE_BYTES


def count_automatic_replacements_since(timestamp: float) -> int:
    with get_db() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS c FROM quarantined_files WHERE origin = 'auto' AND status != 'undone' AND quarantined_at > ?",
            (timestamp,),
        ).fetchone()
    return row["c"]


def _is_inside(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _purge_transcodes(track_id: int) -> None:
    for cached in TRANSCODES_DIR.glob(f"{track_id}_*"):
        try:
            cached.unlink()
        except OSError as e:
            logger.warning(f"Could not remove cached transcode {cached.name}: {e}")


def _undo_moves(original: Path, held: Path, incoming: Path, target: Path) -> None:
    """Reverse whatever part of an exchange has happened. Never overwrites a file."""
    installed = not incoming.exists() and target.exists()
    if held.exists() and original.exists() and not (installed and target == original):
        raise UndoFailed(f"Cannot put the file back, its path is occupied: {original.name}")
    if installed:
        os.rename(target, incoming)
    if held.exists():
        os.rename(held, original)
        try:
            held.parent.rmdir()
        except OSError:
            pass


def _exchange(
    track: Dict[str, Any], incoming: Path, target: Path, new_fields: Dict[str, Any], origin: str, reason: str,
    source_id: Optional[int] = None,
) -> int:
    """Move the track's current file to quarantine, move `incoming` to `target`, update the track."""
    track_id = track["id"]
    original = Path(track["file_path"])
    now = time.time()

    if not is_music_dir_ready():
        raise QuarantineError("Music folder is empty or unreadable")
    if not _is_inside(original, MUSIC_DIR) or not _is_inside(target, MUSIC_DIR):
        raise QuarantineError("Track file is outside the music folder")
    if target != original and target.exists():
        raise QuarantineError(f"Target path already exists: {target.name}")

    had_file = original.exists()
    size = original.stat().st_size if had_file else 0
    # A restore frees at least as much as it adds, so it is always allowed.
    if source_id is None and not has_room_for(size):
        raise QuarantineFull("Quarantine is full")

    with get_db() as conn:
        owner = conn.execute(
            "SELECT id FROM tracks WHERE file_path IN (?, ?) AND id != ?", (str(target), str(original), track_id)
        ).fetchone()
        if owner:
            raise QuarantineError(f"Target path belongs to track #{owner['id']}")
        entry_id = conn.execute("""
            INSERT INTO quarantined_files (
                track_id, original_path, incoming_path, target_path, track_snapshot,
                size_bytes, origin, reason, quarantined_at, expires_at, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'moving')
        """, (
            track_id, str(original), str(incoming), str(target),
            json.dumps({k: track[k] for k in TRACK_FIELDS}),
            size, origin, reason, now, now + RETENTION_SECONDS,
        )).lastrowid
        held = QUARANTINE_DIR / str(entry_id) / original.name
        conn.execute("UPDATE quarantined_files SET quarantine_path = ? WHERE id = ?", (str(held), entry_id))

    try:
        with get_db() as conn:
            # Take the write lock first: a running scan must not see the file missing
            # and delete the track before its new path is stored.
            conn.execute("BEGIN IMMEDIATE")
            current = conn.execute("SELECT file_path, mtime FROM tracks WHERE id = ?", (track_id,)).fetchone()
            if not current or current["file_path"] != track["file_path"] or current["mtime"] != track["mtime"]:
                raise QuarantineError("Track changed while its replacement was being prepared")

            if had_file:
                held.parent.mkdir(parents=True, exist_ok=True)
                os.rename(original, held)
            os.rename(incoming, target)

            assignments = ", ".join(f"{name} = ?" for name in TRACK_FIELDS)
            conn.execute(
                f"UPDATE tracks SET {assignments} WHERE id = ?",
                (*(new_fields.get(name) for name in TRACK_FIELDS), track_id),
            )
            conn.execute(
                "UPDATE quarantined_files SET status = ? WHERE id = ?", ("held" if had_file else "empty", entry_id)
            )
            if source_id is not None:
                conn.execute("UPDATE quarantined_files SET status = 'restored' WHERE id = ?", (source_id,))
    except Exception as e:
        # If undoing fails too, the entry stays 'moving' and recover_interrupted() retries it.
        try:
            _undo_moves(original, held, incoming, target)
        except OSError as undo_error:
            raise UndoFailed(f"Exchange failed ({e}) and could not be undone yet: {undo_error}") from e
        with get_db() as conn:
            conn.execute("UPDATE quarantined_files SET status = 'undone' WHERE id = ?", (entry_id,))
        if isinstance(e, QuarantineError):
            raise
        raise QuarantineError(f"Exchange failed and was undone: {e}") from e

    _purge_transcodes(track_id)
    return entry_id


def _load_track(track_id: int) -> Dict[str, Any]:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if not row:
        raise QuarantineError(f"Track #{track_id} not found")
    return dict(row)


def install_replacement(
    track: Dict[str, Any], new_file: Path, duration: float, bitrate: int, origin: str, reason: str
) -> Path:
    """
    Replace a track's audio with `new_file` (MP3). `track` holds the row the caller based
    its decision on; the exchange is refused if the track has changed since.
    Returns the new library path. Raises QuarantineError with the library unchanged.
    """
    original = Path(track["file_path"])
    target = original.with_suffix(".mp3")
    staged = original.parent / f".repair-{track['id']}.tmp"

    with _exchange_lock:
        if not is_music_dir_ready():
            raise QuarantineError("Music folder is empty or unreadable")
        try:
            staged.parent.mkdir(parents=True, exist_ok=True)
            with open(new_file, "rb") as src, open(staged, "wb") as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)
                dst.flush()
                os.fsync(dst.fileno())
            stat = staged.stat()
            if stat.st_size != Path(new_file).stat().st_size:
                raise QuarantineError("Replacement was not copied completely")
            if original.exists():
                owner = original.stat()
                os.chown(staged, owner.st_uid, owner.st_gid)
                os.chmod(staged, owner.st_mode & 0o777)
            _exchange(track, staged, target, {
                "file_path": str(target), "file_format": "mp3", "duration_seconds": duration,
                "file_size": stat.st_size, "bitrate": bitrate, "mtime": stat.st_mtime,
            }, origin, reason)
        except UndoFailed:
            raise  # recovery still needs the staged file
        except OSError as e:
            _remove_staged(staged)
            raise QuarantineError(f"Could not install replacement: {e}") from e
        except Exception:
            _remove_staged(staged)
            raise
    return target


def _remove_staged(staged: Path) -> None:
    try:
        staged.unlink(missing_ok=True)
    except OSError as e:
        logger.warning(f"Could not remove temporary file {staged.name}: {e}")


def restore(entry_id: int) -> Dict[str, Any]:
    """Put a quarantined file back. The file that replaced it is quarantined in turn."""
    with _exchange_lock:
        with get_db() as conn:
            row = conn.execute(
                "SELECT * FROM quarantined_files WHERE id = ? AND status = 'held'", (entry_id,)
            ).fetchone()
        if not row:
            raise QuarantineError("Quarantined file not found")
        held = Path(row["quarantine_path"])
        if not held.is_file():
            raise QuarantineError("Quarantined file is missing on disk")

        track = _load_track(row["track_id"])
        _exchange(
            track, held, Path(row["original_path"]), json.loads(row["track_snapshot"]),
            "restore", f"replaced by restoring entry #{entry_id}", source_id=entry_id,
        )
        with get_db() as conn:
            conn.execute("""
                INSERT INTO broken_track_reports (track_id, source, status, next_attempt_at)
                VALUES (?, 'restore', 'ignored', 0)
                ON CONFLICT(track_id) DO UPDATE SET status = 'ignored'
            """, (track["id"],))
        try:
            held.parent.rmdir()
        except OSError:
            pass
    logger.info(f"Restored quarantined file #{entry_id} for track #{track['id']}")
    return {"track_id": track["id"], "restored_format": Path(row["original_path"]).suffix.lstrip(".")}


def recover_interrupted() -> int:
    """Undo exchanges cut off by a crash or restart. Does nothing if there are none."""
    recovered = 0
    with _exchange_lock:
        with get_db() as conn:
            rows = conn.execute("SELECT * FROM quarantined_files WHERE status = 'moving'").fetchall()
        if not rows or not is_music_dir_ready():
            return 0
        for row in rows:
            incoming = Path(row["incoming_path"])
            try:
                held = Path(row["quarantine_path"])
                # The old file moves first. If it is not in quarantine, either nothing has
                # moved or the undo already ran, and the target must be left alone.
                if held.exists():
                    _undo_moves(Path(row["original_path"]), held, incoming, Path(row["target_path"]))
                if row["origin"] != "restore":
                    _remove_staged(incoming)
                with get_db() as conn:
                    conn.execute("UPDATE quarantined_files SET status = 'undone' WHERE id = ?", (row["id"],))
                recovered += 1
                logger.warning(f"Undid interrupted replacement for track #{row['track_id']}")
            except Exception as e:
                logger.error(f"Could not undo interrupted replacement #{row['id']}: {e}")
    return recovered


def purge_expired(now: Optional[float] = None) -> int:
    """Delete quarantined files older than the retention period."""
    now = time.time() if now is None else now
    purged = 0
    with _exchange_lock:
        if not is_music_dir_ready():
            return 0
        with get_db() as conn:
            rows = conn.execute(
                "SELECT id, quarantine_path FROM quarantined_files WHERE status = 'held' AND expires_at <= ?", (now,)
            ).fetchall()
        for row in rows:
            path = Path(row["quarantine_path"])
            if not _is_inside(path, QUARANTINE_DIR):
                logger.error(f"Refusing to delete a path outside quarantine (entry #{row['id']})")
                continue
            try:
                path.unlink(missing_ok=True)
                if path.parent != QUARANTINE_DIR and path.parent.is_dir():
                    path.parent.rmdir()
            except OSError as e:
                logger.warning(f"Could not purge quarantine entry #{row['id']}: {e}")
                continue
            with get_db() as conn:
                conn.execute("UPDATE quarantined_files SET status = 'purged' WHERE id = ?", (row["id"],))
            purged += 1
    if purged:
        logger.info(f"Purged {purged} expired files from quarantine")
    return purged


def list_held() -> List[Dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute("""
            SELECT q.id, q.track_id, t.title, ar.name AS artist, q.original_path, q.size_bytes,
                   q.origin, q.reason, q.quarantined_at, q.expires_at
            FROM quarantined_files q
            LEFT JOIN tracks t ON t.id = q.track_id
            LEFT JOIN artists ar ON ar.id = t.artist_id
            WHERE q.status = 'held'
            ORDER BY q.quarantined_at DESC
        """).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        item["file_name"] = Path(item.pop("original_path")).name
        result.append(item)
    return result
