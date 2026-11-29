import secrets
import logging
from datetime import datetime, timedelta
from typing import Dict, Any, Optional, List
from fastapi import APIRouter, HTTPException, Depends, Request, BackgroundTasks, Body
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

EXPIRATION_PRESETS = {
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
    "never": None,
}


def compute_expires_at(expires_in: Optional[str]) -> Optional[str]:
    """Compute UTC SQLite timestamp string for an expiration preset, or None for never."""
    if not expires_in or expires_in == "never":
        return None
    delta = EXPIRATION_PRESETS.get(expires_in)
    if delta is None:
        return None
    dt = datetime.utcnow() + delta
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def is_share_expired(expires_at_str: Optional[str]) -> bool:
    """Return True if an expires_at timestamp (UTC) is in the past."""
    if not expires_at_str:
        return False
    try:
        clean_str = str(expires_at_str).replace("T", " ").split(".")[0].rstrip("Z")
        exp_dt = datetime.strptime(clean_str, "%Y-%m-%d %H:%M:%S")
        return datetime.utcnow() > exp_dt
    except Exception:
        return False


def generate_share_token(length: int = 12) -> str:
    """Generate an unguessable URL-safe token (e.g. k8xM2qLp9w1q)."""
    token = secrets.token_urlsafe(9).replace("-", "x").replace("_", "k")
    return token[:length]


def make_cover_url(album_id: Optional[int], cover_path: Optional[str]) -> str:
    if not cover_path or not album_id:
        return "/api/covers/0"
    return f"/api/covers/{album_id}"


