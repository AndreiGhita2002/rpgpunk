"""The shared main board: placed game elements (DM-controlled) and freehand strokes (everyone)."""

from __future__ import annotations

import re
import time

from flask import Blueprint, abort, g, jsonify

from .. import get_store
from ..auth import dm_required, login_required
from ..realtime import emit_all
from . import body
from .resources import resource_out

bp = Blueprint("board", __name__)

HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
MAX_STROKE_POINTS = 5000
GEOMETRY = ("x", "y", "w", "h", "z", "rotation")


def element_out(store, el: dict) -> dict:
    out = dict(el)
    r = store.resources.get(el["resource_id"])
    out["resource"] = resource_out(r) if r else None
    return out


def _num(v, name: str) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        abort(400, f"{name} must be a number")
    return float(v)


@bp.get("/board")
@login_required
def get_board():
    store = get_store()
    els = sorted(store.board_elements.all(), key=lambda e: e.get("z", 0))
    strokes = sorted(store.strokes.all(), key=lambda s: s.get("ts", 0))
    return jsonify(elements=[element_out(store, e) for e in els], strokes=strokes)


@bp.post("/board/elements")
@dm_required
def place():
    """Body: ``{resource_id, x, y, w?, h?}``. Placed on top of everything else."""
    store = get_store()
    data = body()
    r = store.resources.get(data.get("resource_id", ""))
    if not r:
        abort(400, "no such resource")
    if r["type"] == "sheet":
        c = store.characters.get(r.get("character_id") or "")
        if c and c.get("draft"):
            abort(409, "that character is still being created")
    z = max([e.get("z", 0) for e in store.board_elements.all()] or [0]) + 1
    el = store.board_elements.insert(
        {
            "resource_id": r["id"],
            "x": _num(data.get("x", 0), "x"),
            "y": _num(data.get("y", 0), "y"),
            "w": _num(data.get("w", 320 if r["type"] == "sheet" else 400), "w"),
            "h": _num(data.get("h", 420 if r["type"] == "sheet" else 300), "h"),
            "z": z,
            "rotation": 0.0,
            "placed_by": g.user["id"],
            "ts": time.time(),
        }
    )
    out = element_out(store, el)
    emit_all("board:element", out)
    return jsonify(out), 201


@bp.patch("/board/elements/<element_id>")
@dm_required
def move(element_id: str):
    """Body: any of ``x, y, w, h, z, rotation, page``. ``z: "top"|"bottom"`` also works.

    ``page`` is the 1-based page a PDF element shows to everyone.
    """
    store = get_store()
    if not store.board_elements.get(element_id):
        abort(404, "no such element")
    data = body()
    fields = {}
    for k in GEOMETRY:
        if k not in data:
            continue
        if k == "z" and data[k] in ("top", "bottom"):
            zs = [e.get("z", 0) for e in store.board_elements.all()]
            fields["z"] = (max(zs) + 1) if data[k] == "top" else (min(zs) - 1)
        else:
            fields[k] = _num(data[k], k)
    if "page" in data:
        page = data["page"]
        if isinstance(page, bool) or not isinstance(page, int) or page < 1:
            abort(400, "page must be a positive integer")
        fields["page"] = page
    for k in ("w", "h"):
        if k in fields and fields[k] < 10:
            fields[k] = 10.0
    el = store.board_elements.update(element_id, fields)
    out = element_out(store, el)
    emit_all("board:element", out)
    return jsonify(out)


@bp.delete("/board/elements/<element_id>")
@dm_required
def remove(element_id: str):
    if not get_store().board_elements.delete(element_id):
        abort(404, "no such element")
    emit_all("board:element:deleted", {"id": element_id})
    return jsonify(ok=True)


@bp.post("/board/strokes")
@login_required
def draw():
    """Body: ``{points: [[x, y], ...], width?, color?}``. Players always draw in their own colour."""
    data = body()
    pts = data.get("points")
    if not isinstance(pts, list) or not pts or len(pts) > MAX_STROKE_POINTS:
        abort(400, f"points must be a list of 1-{MAX_STROKE_POINTS} [x, y] pairs")
    clean = []
    for p in pts:
        if not (isinstance(p, (list, tuple)) and len(p) == 2):
            abort(400, "each point must be [x, y]")
        clean.append([round(_num(p[0], "x"), 1), round(_num(p[1], "y"), 1)])
    color = g.user.get("color") or "#ffffff"
    if g.user.get("is_dm") and isinstance(data.get("color"), str) and HEX_COLOR.match(data["color"]):
        color = data["color"]
    width = min(max(_num(data.get("width", 3), "width"), 0.5), 50)
    stroke = get_store().strokes.insert(
        {"user_id": g.user["id"], "color": color, "width": width, "points": clean, "ts": time.time()}
    )
    emit_all("board:stroke", stroke)
    return jsonify(stroke), 201


@bp.delete("/board/strokes/<stroke_id>")
@login_required
def erase(stroke_id: str):
    store = get_store()
    s = store.strokes.get(stroke_id)
    if not s:
        abort(404, "no such stroke")
    if not g.user.get("is_dm") and s["user_id"] != g.user["id"]:
        abort(403, "you can only erase your own drawings")
    store.strokes.delete(stroke_id)
    emit_all("board:stroke:deleted", {"id": stroke_id})
    return jsonify(ok=True)


@bp.delete("/board/strokes")
@dm_required
def clear_strokes():
    get_store().strokes.delete_where(lambda s: True)
    emit_all("board:strokes:cleared", {})
    return jsonify(ok=True)
