from pathlib import Path
import logging
from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.database import init_db, get_db
from app.auth import get_user_from_request, get_user_count
from app.routes import stream, library, scan, playlists, lyrics, request_music, auth_routes, spotify_sync, karaoke, bug_reports, dev_repair, bulletin, user_routes, share

logger = logging.getLogger("main")

app = FastAPI(
    title="MattLab Music App API",
    description="Clean, lightweight streaming backend for personal Unraid music library",
    version="1.2.0",
)

# Allow origins for dev and remote PWA access
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://.*$",  # Allow any origin with credentials
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.on_event("startup")
def on_startup():
    init_db()
    request_music.start_auto_import_watcher()
    spotify_sync.start_scheduled_spotify_watcher()
    from app.lyrics_fetcher import start_background_lyrics_fetcher
    start_background_lyrics_fetcher()
    from app.visualizer_crawler import start_background_visualizer_crawler
    start_background_visualizer_crawler()
    from app.auto_healer import start_auto_heal_background
    start_auto_heal_background()
    # Pre-wake the music drive on container startup so it's spinning
    # before any client connects (eliminates HDD cold-start delay)
    from app.routes.stream import _wake_drive_sync
    import threading
    threading.Thread(target=_wake_drive_sync, daemon=True, name="StartupDriveWake").start()

@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    """Global API authentication middleware."""
    # Allow non-API routes (static frontend HTML, CSS, JS, favicons, etc.)
    if not request.url.path.startswith("/api"):
        return await call_next(request)

    # Allow CORS preflight requests
    if request.method == "OPTIONS":
        return await call_next(request)

    # Whitelisted public API endpoints
    public_paths = {
        "/api/auth/status",
        "/api/auth/setup",
        "/api/auth/login",
        "/api/client-error",
        "/api/covers-sample",
        "/api/wake",
        "/api/library/report-broken",
        "/api/library/health",
        "/api/scan/webhook/lidarr",
    }
    if (
        request.url.path in public_paths
        or request.url.path.startswith("/api/public/")
        or request.url.path.startswith("/share/")
        or request.url.path.startswith("/api/avatars/")
        or request.url.path.startswith("/api/covers/")
        or request.url.path.startswith("/api/visualizers/")
        or request.url.path.endswith("/visualizer.mp4")
    ):
        return await call_next(request)

    # Check authentication
    user = get_user_from_request(request)
    if not user:
        if get_user_count() == 0:
            return JSONResponse(
                status_code=status.HTTP_401_UNAUTHORIZED,
                content={"detail": "Initial setup required", "setup_required": True},
            )
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": "Authentication required", "authenticated": False},
        )

    # Store user in request state
    request.state.user = user

    # Restrict system management endpoints to Admin
    if request.url.path.startswith("/api/scan") and user.get("role") != "admin":
        return JSONResponse(
            status_code=status.HTTP_403_FORBIDDEN,
            content={"detail": "Admin privileges required"},
        )

    if request.url.path.startswith("/api/lyrics/control") and user.get("role") != "admin":
        return JSONResponse(
            status_code=status.HTTP_403_FORBIDDEN,
            content={"detail": "Admin privileges required to manage lyrics background crawler"},
        )

    return await call_next(request)

# Mount routers
app.include_router(auth_routes.router, prefix="/api")
app.include_router(auth_routes.avatar_router, prefix="/api")
app.include_router(stream.router, prefix="/api")
app.include_router(library.router, prefix="/api")
app.include_router(scan.router, prefix="/api")
app.include_router(playlists.router, prefix="/api")
app.include_router(lyrics.router, prefix="/api")
app.include_router(request_music.router, prefix="/api")
app.include_router(spotify_sync.router, prefix="/api")
app.include_router(karaoke.router, prefix="/api")
app.include_router(bug_reports.router, prefix="/api")
app.include_router(dev_repair.router, prefix="/api/dev/repair")
app.include_router(bulletin.router, prefix="/api")
app.include_router(user_routes.router, prefix="/api")
app.include_router(share.router, prefix="/api")

class ClientError(BaseModel):
    type: str = ""
    message: str = ""
    stack: str = ""

@app.post("/api/client-error")
def client_error_endpoint(data: ClientError):
    print(f"\n🔥🔥🔥 [BROWSER ERROR] Type: {data.type}\nMessage: {data.message}\nStack: {data.stack}\n", flush=True)
    return {"status": "ok"}

