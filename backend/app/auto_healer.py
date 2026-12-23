"""
Automatic repair of broken tracks.

A track becomes a candidate through a player report or an abnormal file size, and is
replaced only after a full decode has failed twice, in separate runs. The replacement
must match the official duration. The old file goes to quarantine (see quarantine.py).
"""

import logging
import threading
import time
from typing import Any, Dict, Optional

from app import quarantine
from app.audio_check import BROKEN, HEALTHY, check_audio_file
from app.config import AUTO_REPAIR_ENABLED
from app.database import get_db

logger = logging.getLogger("AutoHealer")

DAY = 86400
RUN_INTERVAL_SECONDS = 3600
SECOND_CHECK_DELAY_SECONDS = 1800
RETRY_DELAY_SECONDS = 7 * DAY
MAX_ATTEMPTS = 3
MAX_REPLACEMENTS_PER_DAY = 5
RECHECK_HEALTHY_AFTER_SECONDS = 7 * DAY
MAX_ERROR_LENGTH = 200

# Statuses in broken_track_reports:
#   pending   waiting for the first check       suspect   failed once, waiting for the second check
#   waiting   broken, no replacement yet        healthy   decoded completely
#   replaced  repaired                          gave_up   no replacement after MAX_ATTEMPTS
#   ignored   restored by an admin, never repaired automatically again
DUE_STATUSES = ("pending", "suspect", "waiting")

_run_lock = threading.Lock()
_state_lock = threading.Lock()
_state: Dict[str, Any] = {
    "enabled": AUTO_REPAIR_ENABLED,
    "is_running": False,
    "current_track_id": None,
    "last_run": None,
    "last_error": None,
}


def _set_state(**changes: Any) -> None:
    with _state_lock:
        _state.update(changes)


def get_healer_status() -> Dict[str, Any]:
    with _state_lock:
        status = dict(_state)
    with get_db() as conn:
        rows = conn.execute("SELECT status, COUNT(*) AS c FROM broken_track_reports GROUP BY status").fetchall()
    status["reports"] = {r["status"]: r["c"] for r in rows}
    return status


def _fingerprint(track: Any) -> str:
    return f"{track['file_path']}|{track['mtime']}|{track['file_size']}"


def enqueue_report(track_id: int, source: str, error: Optional[str] = None) -> bool:
    """
    Queue a track for checking. Reports never repair anything by themselves, and
    repeated reports for the same file do not cause repeated checks.
    Returns False if the track does not exist.
    """
    now = time.time()
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        track = conn.execute("SELECT file_path, mtime, file_size FROM tracks WHERE id = ?", (track_id,)).fetchone()
        if not track:
            return False
        fingerprint = _fingerprint(track)
        error = (error or "")[:MAX_ERROR_LENGTH]
        report = conn.execute("SELECT * FROM broken_track_reports WHERE track_id = ?", (track_id,)).fetchone()

        if not report:
            conn.execute("""
                INSERT INTO broken_track_reports (track_id, source, last_error, fingerprint, status, next_attempt_at)
                VALUES (?, ?, ?, ?, 'pending', ?)
            """, (track_id, source, error, fingerprint, now))
            return True

        file_changed = report["fingerprint"] != fingerprint
        healthy_long_ago = (
            report["status"] == "healthy" and now - (report["checked_at"] or 0) > RECHECK_HEALTHY_AFTER_SECONDS
        )
        if report["status"] != "ignored" and (file_changed or healthy_long_ago):
            conn.execute("""
                UPDATE broken_track_reports
                SET status = 'pending', attempts = 0, next_attempt_at = ?, fingerprint = ?
                WHERE track_id = ?
            """, (now, fingerprint, track_id))
        conn.execute("""
            UPDATE broken_track_reports
            SET report_count = report_count + 1, source = ?, last_error = ?, updated_at = CURRENT_TIMESTAMP
            WHERE track_id = ?
        """, (source, error, track_id))
    return True


def _enqueue_abnormal_sizes() -> None:
    """Under 1 MB for more than a minute of audio. Each version of a file is queued once."""
    with get_db() as conn:
        rows = conn.execute("""
            SELECT t.id, t.file_path, t.mtime, t.file_size, r.fingerprint
            FROM tracks t
            LEFT JOIN broken_track_reports r ON r.track_id = t.id
            WHERE t.duration_seconds > 60 AND t.file_size < 1000000
        """).fetchall()
    for row in rows:
        if row["fingerprint"] != _fingerprint(row):
            enqueue_report(row["id"], "file_size", f"{row['file_size']} bytes")


def _update_report(track_id: int, **fields: Any) -> None:
    assignments = ", ".join(f"{name} = ?" for name in fields)
    with get_db() as conn:
        conn.execute(
            f"UPDATE broken_track_reports SET {assignments}, updated_at = CURRENT_TIMESTAMP WHERE track_id = ?",
            (*fields.values(), track_id),
        )


