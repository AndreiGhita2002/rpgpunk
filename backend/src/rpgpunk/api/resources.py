"""Game resources: uploaded files (images, gifs, pdfs, ...) and character/NPC sheets.

Resources with ``tray: true`` show up in the DM's asset tray in the dock. Players may upload
images too (for their portrait); those are stored with ``tray: false``.
"""

from __future__ import annotations

import mimetypes
import time
from pathlib import Path

from flask import Blueprint, abort, current_app, g, jsonify, request, send_from_directory

from .. import get_store
from ..auth import dm_required, login_required
from ..realtime import emit_all, emit_dm
from ..store import new_id
from . import body

bp = Blueprint("resources", __name__)

ALLOWED = {
    "image/png": "image",
    "image/jpeg": "image",
    "image/webp": "image",
    "image/svg+xml": "image",
    "image/gif": "gif",
    "application/pdf": "pdf",
    "video/mp4": "video",
    "video/webm": "video",
    "audio/mpeg": "audio",
    "audio/ogg": "audio",
    "text/plain": "text",
    "text/markdown": "text",
}


def resource_out(r: dict) -> dict:
    out = dict(r)
    if r.get("file"):
        out["url"] = f"/api/files/{r['id']}"
    if r.get("type") == "gridmap" and r.get("grid"):
        from .maps import with_kinds  # (maps imports this module)

        out["grid"] = with_kinds(get_store(), r["grid"])
    return out


def _upload_dir() -> Path:
    return Path(current_app.config["UPLOAD_DIR"])


@bp.get("/resources")
@dm_required
def list_resources():
    # Sheets are always listed (older drafts were stored with tray: false).
    rs = [r for r in get_store().resources.all() if r.get("tray") or r.get("type") == "sheet"]
    rs.sort(key=lambda r: r.get("created_at", 0))
    return jsonify([resource_out(r) for r in rs])


@bp.post("/resources")
@login_required
def upload():
    """Multipart: ``file`` (+ optional ``name``)."""
    f = request.files.get("file")
    if not f or not f.filename:
        abort(400, "upload a file as form field 'file'")
    mime = f.mimetype or mimetypes.guess_type(f.filename)[0] or ""
    if mime == "application/octet-stream":
        mime = mimetypes.guess_type(f.filename)[0] or mime
    rtype = ALLOWED.get(mime)
    if not rtype:
        abort(415, f"unsupported file type {mime or '?'}")
    is_dm = bool(g.user.get("is_dm"))
    if not is_dm and rtype not in ("image", "gif"):
        abort(403, "players can only upload images")

    rid = new_id()
    ext = mimetypes.guess_extension(mime) or Path(f.filename).suffix or ""
    stored = f"{rid}{ext}"
    f.save(_upload_dir() / stored)
    r = get_store().resources.insert(
        {
            "id": rid,
            "type": rtype,
            "name": (request.form.get("name") or f.filename)[:120],
            "file": stored,
            "mime": mime,
            "original_name": f.filename,
            "created_by": g.user["id"],
            "created_at": time.time(),
            "tray": is_dm and request.form.get("tray", "true") != "false",
            # images uploaded as maps get the cyan MAP frame on the board and sit in the MAPS tab
            "map": rtype in ("image", "gif") and request.form.get("map") == "true",
        }
    )
    if r["tray"]:
        emit_dm("resources:changed", {})
    return jsonify(resource_out(r)), 201


@bp.patch("/resources/<resource_id>")
@dm_required
def rename(resource_id: str):
    store = get_store()
    r = store.resources.get(resource_id)
    if not r:
        abort(404, "no such resource")
    data = body()
    fields = {}
    if "name" in data:
        fields["name"] = str(data["name"])[:120]
    if "tray" in data:
        fields["tray"] = bool(data["tray"])
    if "map" in data:
        fields["map"] = bool(data["map"]) and r["type"] in ("image", "gif")
    r = store.resources.update(resource_id, fields)
    emit_dm("resources:changed", {})
    emit_all("resource:updated", resource_out(r))
    return jsonify(resource_out(r))


@bp.delete("/resources/<resource_id>")
@dm_required
def delete(resource_id: str):
    store = get_store()
    r = store.resources.get(resource_id)
    if not r:
        abort(404, "no such resource")
    if r["type"] == "sheet":
        abort(400, "delete the character instead")
    store.resources.delete(resource_id)
    if r.get("file"):
        (_upload_dir() / r["file"]).unlink(missing_ok=True)
    from .board import free_riders

    for el in store.board_elements.find(resource_id=resource_id):
        store.board_elements.delete(el["id"])
        (emit_dm if el.get("hidden") else emit_all)("board:element:deleted", {"id": el["id"]})
        free_riders(store, el["id"])
    emit_dm("resources:changed", {})
    return jsonify(ok=True)


@bp.get("/files/<resource_id>")
@login_required
def serve_file(resource_id: str):
    # Any logged-in user may fetch by id; ids are unguessable uuids and this is a game among friends.
    r = get_store().resources.get(resource_id)
    if not r or not r.get("file"):
        abort(404, "no such file")
    return send_from_directory(_upload_dir(), r["file"], mimetype=r.get("mime"), max_age=3600)
