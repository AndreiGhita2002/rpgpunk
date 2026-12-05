"""Grid maps made in the DM's map maker.

A grid map is a resource (``type: "gridmap"``, ``map: true``) whose ``grid`` holds the map:

- ``cols`` x ``rows`` square cells (4-80 each); a cell is ``CELL`` px, exactly one board grid cell.
- ``tiles`` / ``props``: ``{"c,r": id}``, one floor and one prop per cell.
- ``edges``: ``{"h:c:r": id}`` (the line above cell c,r) or ``{"v:c:r": id}`` (the line left of it);
  ``c == cols`` / ``r == rows`` are the outer right / bottom border.
- ``images``: free rectangles in map px showing a library image (``resource_id``).
- ``strokes``: freehand ``{color, width, points}`` in map px, ignoring the grid.
- ``texts``: words written on the ground, ``{id, text, x, y, size, color, rotation, opacity}``;
  ``x, y`` (map px) is the middle of the text, ``rotation`` a quarter turn (0/90/180/270).

On the board a grid map is always ``cols*CELL`` x ``rows*CELL`` and sits on the board grid
(see ``board.py``). Saving a map resizes its placed copies, keeping their top-left corner.
"""

from __future__ import annotations

import re
import time

from flask import Blueprint, abort, g, jsonify

from .. import get_store
from ..auth import dm_required
from ..realtime import emit_dm
from ..store import new_id
from . import body
from .resources import resource_out

bp = Blueprint("maps", __name__)

CELL = 32
MIN_CELLS, MAX_CELLS = 4, 80
FLOORS = ("street", "floor", "neon", "grate", "water", "rubble")
PROPS = ("crate", "car", "stall", "terminal", "barrel", "stairs")
EDGES = ("wall", "door", "window", "cover", "fence")
OPACITIES = (1.0, 0.7, 0.4)
MAX_IMAGES = 500
MAX_STROKES = 2000
MAX_STROKE_POINTS = 5000
MAX_TEXTS = 500
MAX_TEXT_LEN = 200
TEXT_SIZES = (6, 160)
ROTATIONS = (0, 90, 180, 270)
HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
CELL_KEY = re.compile(r"^(\d+),(\d+)$")
EDGE_KEY = re.compile(r"^([hv]):(\d+):(\d+)$")


def _num(v, name: str) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        abort(400, f"{name} must be a number")
    return float(v)


def _int(v, name: str, lo: int, hi: int) -> int:
    if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
        abort(400, f"{name} must be a whole number from {lo} to {hi}")
    return v


