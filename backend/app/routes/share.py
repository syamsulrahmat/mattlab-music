import secrets
import logging
from typing import Dict, Any, Optional
from fastapi import APIRouter, HTTPException, Depends, Request, Response, status, BackgroundTasks
from pydantic import BaseModel

from app.database import get_db
from app.auth import get_current_user
from app.routes.stream import stream_track
from app.routes.lyrics import get_track_lyrics
from app.routes.karaoke import (
    check_stems_exist,
    get_karaoke_status,
    generate_karaoke_stems,
    stream_karaoke_stem,
)

logger = logging.getLogger("share_routes")
router = APIRouter(tags=["Shareable Music"])


def generate_share_token(length: int = 12) -> str:
    """Generate an unguessable URL-safe token (e.g. k8xM2qLp9w1q)."""
    token = secrets.token_urlsafe(9).replace("-", "x").replace("_", "k")
    return token[:length]


def make_cover_url(album_id: Optional[int], cover_path: Optional[str]) -> str:
    if not cover_path or not album_id:
        return "/api/covers/0"
    return f"/api/covers/{album_id}"


class CreateShareResponse(BaseModel):
    share_token: str
    share_url: str
    track_id: int
    title: str
    artist_name: str
    cover_url: str


@router.post("/share/tracks/{track_id}", response_model=CreateShareResponse)
async def create_or_get_share_link(
    track_id: int,
    current_user: Dict[str, Any] = Depends(get_current_user)
):
    """Generate or retrieve an active shareable link for a track."""
    user_id = current_user.get("id")

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT t.id, t.title, a.id AS album_id, a.cover_path, ar.name AS artist_name
            FROM tracks t
            JOIN albums a ON t.album_id = a.id
            JOIN artists ar ON t.artist_id = ar.id
            WHERE t.id = ?
        """, (track_id,))
        track_row = cursor.fetchone()
        if not track_row:
            raise HTTPException(status_code=404, detail="Track not found")

        cursor.execute("""
            SELECT share_token, created_at, expires_at
            FROM shared_tracks
            WHERE track_id = ? AND created_by = ?
            ORDER BY id DESC LIMIT 1
        """, (track_id, user_id))
        existing = cursor.fetchone()

        if existing:
            token = existing["share_token"]
        else:
            token = generate_share_token(12)
            for _ in range(5):
                cursor.execute("SELECT 1 FROM shared_tracks WHERE share_token = ?", (token,))
                if not cursor.fetchone():
                    break
                token = generate_share_token(12)

            cursor.execute("""
                INSERT INTO shared_tracks (share_token, track_id, created_by, created_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)
            """, (token, track_id, user_id))
            conn.commit()

        cover_url = make_cover_url(track_row["album_id"], track_row["cover_path"])
        return {
            "share_token": token,
            "share_url": f"/share/{token}",
            "track_id": track_row["id"],
            "title": track_row["title"],
            "artist_name": track_row["artist_name"],
            "cover_url": cover_url,
        }


@router.get("/public/share/{share_token}")
async def get_public_share_info(share_token: str):
    """Public endpoint to fetch metadata for a shared song without authentication."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT 
                st.share_token, st.track_id, st.plays_count, st.created_at,
                t.title, t.track_number, t.duration_seconds, t.file_format, t.bitrate,
                t.lyrics_status,
                a.id AS album_id, a.title AS album_title, a.cover_path, a.year,
                ar.id AS artist_id, ar.name AS artist_name
            FROM shared_tracks st
            JOIN tracks t ON st.track_id = t.id
            JOIN albums a ON t.album_id = a.id
            JOIN artists ar ON t.artist_id = ar.id
            WHERE st.share_token = ?
        """, (share_token,))
        row = cursor.fetchone()

        if not row:
            raise HTTPException(status_code=404, detail="Shared link not found or expired")

        cursor.execute("SELECT 1 FROM track_videos WHERE track_id = ? AND available = 1", (row["track_id"],))
        has_visualizer = bool(cursor.fetchone())
        has_karaoke = check_stems_exist(row["track_id"])

        return {
            "share_token": row["share_token"],
            "track_id": row["track_id"],
            "title": row["title"],
            "artist_name": row["artist_name"],
            "artist_id": row["artist_id"],
            "album_title": row["album_title"],
            "album_id": row["album_id"],
            "year": row["year"],
            "duration_seconds": row["duration_seconds"],
            "file_format": (row["file_format"] or "").upper(),
            "bitrate": row["bitrate"],
            "cover_url": make_cover_url(row["album_id"], row["cover_path"]),
            "stream_url": f"/api/public/stream/{share_token}",
            "lyrics_url": f"/api/public/lyrics/{share_token}",
            "has_lyrics": row["lyrics_status"] in ("synced", "plain", "fetched", "local"),
            "has_visualizer": has_visualizer,
            "visualizer_url": f"/api/visualizers/{row['track_id']}/visualizer.mp4" if has_visualizer else None,
            "has_karaoke": has_karaoke,
            "karaoke_stream_url": f"/api/public/karaoke/{share_token}/stream/instrumental" if has_karaoke else None,
            "plays_count": row["plays_count"],
        }


@router.api_route("/public/stream/{share_token}", methods=["GET", "HEAD"])
async def stream_public_shared_track(
    share_token: str,
    request: Request,
    background_tasks: BackgroundTasks,
    quality: Optional[str] = None,
    norm: Optional[str] = None
):
    """Stream audio for a shared track without authentication, supporting HTTP 206 Range requests."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT track_id FROM shared_tracks WHERE share_token = ?", (share_token,))
        row = cursor.fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Shared track not found or expired")

    track_id = row["track_id"]

    def record_share_play(tok: str):
        try:
            with get_db() as c:
                c.execute("""
                    UPDATE shared_tracks 
                    SET plays_count = plays_count + 1, last_played_at = CURRENT_TIMESTAMP
                    WHERE share_token = ?
                """, (tok,))
                c.commit()
        except Exception as err:
            logger.warning(f"[Share] Play count update error: {err}")

    range_header = request.headers.get("Range")
    if not range_header or range_header.startswith("bytes=0-"):
        background_tasks.add_task(record_share_play, share_token)

    return await stream_track(track_id, request, quality=quality, norm=norm)