def get_valid_shared_track_id(cursor, share_token: str) -> int:
    """Lookup track_id by share_token, raising 404 if missing or 410 if expired."""
    cursor.execute("SELECT track_id, expires_at FROM shared_tracks WHERE share_token = ?", (share_token,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Shared track not found or revoked")
    if is_share_expired(row["expires_at"]):
        raise HTTPException(status_code=410, detail="This share link has expired.")
    return row["track_id"]


def get_valid_shared_playlist_id(cursor, share_token: str) -> int:
    """Lookup playlist_id by share_token, raising 404 if missing or 410 if expired."""
    cursor.execute("SELECT playlist_id, expires_at FROM shared_playlists WHERE share_token = ?", (share_token,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Shared playlist not found or revoked")
    if is_share_expired(row["expires_at"]):
        raise HTTPException(status_code=410, detail="This share link has expired.")
    return row["playlist_id"]


def verify_track_in_playlist(cursor, playlist_id: int, track_id: int) -> None:
    """Verify track_id belongs to playlist_id via playlist_tracks or matched spotify_sync_tracks."""
    cursor.execute(
        "SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND track_id = ? LIMIT 1",
        (playlist_id, track_id),
    )
    if cursor.fetchone():
        return
    cursor.execute(
        "SELECT 1 FROM spotify_sync_tracks WHERE playlist_id = ? AND track_id = ? AND status = 'matched' LIMIT 1",
        (playlist_id, track_id),
    )
    if cursor.fetchone():
        return
    raise HTTPException(status_code=404, detail="Track not found in this shared playlist")


class ShareCreateRequest(BaseModel):
    expires_in: Optional[str] = None  # "24h" | "7d" | "30d" | "never"


class CreateShareResponse(BaseModel):
    share_token: str
    share_url: str
    track_id: int
    title: str
    artist_name: str
    cover_url: str
    expires_at: Optional[str] = None


class CreatePlaylistShareResponse(BaseModel):
    share_token: str
    share_url: str
    playlist_id: int
    name: str
    track_count: int
    covers: List[str]
    expires_at: Optional[str] = None


@router.post("/share/tracks/{track_id}", response_model=CreateShareResponse)
async def create_or_get_share_link(
    track_id: int,
    payload: Optional[ShareCreateRequest] = Body(default=None),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Generate or retrieve an active shareable link for a track, with optional expiration update."""
    user_id = current_user.get("id")
    requested_expiry = payload.expires_in if payload else None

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
            SELECT id, share_token, created_at, expires_at
            FROM shared_tracks
            WHERE track_id = ? AND created_by = ?
            ORDER BY id DESC LIMIT 1
        """, (track_id, user_id))
        existing = cursor.fetchone()

        if existing:
            token = existing["share_token"]
            expires_at = existing["expires_at"]
            # If caller explicitly passed expires_in (or existing was expired), update expiration
            if requested_expiry is not None:
                expires_at = compute_expires_at(requested_expiry)
                cursor.execute(
                    "UPDATE shared_tracks SET expires_at = ? WHERE id = ?",
                    (expires_at, existing["id"]),
                )
                conn.commit()
        else:
            expires_at = compute_expires_at(requested_expiry if requested_expiry is not None else "7d")
            token = generate_share_token(12)
            for _ in range(5):
                cursor.execute("SELECT 1 FROM shared_tracks WHERE share_token = ?", (token,))
                if not cursor.fetchone():
                    break
                token = generate_share_token(12)

            cursor.execute("""
                INSERT INTO shared_tracks (share_token, track_id, created_by, created_at, expires_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?)
            """, (token, track_id, user_id, expires_at))
            conn.commit()

        cover_url = make_cover_url(track_row["album_id"], track_row["cover_path"])
        return {
            "share_token": token,
            "share_url": f"/share/{token}",
            "track_id": track_row["id"],
            "title": track_row["title"],
            "artist_name": track_row["artist_name"],
            "cover_url": cover_url,
            "expires_at": expires_at,
        }


@router.post("/share/playlists/{playlist_id}", response_model=CreatePlaylistShareResponse)
async def create_or_get_playlist_share_link(
    playlist_id: int,
    payload: Optional[ShareCreateRequest] = Body(default=None),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Generate or retrieve an active shareable link for a playlist, with optional expiration."""
    user_id = current_user.get("id")
    requested_expiry = payload.expires_in if payload else None

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id, name FROM playlists WHERE id = ?", (playlist_id,))
        pl_row = cursor.fetchone()
        if not pl_row:
            raise HTTPException(status_code=404, detail="Playlist not found")

        cursor.execute("SELECT COUNT(*) AS cnt FROM playlist_tracks WHERE playlist_id = ?", (playlist_id,))
        track_count = cursor.fetchone()["cnt"]

        cursor.execute("""
            SELECT a.id AS album_id
            FROM playlist_tracks pt
            JOIN tracks t ON pt.track_id = t.id
            JOIN albums a ON t.album_id = a.id
            WHERE pt.playlist_id = ? AND a.cover_path IS NOT NULL
            GROUP BY a.id
            ORDER BY MIN(pt.position) ASC, MIN(pt.added_at) ASC
            LIMIT 4
        """, (playlist_id,))
        covers = [f"/api/covers/{r['album_id']}" for r in cursor.fetchall()]

        cursor.execute("""
            SELECT id, share_token, created_at, expires_at
            FROM shared_playlists
            WHERE playlist_id = ? AND created_by = ?
            ORDER BY id DESC LIMIT 1
        """, (playlist_id, user_id))
        existing = cursor.fetchone()

        if existing:
            token = existing["share_token"]
            expires_at = existing["expires_at"]
            if requested_expiry is not None:
                expires_at = compute_expires_at(requested_expiry)
                cursor.execute(
                    "UPDATE shared_playlists SET expires_at = ? WHERE id = ?",
                    (expires_at, existing["id"]),
                )
                conn.commit()
        else:
            expires_at = compute_expires_at(requested_expiry if requested_expiry is not None else "7d")
            token = generate_share_token(12)
            for _ in range(5):
                cursor.execute("SELECT 1 FROM shared_playlists WHERE share_token = ?", (token,))
                if not cursor.fetchone():
                    break
                token = generate_share_token(12)

            cursor.execute("""
                INSERT INTO shared_playlists (share_token, playlist_id, created_by, created_at, expires_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?)
            """, (token, playlist_id, user_id, expires_at))
            conn.commit()

        return {
            "share_token": token,
            "share_url": f"/share/playlist/{token}",
            "playlist_id": pl_row["id"],
            "name": pl_row["name"],
            "track_count": track_count,
            "covers": covers,
            "expires_at": expires_at,
        }


@router.get("/share/resolve/{share_type}/{share_token}")
async def resolve_share_for_authenticated_user(
    share_type: str,
    share_token: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """
    Resolve a share link for an authenticated MattLab user.
    Authenticated users bypass public link expiration and receive full native metadata
    for seamless in-app handoff.
    """
    if share_type not in ("track", "playlist"):
        raise HTTPException(status_code=400, detail="Invalid share type")

    with get_db() as conn:
        cursor = conn.cursor()

        if share_type == "track":
            cursor.execute("SELECT track_id, expires_at FROM shared_tracks WHERE share_token = ?", (share_token,))
            srow = cursor.fetchone()
            if not srow:
                raise HTTPException(status_code=404, detail="Shared track not found")

            cursor.execute("""
                SELECT t.id, t.title, t.track_number, t.duration_seconds, t.file_format, t.bitrate, t.mtime,
                       t.gain_db, t.lufs_i, t.lyrics_status,
                       a.id AS album_id, a.title AS album_title, a.cover_path,
                       ar.id AS artist_id, ar.name AS artist_name
                FROM tracks t
                JOIN albums a ON t.album_id = a.id
                JOIN artists ar ON t.artist_id = ar.id
                WHERE t.id = ?
            """, (srow["track_id"],))
            trow = cursor.fetchone()
            if not trow:
                raise HTTPException(status_code=404, detail="Track not found in library")

            track_dict = dict(trow)
            track_dict["cover_url"] = make_cover_url(trow["album_id"], trow["cover_path"])
            track_dict["stream_url"] = f"/api/stream/{trow['id']}?v={int(trow['mtime']) if trow['mtime'] else 1}"

            return {
                "type": "track",
                "track": track_dict,
                "expired_for_public": is_share_expired(srow["expires_at"]),
                "expires_at": srow["expires_at"],
            }

        else:
            cursor.execute("SELECT playlist_id, expires_at FROM shared_playlists WHERE share_token = ?", (share_token,))
            srow = cursor.fetchone()
            if not srow:
                raise HTTPException(status_code=404, detail="Shared playlist not found")

            cursor.execute("SELECT id, name, user_id FROM playlists WHERE id = ?", (srow["playlist_id"],))
            prow = cursor.fetchone()
            if not prow:
                raise HTTPException(status_code=404, detail="Playlist not found in library")

            return {
                "type": "playlist",
                "playlist_id": prow["id"],
                "name": prow["name"],
                "is_owner": bool(prow["user_id"] == current_user.get("id")),
                "expired_for_public": is_share_expired(srow["expires_at"]),
                "expires_at": srow["expires_at"],
            }


# ==================== PUBLIC TRACK ENDPOINTS ====================

@router.get("/public/share/{share_token}")
async def get_public_share_info(share_token: str):
    """Public endpoint to fetch metadata for a shared song without authentication."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT 
                st.share_token, st.track_id, st.plays_count, st.created_at, st.expires_at,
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
            raise HTTPException(status_code=404, detail="Shared link not found or revoked")
        if is_share_expired(row["expires_at"]):
            raise HTTPException(status_code=410, detail="This share link has expired.")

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
            "expires_at": row["expires_at"],
        }


@router.api_route("/public/stream/{share_token}", methods=["GET", "HEAD"])
async def stream_public_shared_track(
    share_token: str,
    request: Request,
    background_tasks: BackgroundTasks,
    quality: Optional[str] = None,
    norm: Optional[str] = None,
):
    """Stream audio for a shared track without authentication, supporting HTTP 206 Range requests."""
    with get_db() as conn:
        cursor = conn.cursor()
        track_id = get_valid_shared_track_id(cursor, share_token)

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
        track_id = get_valid_shared_track_id(cursor, share_token)

    return await get_track_lyrics(track_id)


@router.get("/public/karaoke/{share_token}/status")
async def get_public_karaoke_status(share_token: str):
    """Check if AI-separated karaoke stems are ready for a shared track."""
    with get_db() as conn:
        cursor = conn.cursor()
        track_id = get_valid_shared_track_id(cursor, share_token)

    res = await get_karaoke_status(track_id)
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
        track_id = get_valid_shared_track_id(cursor, share_token)

    return await generate_karaoke_stems(track_id)


@router.api_route("/public/karaoke/{share_token}/stream/{stem_type}", methods=["GET", "HEAD"])
async def stream_public_karaoke_stem(share_token: str, stem_type: str, request: Request):
    """Stream isolated audio stem (instrumental or vocals) for a shared track with HTTP 206 support."""
    with get_db() as conn:
        cursor = conn.cursor()
        track_id = get_valid_shared_track_id(cursor, share_token)

    return await stream_karaoke_stem(track_id, stem_type, request)


# ==================== PUBLIC PLAYLIST ENDPOINTS ====================

@router.get("/public/share/playlist/{share_token}")
async def get_public_playlist_share_info(share_token: str):
    """Public endpoint to fetch full metadata and ordered tracklist for a shared playlist."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT 
                sp.share_token, sp.playlist_id, sp.plays_count, sp.created_at, sp.expires_at,
                p.name, p.description,
                u.display_name AS owner_display_name, u.username AS owner_username
            FROM shared_playlists sp
            JOIN playlists p ON sp.playlist_id = p.id
            LEFT JOIN users u ON p.user_id = u.id
            WHERE sp.share_token = ?
        """, (share_token,))
        pl_row = cursor.fetchone()

        if not pl_row:
            raise HTTPException(status_code=404, detail="Shared playlist not found or revoked")
        if is_share_expired(pl_row["expires_at"]):
            raise HTTPException(status_code=410, detail="This share link has expired.")

        playlist_id = pl_row["playlist_id"]

        cursor.execute("""
            SELECT 
                t.id, t.title, t.track_number, t.duration_seconds, t.file_format, t.bitrate,
                t.lyrics_status,
                a.id AS album_id, a.title AS album_title, a.cover_path,
                ar.id AS artist_id, ar.name AS artist_name,
                pt.position
            FROM playlist_tracks pt
            JOIN tracks t ON pt.track_id = t.id
            JOIN albums a ON t.album_id = a.id
            JOIN artists ar ON t.artist_id = ar.id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC, pt.added_at ASC
        """, (playlist_id,))

        tracks = []
        total_duration = 0
        for row in cursor.fetchall():
            dur = row["duration_seconds"] or 0
            total_duration += dur
            has_karaoke = check_stems_exist(row["id"])
            tracks.append({
                "id": row["id"],
                "title": row["title"],
                "artist_name": row["artist_name"],
                "album_title": row["album_title"],
                "album_id": row["album_id"],
                "duration_seconds": dur,
                "file_format": (row["file_format"] or "").upper(),
                "bitrate": row["bitrate"],
                "cover_url": make_cover_url(row["album_id"], row["cover_path"]),
                "stream_url": f"/api/public/stream/playlist/{share_token}/{row['id']}",
                "lyrics_url": f"/api/public/lyrics/playlist/{share_token}/{row['id']}",
                "has_lyrics": row["lyrics_status"] in ("synced", "plain", "fetched", "local"),
                "has_karaoke": has_karaoke,
                "karaoke_stream_url": f"/api/public/karaoke/playlist/{share_token}/{row['id']}/stream/instrumental" if has_karaoke else None,
            })

        cursor.execute("""
            SELECT a.id AS album_id
            FROM playlist_tracks pt
            JOIN tracks t ON pt.track_id = t.id
            JOIN albums a ON t.album_id = a.id
            WHERE pt.playlist_id = ? AND a.cover_path IS NOT NULL
            GROUP BY a.id
            ORDER BY MIN(pt.position) ASC, MIN(pt.added_at) ASC
            LIMIT 4
        """, (playlist_id,))
        covers = [f"/api/covers/{r['album_id']}" for r in cursor.fetchall()]

        return {
            "share_token": pl_row["share_token"],
            "playlist_id": playlist_id,
            "name": pl_row["name"],
            "description": pl_row["description"] or "",
            "owner_name": pl_row["owner_display_name"] or pl_row["owner_username"] or "MattLab Member",
            "track_count": len(tracks),
            "total_duration": total_duration,
            "covers": covers,
            "tracks": tracks,
            "plays_count": pl_row["plays_count"],
            "expires_at": pl_row["expires_at"],
        }


@router.api_route("/public/stream/playlist/{share_token}/{track_id}", methods=["GET", "HEAD"])
async def stream_public_playlist_track(
    share_token: str,
    track_id: int,
    request: Request,
    background_tasks: BackgroundTasks,
    quality: Optional[str] = None,
    norm: Optional[str] = None,
):
    """Stream audio for a track inside a shared playlist without authentication."""
    with get_db() as conn:
        cursor = conn.cursor()
        playlist_id = get_valid_shared_playlist_id(cursor, share_token)
        verify_track_in_playlist(cursor, playlist_id, track_id)

    def record_playlist_play(tok: str):
        try:
            with get_db() as c:
                c.execute("""
                    UPDATE shared_playlists 
                    SET plays_count = plays_count + 1, last_played_at = CURRENT_TIMESTAMP
                    WHERE share_token = ?
                """, (tok,))
                c.commit()
        except Exception as err:
            logger.warning(f"[Share] Playlist play count update error: {err}")

    range_header = request.headers.get("Range")
    if not range_header or range_header.startswith("bytes=0-"):
        background_tasks.add_task(record_playlist_play, share_token)

    return await stream_track(track_id, request, quality=quality, norm=norm)


@router.get("/public/lyrics/playlist/{share_token}/{track_id}")
async def get_public_playlist_track_lyrics(share_token: str, track_id: int):
    """Fetch lyrics for a track inside a shared playlist."""
    with get_db() as conn:
        cursor = conn.cursor()
        playlist_id = get_valid_shared_playlist_id(cursor, share_token)
        verify_track_in_playlist(cursor, playlist_id, track_id)

    return await get_track_lyrics(track_id)


@router.get("/public/karaoke/playlist/{share_token}/{track_id}/status")
async def get_public_playlist_karaoke_status(share_token: str, track_id: int):
    """Check if AI-separated karaoke stems are ready for a track inside a shared playlist."""
    with get_db() as conn:
        cursor = conn.cursor()
        playlist_id = get_valid_shared_playlist_id(cursor, share_token)
        verify_track_in_playlist(cursor, playlist_id, track_id)

    res = await get_karaoke_status(track_id)
    return {
        "share_token": share_token,
        "track_id": track_id,
        "exists": res.get("exists", False),
        "status": res.get("status", "idle"),
        "progress": res.get("progress", 0),
        "stream_url": f"/api/public/karaoke/playlist/{share_token}/{track_id}/stream/instrumental" if res.get("exists") else None,
    }


@router.post("/public/karaoke/playlist/{share_token}/{track_id}/generate")
async def generate_public_playlist_karaoke_stems(share_token: str, track_id: int):
    """Queue background AI stem separation for a track inside a shared playlist."""
    with get_db() as conn:
        cursor = conn.cursor()
        playlist_id = get_valid_shared_playlist_id(cursor, share_token)
        verify_track_in_playlist(cursor, playlist_id, track_id)

    return await generate_karaoke_stems(track_id)


@router.api_route("/public/karaoke/playlist/{share_token}/{track_id}/stream/{stem_type}", methods=["GET", "HEAD"])
async def stream_public_playlist_karaoke_stem(share_token: str, track_id: int, stem_type: str, request: Request):
    """Stream isolated audio stem for a track inside a shared playlist with HTTP 206 support."""
    with get_db() as conn:
        cursor = conn.cursor()
        playlist_id = get_valid_shared_playlist_id(cursor, share_token)
        verify_track_in_playlist(cursor, playlist_id, track_id)

    return await stream_karaoke_stem(track_id, stem_type, request)


# ==================== REVOKE ENDPOINTS ====================

@router.delete("/share/{share_token}")
async def revoke_share_link(
    share_token: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Revoke/delete an active track share link."""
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


@router.delete("/share/playlist/{share_token}")
async def revoke_playlist_share_link(
    share_token: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Revoke/delete an active playlist share link."""
    user_id = current_user.get("id")
    is_admin = current_user.get("role") == "admin"

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id, created_by FROM shared_playlists WHERE share_token = ?", (share_token,))
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Share link not found")

        if not is_admin and row["created_by"] != user_id:
            raise HTTPException(status_code=403, detail="Not authorized to revoke this link")

        cursor.execute("DELETE FROM shared_playlists WHERE share_token = ?", (share_token,))
        conn.commit()

    return {"status": "success", "message": "Playlist share link revoked"}