def clean_grid(data) -> dict:
    """Validate a grid from the map maker; drops anything outside the map."""
    if not isinstance(data, dict):
        abort(400, "grid must be an object")
    cols = _int(data.get("cols"), "cols", MIN_CELLS, MAX_CELLS)
    rows = _int(data.get("rows"), "rows", MIN_CELLS, MAX_CELLS)

    def cells(name: str, allowed: tuple[str, ...]) -> dict:
        src = data.get(name) or {}
        if not isinstance(src, dict):
            abort(400, f"{name} must be an object")
        out = {}
        for k, v in src.items():
            m = CELL_KEY.match(str(k))
            if v not in allowed:
                abort(400, f"unknown {name[:-1]} {v!r}")
            if m and int(m[1]) < cols and int(m[2]) < rows:
                out[f"{int(m[1])},{int(m[2])}"] = v
        return out

    edges = {}
    src = data.get("edges") or {}
    if not isinstance(src, dict):
        abort(400, "edges must be an object")
    for k, v in src.items():
        m = EDGE_KEY.match(str(k))
        if v not in EDGES:
            abort(400, f"unknown edge {v!r}")
        if not m:
            continue
        o, c, r = m[1], int(m[2]), int(m[3])
        if (o == "h" and c < cols and r <= rows) or (o == "v" and c <= cols and r < rows):
            edges[f"{o}:{c}:{r}"] = v

    images = []
    src = data.get("images") or []
    if not isinstance(src, list) or len(src) > MAX_IMAGES:
        abort(400, f"images must be a list of at most {MAX_IMAGES}")
    for im in src:
        if not isinstance(im, dict) or not isinstance(im.get("resource_id"), str):
            abort(400, "each image needs a resource_id")
        x, y = _num(im.get("x"), "image x"), _num(im.get("y"), "image y")
        w, h = _num(im.get("w"), "image w"), _num(im.get("h"), "image h")
        if w < 1 or h < 1:
            abort(400, "images must be at least 1px")
        if x + w <= 0 or y + h <= 0 or x >= cols * CELL or y >= rows * CELL:
            continue
        op = _num(im.get("opacity", 1), "opacity")
        images.append(
            {
                "id": str(im.get("id") or new_id())[:40],
                "resource_id": im["resource_id"][:40],
                "name": str(im.get("name") or "")[:120],
                "x": x, "y": y, "w": w, "h": h,
                "opacity": min(OPACITIES, key=lambda o: abs(o - op)),
            }
        )

    strokes = []
    src = data.get("strokes") or []
    if not isinstance(src, list) or len(src) > MAX_STROKES:
        abort(400, f"strokes must be a list of at most {MAX_STROKES}")
    for s in src:
        if not isinstance(s, dict):
            abort(400, "each stroke must be an object")
        pts = s.get("points")
        if not isinstance(pts, list) or not pts or len(pts) > MAX_STROKE_POINTS:
            abort(400, f"stroke points must be a list of 1-{MAX_STROKE_POINTS} [x, y] pairs")
        clean = []
        for p in pts:
            if not (isinstance(p, (list, tuple)) and len(p) == 2):
                abort(400, "each point must be [x, y]")
            clean.append([round(_num(p[0], "x"), 1), round(_num(p[1], "y"), 1)])
        color = s.get("color")
        strokes.append(
            {
                "color": color if isinstance(color, str) and HEX_COLOR.match(color) else "#ff2a6d",
                "width": min(max(_num(s.get("width", 3), "width"), 0.5), 50),
                "points": clean,
            }
        )

    texts = []
    src = data.get("texts") or []
    if not isinstance(src, list) or len(src) > MAX_TEXTS:
        abort(400, f"texts must be a list of at most {MAX_TEXTS}")
    for t in src:
        if not isinstance(t, dict) or not isinstance(t.get("text"), str):
            abort(400, "each text needs a text")
        words = " ".join(t["text"].split())[:MAX_TEXT_LEN]
        x, y = _num(t.get("x"), "text x"), _num(t.get("y"), "text y")
        if not words or not (0 <= x <= cols * CELL and 0 <= y <= rows * CELL):
            continue
        color = t.get("color")
        rot = _num(t.get("rotation", 0), "rotation") % 360
        texts.append(
            {
                "id": str(t.get("id") or new_id())[:40],
                "text": words,
                "x": round(x, 1), "y": round(y, 1),
                "size": min(max(_num(t.get("size", 20), "size"), TEXT_SIZES[0]), TEXT_SIZES[1]),
                "color": color if isinstance(color, str) and HEX_COLOR.match(color) else "#e6e1f0",
                "rotation": min(ROTATIONS + (360,), key=lambda q: abs(q - rot)) % 360,
                "opacity": min(OPACITIES, key=lambda o: abs(o - _num(t.get("opacity", 1), "opacity"))),
            }
        )

    return {
        "cols": cols,
        "rows": rows,
        "tiles": cells("tiles", FLOORS),
        "props": cells("props", PROPS),
        "edges": edges,
        "images": images,
        "strokes": strokes,
        "texts": texts,
    }


def _name(data: dict, default: str) -> str:
    name = str(data.get("name") or "").strip()[:120]
    return name or default


def _get_map(resource_id: str) -> dict:
    r = get_store().resources.get(resource_id)
    if not r or r.get("type") != "gridmap":
        abort(404, "no such map")
    return r


@bp.get("/maps/<resource_id>")
@dm_required
def get_map(resource_id: str):
    return jsonify(resource_out(_get_map(resource_id)))


@bp.post("/maps")
@dm_required
def create_map():
    """Body: ``{name, grid}``. The map goes to the asset tray under MAPS."""
    data = body()
    r = get_store().resources.insert(
        {
            "type": "gridmap",
            "name": _name(data, "Untitled map"),
            "grid": clean_grid(data.get("grid")),
            "created_by": g.user["id"],
            "created_at": time.time(),
            "updated_at": time.time(),
            "tray": True,
            "map": True,
        }
    )
    emit_dm("resources:changed", {})
    return jsonify(resource_out(r)), 201


@bp.put("/maps/<resource_id>")
@dm_required
def save_map(resource_id: str):
    """Body: ``{name, grid}``. Copies already on the board take the new size, keeping their top-left."""
    from .board import emit_element, free_riders

    store = get_store()
    r = _get_map(resource_id)
    data = body()
    grid = clean_grid(data.get("grid"))
    r = store.resources.update(
        resource_id, {"name": _name(data, r["name"]), "grid": grid, "updated_at": time.time()}
    )
    w, h = grid["cols"] * CELL, grid["rows"] * CELL
    for el in store.board_elements.find(resource_id=resource_id):
        el = store.board_elements.update(el["id"], {"w": float(w), "h": float(h)})
        emit_element(store, el)
        # tokens on cells that no longer exist are let go where they stand
        free_riders(store, el["id"], lambda t: t["c"] >= grid["cols"] or t["r"] >= grid["rows"])
    emit_dm("resources:changed", {})
    return jsonify(resource_out(r))