@router.get("/public/lyrics/{share_token}")
async def get_public_shared_lyrics(share_token: str):
    """Fetch lyrics for a shared track without authentication."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT track_id FROM shared_tracks WHERE share_token = ?", (share_token,))
        row = cursor.fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Shared track not found or expired")

    return await get_track_lyrics(row["track_id"])


@router.get("/public/karaoke/{share_token}/status")
async def get_public_karaoke_status(share_token: str):
    """Check if AI-separated karaoke stems are ready for a shared track."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT track_id FROM shared_tracks WHERE share_token = ?", (share_token,))
        row = cursor.fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Shared track not found or expired")

    res = await get_karaoke_status(row["track_id"])
    return {
        "share_token": share_token,
        "exists": res.get("exists", False),
        "status": res.get("status", "idle"),
        "progress": res.get("progress", 0),
        "stream_url": f"/api/public/karaoke/{share_token}/stream/instrumental" if res.get("exists") else None,
    }


@router.post("/public/karaoke/{share_token}/generate")
async def generate_public_karaoke_stems(share_token: str):
    """Queue background AI stem separation for a shared track."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT track_id FROM shared_tracks WHERE share_token = ?", (share_token,))
        row = cursor.fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Shared track not found or expired")

    return await generate_karaoke_stems(row["track_id"])


@router.api_route("/public/karaoke/{share_token}/stream/{stem_type}", methods=["GET", "HEAD"])
async def stream_public_karaoke_stem(share_token: str, stem_type: str, request: Request):
    """Stream isolated audio stem (instrumental or vocals) for a shared track with HTTP 206 support."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT track_id FROM shared_tracks WHERE share_token = ?", (share_token,))
        row = cursor.fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Shared track not found or expired")

    return await stream_karaoke_stem(row["track_id"], stem_type, request)


@router.delete("/share/{share_token}")
async def revoke_share_link(
    share_token: str,
    current_user: Dict[str, Any] = Depends(get_current_user)
):
    """Revoke/delete an active share link."""
    user_id = current_user.get("id")
    is_admin = current_user.get("role") == "admin"

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id, created_by FROM shared_tracks WHERE share_token = ?", (share_token,))
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Share link not found")

        if not is_admin and row["created_by"] != user_id:
            raise HTTPException(status_code=403, detail="Not authorized to revoke this link")

        cursor.execute("DELETE FROM shared_tracks WHERE share_token = ?", (share_token,))
        conn.commit()

    return {"status": "success", "message": "Share link revoked"}
