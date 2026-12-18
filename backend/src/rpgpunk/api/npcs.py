"""NPCs and NPC templates (rules and the book's stat blocks in ``npcs.py``).

  GET    /api/npcs                     NPC sheets you may use, with derived values: the DM every one, a
                                       player those they own (hirelings); retired ones too (``npc.active``)
  POST   /api/npcs                     DM. ``{template_id?, handle?}``: a new NPC from a template (or blank)
  PATCH  /api/npcs/<id>/owner          DM. ``{owner_id: user id | null}``: who else may use and edit it
  GET    /api/npc-templates            DM. The NPC Box: the book's templates and the ones the DM saved
  POST   /api/npc-templates            DM. ``{character_id, name?}``: save an NPC's stat block as a template
  PATCH  /api/npc-templates/<id>       DM. ``{name}``: rename a saved template
  DELETE /api/npc-templates/<id>       DM. Delete a saved template (NPCs made from it stay)

Everything else about an NPC (HP, armour, stats, skills, ``npc.*``) is a normal sheet edit
(``PATCH /api/characters/<id>``), which its owner may make too.
"""

from __future__ import annotations

import re

from flask import Blueprint, abort, g, jsonify

from .. import get_store, npcs
from ..auth import dm_required, login_required
from ..realtime import emit_all, emit_dm
from . import body
from .characters import _out, create_character, summary

bp = Blueprint("npcs", __name__)

USAGE_ID = "npc_book_usage"  # settings doc: when each book template was last used
MAX_NAME = 60
MAX_TEMPLATES = 500


def _usage(store) -> dict:
    return (store.settings.get(USAGE_ID) or {}).get("usage", {})


def _touch(store, template_id: str) -> None:
    """Remember that a template was just used (the NPC Box sorts by it)."""
    now = npcs.now()
    if template_id.startswith(npcs.BOOK_PREFIX):
        usage = _usage(store)
        u = usage.get(template_id) or {}
        usage[template_id] = {"last_used": now, "uses": int(u.get("uses", 0)) + 1}
        if store.settings.get(USAGE_ID):
            store.settings.update(USAGE_ID, {"usage": usage})
        else:
            store.settings.insert({"id": USAGE_ID, "usage": usage})
    else:
        t = store.npc_templates.get(template_id)
        if t:
            store.npc_templates.update(template_id, {"last_used": now, "uses": int(t.get("uses", 0)) + 1})


def _template(store, template_id: str) -> dict | None:
    if template_id.startswith(npcs.BOOK_PREFIX):
        return npcs.book_template(template_id)
    return store.npc_templates.get(template_id)


def _unique_handle(store, name: str) -> str:
    """"Boosterganger", then "Boosterganger 2", "Boosterganger 3"... among the NPCs."""
    taken = {c.get("handle") for c in store.characters.find(kind="npc")}
    if name not in taken:
        return name
    base = re.sub(r"\s+\d+$", "", name)
    n = 2
    while f"{base} {n}" in taken:
        n += 1
    return f"{base} {n}"


def _name(raw, fallback: str) -> str:
    name = str(raw or "").strip()[:MAX_NAME]
    return name or fallback


def _summaries(store) -> list[dict]:
    usage = _usage(store)
    out = [npcs.template_summary(t, usage.get(t["id"])) for t in npcs.all_book()]
    out += [npcs.template_summary(t) for t in sorted(store.npc_templates.all(), key=lambda t: t.get("created_at", 0))]
    return out


@bp.get("/npcs")
@login_required
def list_npcs():
    store = get_store()
    is_dm = bool(g.user.get("is_dm"))
    mine = [c for c in store.characters.find(kind="npc") if is_dm or c.get("owner_id") == g.user["id"]]
    return jsonify([_out(c) for c in mine])


@bp.post("/npcs")
@dm_required
def new_npc():
    store = get_store()
    data = body()
    template_id = data.get("template_id")
    if template_id:
        t = _template(store, str(template_id))
        if not t:
            abort(404, "no such NPC template")
        handle = _unique_handle(store, _name(data.get("handle"), t["name"]))
        sheet = npcs.sheet_from_template(t["sheet"], handle=handle, template_id=t["id"])
        _touch(store, t["id"])
        emit_dm("npc-templates:changed", {})
    else:
        sheet = npcs.sheet_from_template({}, handle=_unique_handle(store, _name(data.get("handle"), "New NPC")),
                                         template_id=None)
    c = create_character(store, kind="npc", owner_id=None, created_by=g.user["id"], sheet=sheet)
    return jsonify(_out(c)), 201


@bp.patch("/npcs/<character_id>/owner")
@dm_required
def set_owner(character_id: str):
    store = get_store()
    c = store.characters.get(character_id)
    if not c or c.get("kind") != "npc":
        abort(404, "no such NPC")
    owner_id = body().get("owner_id")
    if owner_id is not None:
        u = store.users.get(str(owner_id))
        if not u or u.get("is_dm"):
            abort(400, "owner_id must be a player (or null)")
        owner_id = u["id"]
    c = store.characters.update(character_id, {"owner_id": owner_id})
    # the old and new owner's lists both change: everyone reloads theirs
    emit_all("character:created", summary(c))
    from .board import emit_character_tokens

    emit_character_tokens(store, c)  # its owner now sees its health bar
    return jsonify(_out(c))


@bp.get("/npc-templates")
@dm_required
def list_templates():
    return jsonify({"threats": [{"key": k, "name": npcs.THREAT_NAMES[k]} for k in npcs.THREATS],
                    "templates": _summaries(get_store())})


@bp.post("/npc-templates")
@dm_required
def save_template():
    store = get_store()
    data = body()
    c = store.characters.get(str(data.get("character_id") or ""))
    if not c or c.get("kind") != "npc":
        abort(404, "no such NPC")
    if len(store.npc_templates.all()) >= MAX_TEMPLATES:
        abort(400, f"at most {MAX_TEMPLATES} saved templates")
    sheet = npcs.template_from_sheet(c)
    name = _name(data.get("name"), sheet["npc"]["type"] or c.get("handle") or "NPC")
    t = store.npc_templates.insert({"name": name, "source": "dm", "sheet": sheet, "created_at": npcs.now(),
                                    "created_by": g.user["id"], "last_used": None, "uses": 0})
    emit_dm("npc-templates:changed", {})
    return jsonify(npcs.template_summary(t)), 201


@bp.patch("/npc-templates/<template_id>")
@dm_required
def rename_template(template_id: str):
    store = get_store()
    if not store.npc_templates.get(template_id):
        abort(404, "no such saved template")
    name = _name(body().get("name"), "")
    if not name:
        abort(400, "name it something")
    t = store.npc_templates.update(template_id, {"name": name})
    emit_dm("npc-templates:changed", {})
    return jsonify(npcs.template_summary(t))


@bp.delete("/npc-templates/<template_id>")
@dm_required
def delete_template(template_id: str):
    store = get_store()
    if not store.npc_templates.delete(template_id):
        abort(404, "no such saved template")
    emit_dm("npc-templates:changed", {})
    return jsonify(ok=True)
