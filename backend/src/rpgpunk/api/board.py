"""The shared main board: placed game elements (DM-controlled) and freehand strokes (everyone).

Elements either show a resource (``resource_id``) or are a token (``token: {kind: pc|enemy|sheet}``).
``enemy`` tokens may carry their own ``icon`` (any short unicode, e.g. an emoji) and ``color``; the DM
keeps reusable ones as token presets (``/board/token-presets``) in the NPCS tray.
``hidden`` elements exist for the DM only: players never receive them, and un-hiding one
reaches players as if it had just been placed.

Grid maps (resources made in the map maker, see ``maps.py``) always sit on the board grid: their
top-left snaps to a multiple of ``CELL`` and their size is the map's, never stretched. A token
dropped over one lands in the centre of a cell and belongs to it (``on_map: {map_id, c, r}``, with
``map_id`` the map's element id); it then rides along when the map moves. Dropped anywhere else a
token is free and stays where it was let go. The DM can turn snapping off (``settings.snap_tokens``).
"""

from __future__ import annotations

import re
import time

from flask import Blueprint, abort, g, jsonify, request

from .. import characters, get_store
from ..auth import dm_required, login_required
from ..realtime import emit_all, emit_dm, emit_players, emit_user
from ..store import new_id
from ..terrain import Terrain, door_cells
from . import body
from .resources import resource_out

bp = Blueprint("board", __name__)

HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
MAX_STROKE_POINTS = 5000
GEOMETRY = ("x", "y", "w", "h", "z", "rotation")


TOKEN_KINDS = ("pc", "enemy", "sheet")
TOKEN_SIZE = 32.0  # one board grid cell
CELL = 32
SETTINGS_ID = "board"
DEFAULT_SETTINGS = {"snap_tokens": True, "diagonal_sqrt2": False, "cover_penalty": 4, "hp_bars": "owners", "weapon_sounds": True}
HP_BARS = ("everyone", "owners")  # who sees tokens' health bars, besides the DM
MAX_COVER_PENALTY = 10
PRESETS_ID = "token_presets"
MAX_ICON = 16  # code points: room for ZWJ emoji sequences
MAX_PRESETS = 200


def board_settings(store) -> dict:
    doc = store.settings.get(SETTINGS_ID) or {}
    return {k: doc.get(k, v) for k, v in DEFAULT_SETTINGS.items()}


def token_look(data: dict) -> dict:
    """The optional ``icon`` / ``color`` of an enemy token (anything else about them is dropped)."""
    out = {}
    icon = data.get("icon")
    if isinstance(icon, str) and icon.strip():
        out["icon"] = icon.strip()[:MAX_ICON]
    color = data.get("color")
    if isinstance(color, str) and HEX_COLOR.match(color):
        out["color"] = color.lower()
    return out


def token_presets(store) -> list[dict]:
    return (store.settings.get(PRESETS_ID) or {}).get("presets", [])


def save_token_presets(store, presets: list[dict]) -> list[dict]:
    if store.settings.get(PRESETS_ID):
        store.settings.update(PRESETS_ID, {"presets": presets})
    else:
        store.settings.insert({"id": PRESETS_ID, "presets": presets})
    emit_dm("board:token-presets", presets)
    return presets


def snap(v: float) -> float:
    return float(round(v / CELL) * CELL)


def grid_of(store, el: dict | None) -> dict | None:
    """The grid of a placed grid map, or None for anything else."""
    if not el or not el.get("resource_id"):
        return None
    r = store.resources.get(el["resource_id"])
    return r.get("grid") if r and r.get("type") == "gridmap" else None


def riders_of(store, map_element_id: str) -> list[dict]:
    return store.board_elements.find(lambda e: (e.get("on_map") or {}).get("map_id") == map_element_id)


def free_riders(store, map_element_id: str, which=lambda on_map: True) -> None:
    """Tokens on a map that's gone (or a cell that's gone) stay where they are, now free."""
    for t in riders_of(store, map_element_id):
        if which(t["on_map"]):
            emit_element(store, store.board_elements.update(t["id"], {"on_map": None}))


