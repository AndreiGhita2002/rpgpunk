"""Grid maps made in the DM's map maker.

A grid map is a resource (``type: "gridmap"``, ``map: true``) whose ``grid`` holds the map:

- ``cols`` x ``rows`` square cells (4-80 each); a cell is ``CELL`` px, exactly one board grid cell.
- ``tiles`` / ``props``: ``{"c,r": id}``, one floor and one prop per cell: a built-in id or a type from
  the DM's shared library (``map_kinds``).
- ``edges``: ``{"h:c:r": id}`` (the line above cell c,r) or ``{"v:c:r": id}`` (the line left of it);
  ``c == cols`` / ``r == rows`` are the outer right / bottom border.
- ``images``: free rectangles in map px showing a library image (``resource_id``).
- ``strokes``: freehand ``{color, width, points}`` in map px, ignoring the grid.
- ``texts``: words written on the ground, ``{id, text, x, y, size, color, rotation, opacity}``;
  ``x, y`` (map px) is the middle of the text, ``rotation`` a quarter turn (0/90/180/270).

The shared library (``map_kinds``, edited in the map maker): floor and prop types the DM made, ``{id: "c-…",
layer: floor|prop, label, glyph, fg, bg (floors), solid (props), image?}``; ``image`` is a library image
drawn in the cell, and a solid prop blocks movement and gives cover like a crate (see ``terrain.py``). Maps
store only the ids; a map going out (``resource_out``) carries ``grid.kinds``, the types it uses, as they
are now. Changing or deleting a type re-sends every placed map that uses it; deleting clears its cells.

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
from ..terrain import PROPS as PROP_KINDS
from . import body
from .resources import resource_out

bp = Blueprint("maps", __name__)

CELL = 32
MIN_CELLS, MAX_CELLS = 4, 80
FLOORS = ("street", "floor", "neon", "grate", "water", "rubble")
PROPS = tuple(PROP_KINDS)
MAX_KINDS = 300
KIND_ID = re.compile(r"^c-[a-z0-9]{1,16}$")
KIND_LAYERS = ("floor", "prop")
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


def _color(v, default: str) -> str:
    return v.lower() if isinstance(v, str) and HEX_COLOR.match(v) else default


def clean_kind(v, layer: str | None = None) -> dict:
    """One floor / prop type for the library; ``layer`` is kept when changing an existing one."""
    if not isinstance(v, dict):
        abort(400, "a tile type must be an object")
    layer = layer or v.get("layer")
    if layer not in KIND_LAYERS:
        abort(400, "a tile type needs a layer: floor or prop")
    kind = {
        "layer": layer,
        "label": " ".join(str(v.get("label") or "").split())[:40] or "Custom",
        # a few characters (an emoji can be two or three code points)
        "glyph": "".join(str(v.get("glyph") or "").split())[:4],
        "fg": _color(v.get("fg"), "#e6e1f0"),
    }
    if layer == "floor":
        kind["bg"] = _color(v.get("bg"), "#1d1830")
    else:
        kind["solid"] = bool(v.get("solid"))
    image = v.get("image")
    if isinstance(image, str) and image:
        kind["image"] = image[:40]
    return kind


def _normalize_kind(v: dict, layer: str) -> dict:
    """``clean_kind`` without the 400s, for migrating stored data."""
    kind = {
        "layer": layer,
        "label": " ".join(str(v.get("label") or "").split())[:40] or "Custom",
        "glyph": "".join(str(v.get("glyph") or "").split())[:4],
        "fg": _color(v.get("fg"), "#e6e1f0"),
    }
    if layer == "floor":
        kind["bg"] = _color(v.get("bg"), "#1d1830")
    else:
        kind["solid"] = bool(v.get("solid"))
    if isinstance(v.get("image"), str) and v["image"]:
        kind["image"] = v["image"][:40]
    return kind


def maps_with_own_kinds(store) -> list[dict]:
    """Grid maps still in the old format: their own types in ``grid.kinds``."""
    return [r for r in store.resources.find(type="gridmap") if "kinds" in (r.get("grid") or {})]


def migrate_map_kinds(store) -> list[str]:
    """Move maps' own types (``grid.kinds``, the first version of custom types) into the shared library.

    Nothing is dropped: every type a map defined goes into the library (used or not) and every cell keeps
    its type. A type whose id is already in the library with the same look is shared; with a different
    look (two maps that changed a copied type separately) it gets a new id, and that map's cells follow.
    Safe to run again: maps without ``grid.kinds`` are left alone. Returns one line per change.
    """
    report = []
    lib = kind_library(store)
    for r in sorted(maps_with_own_kinds(store), key=lambda r: r.get("created_at", 0)):
        grid = r["grid"]
        own = grid.pop("kinds") or {}
        own = own if isinstance(own, dict) else {}
        tiles, props = grid.get("tiles") or {}, grid.get("props") or {}
        rename = {}
        for i, (old_id, v) in enumerate(own.items()):
            v = v if isinstance(v, dict) else {}
            # the layer it was painted on wins; then what it says; floors otherwise
            layer = ("prop" if old_id in props.values() and old_id not in tiles.values() else
                     "floor" if old_id in tiles.values() else v.get("layer") if v.get("layer") in KIND_LAYERS else "floor")
            kind = _normalize_kind(v, layer)
            have = lib.get(old_id)
            if have and _kind_public(have) == kind:
                continue
            new = old_id if KIND_ID.match(str(old_id)) and not have else f"c-{new_id()[:12]}"
            lib[new] = store.map_kinds.insert({"id": new, **kind, "created_at": r.get("created_at", 0) + i / 1000})
            if new != old_id:
                rename[old_id] = new
            report.append(f"{r.get('name')!r}: {kind['label']!r} ({layer}) -> library as {new}")
        for layer in ("tiles", "props"):
            grid[layer] = {c: rename.get(v, v) for c, v in (grid.get(layer) or {}).items()}
        store.resources.replace({**r, "grid": grid})
        if not own:
            report.append(f"{r.get('name')!r}: empty grid.kinds removed")
    return report


def kind_library(store) -> dict[str, dict]:
    return {k["id"]: k for k in store.map_kinds.all()}


def _kind_public(k: dict) -> dict:
    return {f: k[f] for f in ("layer", "label", "glyph", "fg", "bg", "solid", "image") if f in k}


def with_kinds(store, grid: dict) -> dict:
    """The grid as sent out: with ``kinds``, the library types it uses as they are now."""
    lib = kind_library(store)
    used = set((grid.get("tiles") or {}).values()) | set((grid.get("props") or {}).values())
    return {**grid, "kinds": {k: _kind_public(lib[k]) for k in sorted(used) if k in lib}}


def _uses(grid: dict, kind_id: str) -> int:
    return sum(v == kind_id for layer in ("tiles", "props") for v in (grid.get(layer) or {}).values())


def clean_grid(data) -> dict:
    """Validate a grid from the map maker; drops anything outside the map."""
    if not isinstance(data, dict):
        abort(400, "grid must be an object")
    cols = _int(data.get("cols"), "cols", MIN_CELLS, MAX_CELLS)
    rows = _int(data.get("rows"), "rows", MIN_CELLS, MAX_CELLS)
    lib = kind_library(get_store())

    def cells(name: str, allowed: tuple[str, ...]) -> dict:
        layer = "floor" if name == "tiles" else "prop"
        allowed = allowed + tuple(k for k, v in lib.items() if v["layer"] == layer)
        src = data.get(name) or {}
        if not isinstance(src, dict):
            abort(400, f"{name} must be an object")
        out = {}
        for k, v in src.items():
            m = CELL_KEY.match(str(k))
            if isinstance(v, str) and KIND_ID.match(v) and v not in lib:
                continue  # a library type deleted while the map was being edited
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


# ---- the shared library of floor / prop types


@bp.get("/maps/kinds")
@dm_required
def list_kinds():
    """Every type, oldest first, with ``maps``: how many saved maps use it."""
    store = get_store()
    grids = [r.get("grid") or {} for r in store.resources.find(type="gridmap")]
    kinds = sorted(store.map_kinds.all(), key=lambda k: k.get("created_at", 0))
    return jsonify([{**k, "maps": sum(_uses(gr, k["id"]) > 0 for gr in grids)} for k in kinds])


@bp.post("/maps/kinds")
@dm_required
def create_kind():
    store = get_store()
    if len(store.map_kinds.all()) >= MAX_KINDS:
        abort(400, f"the library holds at most {MAX_KINDS} types")
    k = store.map_kinds.insert({"id": f"c-{new_id()[:12]}", **clean_kind(body()), "created_at": time.time()})
    emit_dm("map_kinds:changed", {})
    return jsonify({**k, "maps": 0}), 201


def _get_kind(kind_id: str) -> dict:
    k = get_store().map_kinds.get(kind_id)
    if not k:
        abort(404, "no such tile type")
    return k


def _resend_maps(store, map_ids: list[str]) -> None:
    """Placed copies of these maps go out again (with their types as they are now)."""
    from .board import emit_element

    for el in store.board_elements.find(lambda e: e.get("resource_id") in map_ids):
        emit_element(store, el)
    emit_dm("resources:changed", {})
    emit_dm("map_kinds:changed", {})


@bp.put("/maps/kinds/<kind_id>")
@dm_required
def save_kind(kind_id: str):
    """Change a type everywhere it's used; its layer stays."""
    store = get_store()
    old = _get_kind(kind_id)
    k = store.map_kinds.replace({"id": kind_id, **clean_kind(body(), old["layer"]), "created_at": old.get("created_at", 0)})
    using = [r for r in store.resources.find(type="gridmap") if _uses(r.get("grid") or {}, kind_id)]
    _resend_maps(store, [r["id"] for r in using])
    return jsonify({**k, "maps": len(using)})


@bp.delete("/maps/kinds/<kind_id>")
@dm_required
def delete_kind(kind_id: str):
    """Remove a type from the library and clear its cells on every map."""
    store = get_store()
    _get_kind(kind_id)
    store.map_kinds.delete(kind_id)
    changed = []
    for r in store.resources.find(type="gridmap"):
        grid = r.get("grid") or {}
        if not _uses(grid, kind_id):
            continue
        for layer in ("tiles", "props"):
            grid[layer] = {c: v for c, v in (grid.get(layer) or {}).items() if v != kind_id}
        store.resources.update(r["id"], {"grid": grid, "updated_at": time.time()})
        changed.append(r["id"])
    _resend_maps(store, changed)
    return jsonify({"maps": len(changed)})