FRONTEND_DIST = Path("/app/frontend_dist")

def _inject_og_tags(html_content: str, title: str, desc: str, cover_url: str, share_url: str, og_type: str) -> str:
    og_tags = f"""
    <!-- Open Graph / Social Media Meta Tags -->
    <title>{title} | MattLab Music</title>
    <meta property="og:title" content="{title}" />
    <meta property="og:description" content="{desc}" />
    <meta property="og:image" content="{cover_url}" />
    <meta property="og:url" content="{share_url}" />
    <meta property="og:type" content="{og_type}" />
    <meta property="og:site_name" content="MattLab Music" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="{title}" />
    <meta name="twitter:description" content="{desc}" />
    <meta name="twitter:image" content="{cover_url}" />
    """
    return html_content.replace("</head>", f"{og_tags}\n</head>")


@app.get("/share/playlist/{share_token}", response_class=HTMLResponse)
async def serve_playlist_share_page(share_token: str, request: Request):
    """Serve SPA index.html with dynamically injected Open Graph meta tags for shared playlists."""
    index_file = FRONTEND_DIST / "index.html"
    if not index_file.exists():
        return HTMLResponse("<!DOCTYPE html><html><head><title>MattLab Music</title></head><body>MattLab Music Playlist</body></html>")

    html_content = index_file.read_text(encoding="utf-8")

    try:
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                SELECT p.id, p.name, u.display_name, u.username,
                       (SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id = p.id) AS track_count,
                       (SELECT a.id FROM playlist_tracks pt
                        JOIN tracks t ON pt.track_id = t.id
                        JOIN albums a ON t.album_id = a.id
                        WHERE pt.playlist_id = p.id AND a.cover_path IS NOT NULL
                        ORDER BY pt.position ASC LIMIT 1) AS first_album_id
                FROM shared_playlists sp
                JOIN playlists p ON sp.playlist_id = p.id
                LEFT JOIN users u ON p.user_id = u.id
                WHERE sp.share_token = ?
            """, (share_token,))
            row = cursor.fetchone()

        if row:
            base_url = str(request.base_url).rstrip("/")
            curator = row["display_name"] or row["username"] or "MattLab Member"
            title = f"{row['name']}"
            desc = f"Curated by {curator} • {row['track_count']} songs • Listen on MattLab Music"
            album_id = row["first_album_id"] or 0
            cover_url = f"{base_url}/api/covers/{album_id}"
            share_url = f"{base_url}/share/playlist/{share_token}"
            html_content = _inject_og_tags(html_content, title, desc, cover_url, share_url, "music.playlist")
    except Exception as e:
        logger.warning(f"[Share] Playlist meta tag injection error: {e}")

    return HTMLResponse(content=html_content)


@app.get("/share/{share_token}", response_class=HTMLResponse)
async def serve_share_page(share_token: str, request: Request):
    """Serve SPA index.html with dynamically injected Open Graph meta tags for social media link unfurling."""
    index_file = FRONTEND_DIST / "index.html"
    if not index_file.exists():
        return HTMLResponse("<!DOCTYPE html><html><head><title>MattLab Music</title></head><body>MattLab Music Share</body></html>")

    html_content = index_file.read_text(encoding="utf-8")

    try:
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                SELECT t.title, ar.name AS artist_name, a.title AS album_title, a.id AS album_id
                FROM shared_tracks st
                JOIN tracks t ON st.track_id = t.id
                JOIN albums a ON t.album_id = a.id
                JOIN artists ar ON t.artist_id = ar.id
                WHERE st.share_token = ?
            """, (share_token,))
            row = cursor.fetchone()

        if row:
            base_url = str(request.base_url).rstrip("/")
            title = f"{row['title']} - {row['artist_name']}"
            desc = f"Listen to {row['title']} by {row['artist_name']} ({row['album_title']}) on MattLab Music"
            cover_url = f"{base_url}/api/covers/{row['album_id']}"
            share_url = f"{base_url}/share/{share_token}"
            html_content = _inject_og_tags(html_content, title, desc, cover_url, share_url, "music.song")
    except Exception as e:
        logger.warning(f"[Share] Meta tag injection error: {e}")

    return HTMLResponse(content=html_content)

if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
else:
    @app.get("/")
    def index():
        return {"status": "ok", "app": "MattLab Music App API", "frontend": "run dev server on port 3000"}