def snap_token(store, user: dict, token: dict, x: float, y: float) -> dict:
    """Where a token dropped with its top-left at (x, y) lands: ``{x, y, on_map}``.

    Over a grid map (the topmost one the user can see, by its centre) it goes to the centre of
    that cell; otherwise it stays exactly where it was dropped.
    """
    w, h = token.get("w", TOKEN_SIZE), token.get("h", TOKEN_SIZE)
    cx, cy = x + w / 2, y + h / 2
    if board_settings(store)["snap_tokens"]:
        maps = [
            (e, grid)
            for e in store.board_elements.all()
            if e["id"] != token["id"] and visible(user, e) and (grid := grid_of(store, e))
        ]
        for m, grid in sorted(maps, key=lambda p: -p[0].get("z", 0)):
            c, r = int((cx - m["x"]) // CELL), int((cy - m["y"]) // CELL)
            if 0 <= c < grid["cols"] and 0 <= r < grid["rows"]:
                return {
                    "x": m["x"] + c * CELL + CELL / 2 - w / 2,
                    "y": m["y"] + r * CELL + CELL / 2 - h / 2,
                    "on_map": {"map_id": m["id"], "c": c, "r": r},
                }
    return {"x": x, "y": y, "on_map": None}


def token_character(store, token: dict) -> dict | None:
    """The sheet a token shows: a player's current character (``pc``) or a given sheet (``sheet``)."""
    if token.get("kind") == "pc":
        u = store.users.get(token.get("user_id") or "")
        c = store.characters.get((u or {}).get("character_id") or "")
    elif token.get("kind") == "sheet":
        c = store.characters.get(token.get("character_id") or "")
    else:
        return None
    return None if not c or c.get("draft") else c


def move_of(c: dict | None, d: dict | None = None) -> int:
    """Squares per move action (a square is 2 m); armour slows you down."""
    if not c:
        return 0
    d = d or characters.derived(c)
    return max(0, characters._int((c.get("stats") or {}).get("MOVE")) - d["armor_penalty"])


def element_out(store, el: dict, for_dm: bool = True, viewer_id: str | None = None) -> dict:
    """An element as sent to a viewer. Players get a token's HP when ``settings.hp_bars`` is "everyone", or
    when the token is theirs ("owners": their PC, their hireling)."""
    out = dict(el)
    out.setdefault("hidden", False)
    r = store.resources.get(el["resource_id"]) if el.get("resource_id") else None
    out["resource"] = resource_out(r) if r else None
    token = el.get("token") or {}
    if token.get("kind") in ("pc", "sheet"):
        # The token shows its character: handle, portrait and HP, when it has them.
        c = token_character(store, token)
        image = (c or {}).get("image")
        hp = None
        move = None
        owner = token_owner(token, c)
        mine = for_dm or bool(viewer_id and owner == viewer_id)
        show_hp = c and (mine or board_settings(store)["hp_bars"] == "everyone")
        if c and (mine or c.get("kind") == "pc"):
            move = move_of(c, characters.derived(c))
        if show_hp:
            d = characters.derived(c)
            if d["hp_max"] > 0:
                hp = {
                    "current": characters._int(c.get("hp_current")),
                    "max": d["hp_max"],
                    "seriously_wounded": d["seriously_wounded_threshold"],
                }
        out["token"] = {
            **token,
            "handle": (c or {}).get("handle", ""),
            "portrait": image if isinstance(image, str) and image else None,  # the sheet keeps a URL
            "hp": hp,  # for the token's health bar; None without a (finished) sheet
            "move": move,  # for the movement range while dragging; None like hp
            "sheet_kind": (c or {}).get("kind"),
            "owner_id": (c or {}).get("owner_id"),
        }
    return out


def token_owner(token: dict, c: dict | None) -> str | None:
    """The player a token belongs to: a PC token's player, or the owner of the sheet it shows."""
    if token.get("kind") == "pc" and token.get("user_id"):
        return token["user_id"]
    return (c or {}).get("owner_id")


def owns_token(user: dict, el: dict) -> bool:
    """Players may move (only) tokens of their own character: their PC token, or a token of their sheet."""
    t = el.get("token") or {}
    if t.get("kind") == "pc":
        return t.get("user_id") == user.get("id")
    if t.get("kind") == "sheet":
        c = get_store().characters.get(t.get("character_id") or "")
        return bool(c) and bool(c.get("owner_id")) and c.get("owner_id") == user.get("id")
    return False


def sheet_tokens_of(store, character_id: str) -> list[dict]:
    return store.board_elements.find(lambda e: (e.get("token") or {}).get("character_id") == character_id)


def emit_character_tokens(store, c: dict) -> None:
    """Re-send every token showing this character (its handle, portrait or HP changed)."""
    for el in sheet_tokens_of(store, c["id"]):
        emit_element(store, el)
    if c.get("kind") == "pc":
        emit_pc_tokens(store, c.get("owner_id"))


def pc_tokens_of(store, user_id: str) -> list[dict]:
    return store.board_elements.find(lambda e: (e.get("token") or {}).get("user_id") == user_id)


def ensure_pc_token(store, user: dict | None, emit: bool = True) -> dict | None:
    """Give a player with a character a token on the board, once.

    The ``pc_token_placed`` flag on the user means a token the DM deletes isn't brought back;
    the DM can still place one from the dock.
    """
    if not user or user.get("is_dm") or user.get("pc_token_placed"):
        return None
    if not user.get("character_id") or not user.get("onboarded"):  # still in character creation
        return None
    if pc_tokens_of(store, user["id"]):
        store.users.update(user["id"], {"pc_token_placed": True})
        return None
    els = store.board_elements.all()
    n = sum(1 for e in els if (e.get("token") or {}).get("kind") == "pc")
    el = store.board_elements.insert(
        {
            "x": 80.0 + (TOKEN_SIZE + 16) * n,
            "y": 80.0,
            "z": max([e.get("z", 0) for e in els] or [0]) + 1,
            "rotation": 0.0,
            "hidden": False,
            "placed_by": user["id"],
            "ts": time.time(),
            "resource_id": None,
            "token": {"kind": "pc", "label": "", "user_id": user["id"]},
            "w": TOKEN_SIZE,
            "h": TOKEN_SIZE,
        }
    )
    store.users.update(user["id"], {"pc_token_placed": True})
    if emit:
        emit_element(store, el)
    return el


def ensure_all_pc_tokens(store) -> None:
    """Startup: players who already had a character before tokens were automatic get one."""
    for u in store.users.all():
        ensure_pc_token(store, u, emit=False)


def emit_pc_tokens(store, user_id: str | None) -> None:
    """Re-send a player's tokens (their character's handle or portrait changed)."""
    if user_id:
        for el in pc_tokens_of(store, user_id):
            emit_element(store, el)


def visible(user: dict, el: dict) -> bool:
    return bool(user.get("is_dm")) or not el.get("hidden")


def emit_element(store, el: dict, was_hidden: bool | None = None) -> None:
    """Send an element to whoever may see it; players lose it when it gets hidden."""
    out = element_out(store, el)
    if el.get("hidden"):
        emit_dm("board:element", out)
        if was_hidden is False:
            emit_players("board:element:deleted", {"id": el["id"]})
        return
    players_out = element_out(store, el, for_dm=False)
    if players_out == out:
        emit_all("board:element", out)
    else:
        emit_dm("board:element", out)
        emit_players("board:element", players_out)
        # the token's owner sees more (its health bar): their copy follows the players' one (same socket, in order)
        token = el.get("token") or {}
        owner = token_owner(token, token_character(store, token)) if token.get("kind") in ("pc", "sheet") else None
        if owner:
            mine = element_out(store, el, for_dm=False, viewer_id=owner)
            if mine != players_out:
                emit_user(owner, "board:element", mine)


def _restack(store, element_id: str, step: int) -> list[dict]:
    """Move one element ``step`` places up/down the stack and renumber z as 1..n.

    Returns every element whose z changed.
    """
    els = sorted(store.board_elements.all(), key=lambda e: (e.get("z", 0), e.get("ts", 0)))
    i = next(i for i, e in enumerate(els) if e["id"] == element_id)
    j = min(max(i + step, 0), len(els) - 1)
    els.insert(j, els.pop(i))
    changed = []
    for n, e in enumerate(els, start=1):
        if e.get("z") != n:
            changed.append(store.board_elements.update(e["id"], {"z": n}))
    return changed


def _num(v, name: str) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        abort(400, f"{name} must be a number")
    return float(v)


@bp.get("/board")
@login_required
def get_board():
    store = get_store()
    els = sorted(
        (e for e in store.board_elements.all() if visible(g.user, e)), key=lambda e: e.get("z", 0)
    )
    strokes = sorted(store.strokes.all(), key=lambda s: s.get("ts", 0))
    extra = {"token_presets": token_presets(store)} if g.user.get("is_dm") else {}
    return jsonify(
        elements=[element_out(store, e, bool(g.user.get("is_dm")), g.user["id"]) for e in els],
        strokes=strokes,
        settings=board_settings(store),
        **extra,
    )


@bp.patch("/board/settings")
@dm_required
def edit_settings():
    """Body: any of ``snap_tokens`` (tokens dropped on a map snap to its cells), ``diagonal_sqrt2``
    (a diagonal step costs √2 squares when moving and measuring range, not 1) and ``cover_penalty``
    (0-10: taken off a shot through cover) and ``hp_bars`` ("everyone" or "owners": who sees tokens'
    health bars besides the DM) and ``weapon_sounds`` (attacks make sound on everyone's board, the DM's too;
    off: silent, the shots are still drawn). They apply to everyone; clients reload the board when hp_bars changes."""
    store = get_store()
    data = body()
    fields = {k: bool(data[k]) for k in ("snap_tokens", "diagonal_sqrt2", "weapon_sounds") if k in data}
    if "cover_penalty" in data:
        v = data["cover_penalty"]
        if isinstance(v, bool) or not isinstance(v, int) or not 0 <= v <= MAX_COVER_PENALTY:
            abort(400, f"cover_penalty must be a whole number 0-{MAX_COVER_PENALTY}")
        fields["cover_penalty"] = v
    if "hp_bars" in data:
        if data["hp_bars"] not in HP_BARS:
            abort(400, "hp_bars must be " + " or ".join(HP_BARS))
        fields["hp_bars"] = data["hp_bars"]
    if store.settings.get(SETTINGS_ID):
        store.settings.update(SETTINGS_ID, fields)
    else:
        store.settings.insert({"id": SETTINGS_ID, **DEFAULT_SETTINGS, **fields})
    out = board_settings(store)
    emit_all("board:settings", out)
    return jsonify(out)


def preset_fields(data: dict, partial: bool) -> dict:
    fields = token_look(data)
    if "label" in data or not partial:
        fields["label"] = str(data.get("label") or "").strip()[:40]
    if not partial and "icon" not in fields:
        abort(400, "icon must be some unicode, e.g. an emoji")
    if not partial and "color" not in fields:
        abort(400, "color must be #rrggbb")
    return fields


@bp.get("/board/token-presets")
@dm_required
def get_token_presets():
    return jsonify(token_presets(get_store()))


@bp.post("/board/token-presets")
@dm_required
def add_token_preset():
    """Body: ``{label?, icon, color}``: a reusable NPC token for the NPCS tray (DM only)."""
    store = get_store()
    presets = token_presets(store)
    if len(presets) >= MAX_PRESETS:
        abort(400, f"at most {MAX_PRESETS} token presets")
    preset = {"id": new_id(), **preset_fields(body(), partial=False)}
    save_token_presets(store, [*presets, preset])
    return jsonify(preset), 201


@bp.patch("/board/token-presets/<preset_id>")
@dm_required
def edit_token_preset(preset_id: str):
    """Body: any of ``label, icon, color``. Tokens already on the board keep their look."""
    store = get_store()
    presets = token_presets(store)
    i = next((i for i, p in enumerate(presets) if p["id"] == preset_id), None)
    if i is None:
        abort(404, "no such token preset")
    presets[i] = {**presets[i], **preset_fields(body(), partial=True)}
    save_token_presets(store, presets)
    return jsonify(presets[i])


@bp.delete("/board/token-presets/<preset_id>")
@dm_required
def delete_token_preset(preset_id: str):
    store = get_store()
    presets = token_presets(store)
    if not any(p["id"] == preset_id for p in presets):
        abort(404, "no such token preset")
    save_token_presets(store, [p for p in presets if p["id"] != preset_id])
    return jsonify(ok=True)


@bp.post("/board/elements")
@dm_required
def place():
    """Body: ``{resource_id, x, y, w?, h?, hidden?}`` or ``{token: {kind, user_id?, character_id?, label?}, x, y}``.

    Tokens: ``pc`` is a square in that player's colour, ``enemy`` a skull square (or its own ``icon`` in
    its own ``color``), ``sheet`` a square
    for any character sheet (NPCs too; several may share one sheet). A player has one ``pc`` token:
    placing theirs again moves the existing one (200, not 201). A ``sheet`` token of a sheet that is a
    player's current character is that player's ``pc`` token.
    Placed on top of everything else.
    """
    store = get_store()
    data = body()
    z = max([e.get("z", 0) for e in store.board_elements.all()] or [0]) + 1
    doc = {
        "x": _num(data.get("x", 0), "x"),
        "y": _num(data.get("y", 0), "y"),
        "z": z,
        "rotation": 0.0,
        "hidden": bool(data.get("hidden", False)),
        "placed_by": g.user["id"],
        "ts": time.time(),
    }
    token = data.get("token")
    if token is not None:
        if not isinstance(token, dict) or token.get("kind") not in TOKEN_KINDS:
            abort(400, "token.kind must be pc, enemy or sheet")
        t = {"kind": token["kind"], "label": str(token.get("label") or "")[:40]}
        if t["kind"] == "enemy":
            t |= token_look(token)
        if t["kind"] == "sheet":
            c = store.characters.get(token.get("character_id") or "")
            if not c:
                abort(400, "no such character")
            if c.get("draft"):
                abort(409, "that character is still being created")
            player = next((u for u in store.users.find(character_id=c["id"]) if not u.get("is_dm")), None)
            if player:
                t, token = {"kind": "pc", "label": ""}, {"kind": "pc", "user_id": player["id"]}
            else:
                t["character_id"] = c["id"]
        if t["kind"] == "pc":
            u = store.users.get(token.get("user_id") or "")
            if not u or u.get("is_dm"):
                abort(400, "token.user_id must be a player")
            t["user_id"] = u["id"]
            existing = pc_tokens_of(store, u["id"])
            if existing:
                # One token per PC: placing it again moves the one already there (to the top).
                spot = snap_token(store, g.user, existing[0], doc["x"], doc["y"])
                el = store.board_elements.update(existing[0]["id"], {**spot, "z": z})
                emit_element(store, el)
                return jsonify(element_out(store, el)), 200
            store.users.update(u["id"], {"pc_token_placed": True})
        doc |= {"resource_id": None, "token": t, "w": TOKEN_SIZE, "h": TOKEN_SIZE}
    else:
        r = store.resources.get(data.get("resource_id", ""))
        if not r:
            abort(400, "no such resource")
        if r["type"] == "sheet":
            c = store.characters.get(r.get("character_id") or "")
            if c and c.get("draft"):
                abort(409, "that character is still being created")
        sheet = r["type"] == "sheet"
        doc |= {
            "resource_id": r["id"],
            "w": _num(data.get("w", 240 if sheet else 400), "w"),
            "h": _num(data.get("h", 200 if sheet else 300), "h"),
        }
        if r["type"] == "gridmap":
            # on the board grid, at the map's own size
            grid = r["grid"]
            doc |= {"x": snap(doc["x"]), "y": snap(doc["y"]), "w": float(grid["cols"] * CELL), "h": float(grid["rows"] * CELL)}
    if token is not None:
        doc["id"] = new_id()
        doc |= snap_token(store, g.user, doc, doc["x"], doc["y"])
    el = store.board_elements.insert(doc)
    emit_element(store, el)
    return jsonify(element_out(store, el)), 201


@bp.patch("/board/elements/<element_id>")
@login_required
def move(element_id: str):
    """Body: any of ``x, y, w, h, z, rotation, page, hidden``; on a grid map also ``open_doors`` (its door
    edge keys that are open, see terrain.py).

    ``z`` may also be ``"up"``/``"down"`` (one place, renumbering the stack) or ``"top"``/``"bottom"``.
    ``page`` is the 1-based page a PDF element shows to everyone.
    Players may only send ``x``/``y`` for their own character's token.
    """
    store = get_store()
    before = store.board_elements.get(element_id)
    if not g.user.get("is_dm"):
        if not before or not visible(g.user, before) or not owns_token(g.user, before):
            abort(403, "DM only")
        if set(body()) - {"x", "y"}:
            abort(403, "you can only move your token")
    if not before:
        abort(404, "no such element")
    data = body()
    fields = {}
    restacked: list[dict] = []
    for k in GEOMETRY:
        if k not in data:
            continue
        if k == "z" and data[k] in ("up", "down"):
            restacked = _restack(store, element_id, 1 if data[k] == "up" else -1)
        elif k == "z" and data[k] in ("top", "bottom"):
            zs = [e.get("z", 0) for e in store.board_elements.all()]
            fields["z"] = (max(zs) + 1) if data[k] == "top" else (min(zs) - 1)
        else:
            fields[k] = _num(data[k], k)
    if "hidden" in data:
        fields["hidden"] = bool(data["hidden"])
    if "page" in data:
        page = data["page"]
        if isinstance(page, bool) or not isinstance(page, int) or page < 1:
            abort(400, "page must be a positive integer")
        fields["page"] = page
    if "open_doors" in data:
        grid = grid_of(store, before)
        doors = data["open_doors"]
        if grid is None or not isinstance(doors, list) or not all(isinstance(k, str) for k in doors):
            abort(400, "open_doors is a list of a map's door edges")
        edges = grid.get("edges") or {}
        fields["open_doors"] = sorted({k for k in doors if edges.get(k) == "door"})
    for k in ("w", "h"):
        if k in fields and fields[k] < 10:
            fields[k] = 10.0
    riders: list[dict] = []
    if grid_of(store, before) is not None:
        # Maps sit on the board grid at their own size: no stretching or turning.
        for k in ("w", "h", "rotation"):
            fields.pop(k, None)
        for k in ("x", "y"):
            if k in fields:
                fields[k] = snap(fields[k])
        dx, dy = fields.get("x", before["x"]) - before["x"], fields.get("y", before["y"]) - before["y"]
        if dx or dy:
            # tokens on the map ride along, keeping their cells
            for t in riders_of(store, element_id):
                riders.append(store.board_elements.update(t["id"], {"x": t["x"] + dx, "y": t["y"] + dy}))
    elif before.get("token") and ("x" in fields or "y" in fields):
        fields |= snap_token(store, g.user, before, fields.get("x", before["x"]), fields.get("y", before["y"]))
    for other in restacked:
        if other["id"] != element_id:
            emit_element(store, other)
    el = store.board_elements.update(element_id, fields) if fields else store.board_elements.get(element_id)
    emit_element(store, el, was_hidden=bool(before.get("hidden")))
    for t in riders:
        emit_element(store, t)
    return jsonify(element_out(store, el, bool(g.user.get("is_dm")), g.user["id"]))


@bp.post("/board/elements/<element_id>/doors")
@login_required
def door(element_id: str):
    """Body ``{key, open}``: open or close one door of a grid map. The DM can work any door; a player one
    their character's token can reach this move: one of the six cells beside it (diagonals included) is
    within MOVE squares, going round walls (see terrain.py)."""
    store = get_store()
    el = store.board_elements.get(element_id)
    if not el or not visible(g.user, el):
        abort(404, "no such map")
    grid = grid_of(store, el)
    data = body()
    key = data.get("key")
    if grid is None or not isinstance(key, str) or (grid.get("edges") or {}).get(key) != "door":
        abort(400, "no such door")
    if not g.user.get("is_dm"):
        near = door_cells(key, round(el["x"] / CELL), round(el["y"] / CELL))
        mine = [t for t in store.board_elements.all() if t.get("token") and visible(g.user, t) and owns_token(g.user, t)]
        terrain = Terrain.from_board(store)
        sqrt2 = board_settings(store)["diagonal_sqrt2"]
        if not any(near & terrain.reach((int((t["x"] + t["w"] / 2) // CELL), int((t["y"] + t["h"] / 2) // CELL)),
                                        move_of(token_character(store, t["token"])), sqrt2) for t in mine):
            abort(403, "that door is out of your character's move")
    opened = set(el.get("open_doors") or [])
    if bool(data.get("open", key not in opened)):
        opened.add(key)
    else:
        opened.discard(key)
    el = store.board_elements.update(element_id, {"open_doors": sorted(opened)})
    emit_element(store, el)
    return jsonify(element_out(store, el, bool(g.user.get("is_dm")), g.user["id"]))


@bp.delete("/board/elements/<element_id>")
@dm_required
def remove(element_id: str):
    store = get_store()
    el = store.board_elements.get(element_id)
    if not el:
        abort(404, "no such element")
    store.board_elements.delete(element_id)
    (emit_dm if el.get("hidden") else emit_all)("board:element:deleted", {"id": element_id})
    free_riders(store, element_id)
    return jsonify(ok=True)


@bp.post("/board/strokes")
@login_required
def draw():
    """Body: ``{points: [[x, y], ...], width?, color?}``. Players always draw in their own colour."""
    data = body()
    clean = _points(data.get("points"))
    color = g.user.get("color") or "#ffffff"
    if g.user.get("is_dm") and isinstance(data.get("color"), str) and HEX_COLOR.match(data["color"]):
        color = data["color"]
    width = min(max(_num(data.get("width", 3), "width"), 0.5), 50)
    stroke = get_store().strokes.insert(
        {"user_id": g.user["id"], "color": color, "width": width, "points": clean, "ts": time.time()}
    )
    emit_all("board:stroke", stroke)
    return jsonify(stroke), 201


def _points(pts) -> list[list[float]]:
    if not isinstance(pts, list) or not pts or len(pts) > MAX_STROKE_POINTS:
        abort(400, f"points must be a list of 1-{MAX_STROKE_POINTS} [x, y] pairs")
    clean = []
    for p in pts:
        if not (isinstance(p, (list, tuple)) and len(p) == 2):
            abort(400, "each point must be [x, y]")
        clean.append([round(_num(p[0], "x"), 1), round(_num(p[1], "y"), 1)])
    return clean


@bp.post("/board/strokes/<stroke_id>/pieces")
@login_required
def rub_out(stroke_id: str):
    """The eraser: body ``{pieces: [[[x, y], ...], ...]}``, what's left of the stroke (``[]`` for nothing).

    The stroke is replaced by its pieces, which keep its owner, colour, width and time (so undo order holds).
    """
    store = get_store()
    s = store.strokes.get(stroke_id)
    if not s:
        abort(404, "no such stroke")
    if not g.user.get("is_dm") and s["user_id"] != g.user["id"]:
        abort(403, "you can only erase your own drawings")
    pieces = body().get("pieces")
    if not isinstance(pieces, list) or len(pieces) > 200:
        abort(400, "pieces must be a list of point lists")
    clean = [_points(p) for p in pieces]
    if sum(len(p) for p in clean) > MAX_STROKE_POINTS:
        abort(400, "too many points")
    store.strokes.delete(stroke_id)
    emit_all("board:stroke:deleted", {"id": stroke_id})
    out = []
    for i, pts in enumerate(clean):
        piece = store.strokes.insert({k: s[k] for k in ("user_id", "color", "width")} | {"points": pts, "ts": s.get("ts", 0) + i * 1e-6})
        emit_all("board:stroke", piece)
        out.append(piece)
    return jsonify(out)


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
@login_required
def clear_strokes():
    """``?mine=1`` clears your own drawings (anyone); without it the DM clears everyone's."""
    store = get_store()
    if request.args.get("mine"):
        mine = store.strokes.find(user_id=g.user["id"])
        for s in mine:
            store.strokes.delete(s["id"])
        emit_all("board:strokes:deleted", {"ids": [s["id"] for s in mine]})
        return jsonify(ok=True, deleted=len(mine))
    if not g.user.get("is_dm"):
        abort(403, "only the DM can clear everyone's drawings")
    store.strokes.delete_where(lambda s: True)
    emit_all("board:strokes:cleared", {})
    return jsonify(ok=True)
