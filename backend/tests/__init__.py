"""
Run from backend/ in a throwaway container, never against the real library:

    docker run --rm --network none -v "$PWD:/src:ro" -w /src mattlab-music-backend \
        python3 -m unittest discover -s tests -t .
"""

import os
import tempfile

# app.config reads these when it is imported, so they must be set before any app module.
_root = tempfile.mkdtemp(prefix="mattlab_tests_")
os.environ["MUSIC_DIR"] = os.path.join(_root, "music")
os.environ["DATA_DIR"] = os.path.join(_root, "data")
for _name in ("DB_PATH", "COVERS_DIR", "AVATARS_DIR", "TRANSCODES_DIR", "VISUALIZERS_DIR"):
    os.environ.pop(_name, None)
os.environ["DOWNLOADS_DIR"] = os.path.join(_root, "downloads")
os.environ["SESSION_SECRET"] = "test-only"
os.environ.pop("AUTO_REPAIR_ENABLED", None)
os.makedirs(os.environ["MUSIC_DIR"])
os.makedirs(os.environ["DOWNLOADS_DIR"])