def _can_replace(file_size: int, now: float) -> bool:
    if quarantine.count_automatic_replacements_since(now - DAY) >= MAX_REPLACEMENTS_PER_DAY:
        logger.info("Daily replacement limit reached; continuing later")
        return False
    if not quarantine.has_room_for(file_size):
        logger.info("Quarantine is full; continuing when older files expire")
        return False
    return True


def _record_failed_attempt(report: Any, reason: str, retry_at: float) -> None:
    attempts = report["attempts"] + 1
    gave_up = attempts >= MAX_ATTEMPTS
    _update_report(
        report["track_id"], attempts=attempts, result=reason[:MAX_ERROR_LENGTH],
        status="gave_up" if gave_up else "waiting", next_attempt_at=retry_at,
    )
    logger.info(f"Track #{report['track_id']} left unchanged (attempt {attempts}/{MAX_ATTEMPTS}): {reason}")


def _process(report: Any, now: float) -> None:
    from app.repair_service import repair_track_audio

    track_id = report["track_id"]
    with get_db() as conn:
        track = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if not track:
        return

    status = report["status"]
    fingerprint = _fingerprint(track)
    if report["fingerprint"] != fingerprint:
        status = "pending"  # a different file: earlier evidence no longer counts

    # Skip the expensive decode when a proven file could not be replaced anyway.
    if status != "pending" and not _can_replace(track["file_size"] or 0, now):
        return

    check = check_audio_file(track["file_path"])
    logger.info(f"Checked track #{track_id}: {check.status} ({check.detail})")

    if check.status == HEALTHY:
        _update_report(track_id, status="healthy", result=check.detail, checked_at=now, fingerprint=fingerprint)
        return
    if check.status != BROKEN:
        _update_report(track_id, result=check.detail, next_attempt_at=now + DAY)
        return
    if status == "pending":
        _update_report(
            track_id, status="suspect", result=check.detail, checked_at=now, fingerprint=fingerprint,
            next_attempt_at=now + SECOND_CHECK_DELAY_SECONDS,
        )
        return

    try:
        result = repair_track_audio(
            track_id, origin="auto", reason=check.detail, strict=True, expected_duration=check.declared_seconds
        )
    except quarantine.QuarantineFull:
        return
    except Exception as e:
        _record_failed_attempt(report, f"{type(e).__name__}: {e}", now)
        return

    if not result.get("success"):
        _record_failed_attempt(report, result.get("error", "Repair failed"), now + RETRY_DELAY_SECONDS)
        return

    with get_db() as conn:
        new_track = conn.execute("SELECT file_path, mtime, file_size FROM tracks WHERE id = ?", (track_id,)).fetchone()
    _update_report(
        track_id, status="replaced", result=check.detail, checked_at=now, fingerprint=_fingerprint(new_track)
    )


def run_once(now: Optional[float] = None) -> None:
    """One healing pass, one track at a time. Does nothing if the music folder is unavailable."""
    now = time.time() if now is None else now
    if not _run_lock.acquire(blocking=False):
        return
    _set_state(is_running=True, last_error=None)
    try:
        if not quarantine.is_music_dir_ready():
            logger.warning("Music folder is empty or unreadable; nothing done")
            return
        quarantine.recover_interrupted()
        quarantine.purge_expired(now)
        _enqueue_abnormal_sizes()

        with get_db() as conn:
            due = conn.execute(f"""
                SELECT * FROM broken_track_reports
                WHERE status IN ({', '.join('?' * len(DUE_STATUSES))}) AND next_attempt_at <= ?
                ORDER BY next_attempt_at
            """, (*DUE_STATUSES, now)).fetchall()
        for report in due:
            _set_state(current_track_id=report["track_id"])
            try:
                _process(report, now)
            except Exception as e:
                logger.exception(f"Could not process track #{report['track_id']}")
                _set_state(last_error=type(e).__name__)
    except Exception as e:
        _set_state(last_error=type(e).__name__)
        raise
    finally:
        _set_state(is_running=False, current_track_id=None, last_run=time.time())
        _run_lock.release()


def _worker() -> None:
    while True:
        time.sleep(RUN_INTERVAL_SECONDS)
        try:
            run_once()
        except Exception:
            logger.exception("Healing run failed; trying again in the next run")


def start_auto_healer() -> bool:
    """Start the hourly worker. The first run happens one interval after startup."""
    if not AUTO_REPAIR_ENABLED:
        logger.info("Automatic repair is disabled (AUTO_REPAIR_ENABLED)")
        return False
    # Only touches files if the previous process was cut off in the middle of a replacement.
    # Waiting for the first run would let a scan delete that track from the library.
    try:
        quarantine.recover_interrupted()
    except Exception:
        logger.exception("Could not check for interrupted replacements")
    threading.Thread(target=_worker, daemon=True, name="AutoHealer").start()
    return True
