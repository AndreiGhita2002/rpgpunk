"""RPGpunk: a small virtual tabletop for a Cyberpunk RED campaign."""

from __future__ import annotations

import os
import secrets
import shutil
import time
from datetime import timedelta
from pathlib import Path

from flask import Flask, current_app, jsonify, send_from_directory
from werkzeug.exceptions import HTTPException

from .realtime import socketio
from .security import env_flag, init_security
from .store import Store

REPO_ROOT = Path(__file__).resolve().parents[3]


def get_store() -> Store:
    return current_app.extensions["rpgpunk_store"]


def _secret_key(data_dir: Path) -> str:
    if os.environ.get("RPGPUNK_SECRET_KEY"):
        return os.environ["RPGPUNK_SECRET_KEY"]
    f = data_dir / "secret_key"
    if not f.exists():
        f.write_text(secrets.token_hex(32))
        f.chmod(0o600)
    return f.read_text().strip()


def _migrate_map_kinds(store: Store, db_path: str | None) -> None:
    """Old maps kept their own tile types (``grid.kinds``); move them into the shared library.

    A copy of db.json is kept next to it first (``db.pre-shared-tile-types-<time>.json``).
    """
    from .api.maps import maps_with_own_kinds, migrate_map_kinds

    if not maps_with_own_kinds(store):
        return
    if db_path:
        backup = Path(db_path).with_name(f"db.pre-shared-tile-types-{time.strftime('%Y%m%d-%H%M%S')}.json")
        shutil.copy2(db_path, backup)
        print(f"rpgpunk: backed up {db_path} to {backup.name} before moving map tile types", flush=True)
    for line in migrate_map_kinds(store):
        print(f"rpgpunk: tile types: {line}", flush=True)


def create_app(config: dict | None = None) -> Flask:
    config = config or {}
    app = Flask(__name__, static_folder=None)

    data_dir = Path(config.get("DATA_DIR") or os.environ.get("RPGPUNK_DATA_DIR") or REPO_ROOT / "data")
    data_dir.mkdir(parents=True, exist_ok=True)
    upload_dir = data_dir / "uploads"
    upload_dir.mkdir(exist_ok=True)

    app.config.update(
        DATA_DIR=str(data_dir),
        UPLOAD_DIR=str(upload_dir),
        SECRET_KEY=_secret_key(data_dir),
        MAX_CONTENT_LENGTH=64 * 1024 * 1024,
        PERMANENT_SESSION_LIFETIME=timedelta(days=90),
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=env_flag(os.environ.get("RPGPUNK_SECURE_COOKIES")),
        BEHIND_PROXY=env_flag(os.environ.get("RPGPUNK_BEHIND_PROXY")),
        # None = Socket.IO only accepts same-origin connections
        CORS_ORIGINS=os.environ.get("RPGPUNK_PUBLIC_URL", "").rstrip("/") or None,
        FRONTEND_DIST=os.environ.get("RPGPUNK_FRONTEND_DIST") or str(REPO_ROOT / "frontend" / "dist"),
    )
    app.config.update(config)

    db_path = None if app.config.get("IN_MEMORY_DB") else str(data_dir / "db.json")
    app.extensions["rpgpunk_store"] = Store(db_path)
    from .characters import migrate_all

    migrate_all(app.extensions["rpgpunk_store"])
    _migrate_map_kinds(app.extensions["rpgpunk_store"], db_path)
    from .api.board import ensure_all_pc_tokens

    ensure_all_pc_tokens(app.extensions["rpgpunk_store"])

    from .api import board, characters, combat, dm, log, maps, misc, npcs, resources, users

    for bp in (users.bp, characters.bp, resources.bp, maps.bp, board.bp, log.bp, misc.bp, dm.bp, combat.bp, npcs.bp):
        app.register_blueprint(bp, url_prefix="/api")

    @app.errorhandler(HTTPException)
    def _http_error(e: HTTPException):
        return jsonify(error=e.description, status=e.code), e.code

    # Serve the built frontend (``npm run build``) so one process hosts everything.
    dist = Path(app.config["FRONTEND_DIST"])

    @app.get("/", defaults={"path": ""})
    @app.get("/<path:path>")
    def _frontend(path: str):
        if path.startswith("api/"):
            return jsonify(error="not found", status=404), 404
        if not dist.exists():
            return "Frontend not built. Run `npm run dev` in frontend/ (or `npm run build`).", 404
        if path and (dist / path).is_file():
            return send_from_directory(dist, path)
        return send_from_directory(dist, "index.html")

    socketio.init_app(app, async_mode="threading", cors_allowed_origins=app.config["CORS_ORIGINS"])
    init_security(app)
    return app
