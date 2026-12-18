from __future__ import annotations

import time

from flask import Blueprint, abort, g, jsonify, request

from .. import characters as model
from .. import get_store
from ..auth import login_required
from ..json_import import JsonImportError, changes_from_json
from ..pdf_import import PdfImportError, import_pdf
from ..realtime import emit_all, emit_dm, emit_user
from . import body

bp = Blueprint("characters", __name__)

MAX_CHANGES_PER_EDIT = 2000


def _on_board(store, character: dict) -> bool:
    rid = character.get("resource_id")
    return bool(rid) and any(not e.get("hidden") for e in store.board_elements.find(resource_id=rid))


def can_view(store, user: dict, character: dict) -> bool:
    return user.get("is_dm") or character.get("owner_id") == user["id"] or _on_board(store, character)


def is_draft(c: dict) -> bool:
    """A player's character still in creation: private to its owner until they press "done"."""
    return bool(c.get("draft"))


def listed_for(user: dict, c: dict) -> bool:
    """The DM sees every sheet, drafts included; players see others' only once they're done."""
    return bool(user.get("is_dm")) or not is_draft(c) or c.get("owner_id") == user["id"]


def can_edit(user: dict, character: dict) -> bool:
    """The DM, or whoever owns it: a player's character, or an NPC the DM gave them (a hireling)."""
    return bool(user.get("is_dm")) or (bool(character.get("owner_id")) and character.get("owner_id") == user["id"])


def _load(character_id: str, *, edit: bool = False) -> dict:
    store = get_store()
    c = store.characters.get(character_id)
    if not c:
        abort(404, "no such character")
    if not can_view(store, g.user, c):
        abort(403, "not your character")
    if edit and not can_edit(g.user, c):
        abort(403, "you can't edit this character")
    return c


def summary(c: dict) -> dict:
    npc = c.get("npc") if c.get("kind") == "npc" else None
    return {
        "npc": {k: npc.get(k) for k in ("type", "threat", "active", "initiative")} if isinstance(npc, dict) else None,
        "id": c["id"],
        "handle": c.get("handle", ""),
        "role": c.get("role", ""),
        "kind": c.get("kind"),
        "owner_id": c.get("owner_id"),
        "resource_id": c.get("resource_id"),
        "image": c.get("image"),
        "draft": is_draft(c),
    }


def _out(c: dict) -> dict:
    """A sheet as sent to the current user: derived values, can_edit, no DM notes for players."""
    out = model.for_viewer(model.with_derived(c), bool(g.user.get("is_dm")))
    out["can_edit"] = can_edit(g.user, c)
    return out


def _touches_dm_notes(changes: list[dict]) -> bool:
    return any(str(ch.get("path", "")).split(".")[0] == "dm_notes" for ch in changes if isinstance(ch, dict))


def _sync_resource_name(store, c: dict) -> None:
    if c.get("resource_id"):
        store.resources.update(c["resource_id"], {"name": c.get("handle") or "(unnamed)"})


def create_character(store, *, kind: str, owner_id: str | None, created_by: str, draft: bool = False,
                     sheet: dict | None = None) -> dict:
    """A new character (``sheet``: a ready document, e.g. an NPC from a template) and its tray resource."""
    sheet = sheet or model.blank_sheet(kind=kind, owner_id=owner_id)
    sheet["draft"] = draft
    c = store.characters.insert(sheet)
    # Every sheet is also a game resource so the DM can drag it onto the board.
    res = store.resources.insert(
        {
            "type": "sheet",
            "name": c.get("handle") or "(unnamed)",
            "character_id": c["id"],
            "created_by": created_by,
            "created_at": time.time(),
            "tray": True,  # every sheet is listed for the DM (drafts marked, not placeable)
        }
    )
    c = store.characters.update(c["id"], {"resource_id": res["id"]})
    emit_dm("resources:changed", {})
    if draft:
        emit_dm("character:created", summary(c))
    else:
        emit_all("character:created", summary(c))
    return c


def publish_character(store, c: dict) -> dict:
    """End a draft: the sheet becomes visible to the DM (list + resource tray)."""
    c = store.characters.update(c["id"], {"draft": False})
    if c.get("resource_id"):
        store.resources.update(c["resource_id"], {"tray": True})
    emit_dm("resources:changed", {})
    emit_all("character:created", summary(c))
    return c


def _record_edit(store, c: dict, applied: list[dict], *, source: str = "edit", undo_of: str | None = None) -> dict:
    edit = store.sheet_edits.insert(
        {
            "character_id": c["id"],
            "user_id": g.user["id"],
            "user_name": g.user.get("name"),
            "ts": time.time(),
            "source": source,
            "changes": applied,
            "undone": False,
            "undo_of": undo_of,
        }
    )
    return edit


def _save_and_broadcast(store, c: dict) -> dict:
    c["updated_at"] = time.time()
    store.characters.replace(c)
    _sync_resource_name(store, c)
    event = {"id": c["id"], "summary": summary(c)}
    if is_draft(c):
        emit_user(c["owner_id"], "character:updated", event)
        emit_dm("character:updated", event)
    else:
        emit_all("character:updated", event)
        from .board import emit_character_tokens

        emit_character_tokens(store, c)
    return _out(c)


@bp.get("/rules")
def get_rules():
    from .. import rules

    return jsonify(rules.as_public_dict())


@bp.get("/characters")
@login_required
def list_characters():
    store = get_store()
    chars = [c for c in store.characters.all() if listed_for(g.user, c)]
    if not g.user.get("is_dm"):
        chars = [c for c in chars if can_view(store, g.user, c)]
    return jsonify([summary(c) for c in chars])


@bp.post("/characters")
@login_required
def new_character():
    """Players: create their own PC (once). DM: create an NPC, or a PC for ``owner_id``."""
    store = get_store()
    data = request.get_json(silent=True) or {}
    if g.user.get("is_dm"):
        owner_id = data.get("owner_id")
        kind = "pc" if owner_id else data.get("kind", "npc")
        if kind not in ("pc", "npc"):
            abort(400, "kind must be pc or npc")
        if owner_id and not store.users.get(owner_id):
            abort(400, "no such user")
    else:
        if g.user.get("character_id") and store.characters.get(g.user["character_id"]):
            abort(409, "you already have a character")
        owner_id, kind = g.user["id"], "pc"

    c = create_character(
        store, kind=kind, owner_id=owner_id, created_by=g.user["id"], draft=not g.user.get("is_dm")
    )
    if owner_id:
        store.users.update(owner_id, {"character_id": c["id"]})
        emit_all("users:changed", {"id": owner_id})
    if data.get("handle"):
        model.set_path(c, "handle", str(data["handle"]))
        store.characters.replace(c)
        _sync_resource_name(store, c)
        if not is_draft(c):
            emit_all("character:updated", {"id": c["id"], "summary": summary(c)})
    if owner_id and not is_draft(c):
        from .board import emit_pc_tokens

        emit_pc_tokens(store, owner_id)  # their token now shows the new sheet
    return jsonify(_out(c)), 201


@bp.get("/characters/<character_id>")
@login_required
def get_character(character_id: str):
    return jsonify(_out(_load(character_id)))


@bp.patch("/characters/<character_id>")
@login_required
def edit_character(character_id: str):
    """Body: ``{"changes": [{"path": "stats.REF", "value": 7}, ...]}`` (or a single change)."""
    store = get_store()
    c = _load(character_id, edit=True)
    data = body()
    changes = data.get("changes")
    if changes is None and "path" in data:
        changes = [data]
    if not isinstance(changes, list) or not changes:
        abort(400, "expected {changes: [{path, value}]}")
    if len(changes) > MAX_CHANGES_PER_EDIT:
        abort(400, "too many changes")
    if not g.user.get("is_dm") and _touches_dm_notes(changes):
        abort(403, "DM notes are for the DM")
    try:
        applied = model.apply_changes(c, changes)
    except model.PathError as e:
        abort(400, str(e))
    if not any(a["old"] != a["new"] or a.get("old_missing") for a in applied):
        return jsonify(_out(c))
    _record_edit(store, c, applied)
    _clear_review(c, [a["path"] for a in applied])
    return jsonify(_save_and_broadcast(store, c))


def _clear_review(c: dict, paths: list[str]) -> None:
    """Editing a value the import flagged (or a row containing it) counts as checking it."""
    review = c.get("review")
    if not review:
        return

    def touched(r: str) -> bool:
        return any(r == p or r.startswith(p + ".") or p.startswith(r + ".") for p in paths)

    c["review"] = [r for r in review if not touched(r)]


@bp.delete("/characters/<character_id>/review")
@login_required
def clear_review(character_id: str):
    """"Looks right": drop every outstanding import flag."""
    store = get_store()
    c = _load(character_id, edit=True)
    c["review"] = []
    return jsonify(_save_and_broadcast(store, c))


@bp.post("/characters/<character_id>/import-pdf")
@login_required
def import_character_pdf(character_id: str):
    """Multipart upload ``file``: a filled RTG character sheet, fillable or flattened.

    Recorded as one (undoable) edit. Returns ``{sheet, uncertain, flat, values_read}``; the
    uncertain paths are also kept on the sheet as ``review`` until edited or cleared.
    """
    store = get_store()
    c = _load(character_id, edit=True)
    f = request.files.get("file")
    if not f:
        abort(400, "upload the PDF as form field 'file'")
    try:
        result = import_pdf(f.read())
    except PdfImportError as e:
        abort(400, str(e))
    imported = result.sheet
    # Keep anything the PDF can't carry (portrait, DM extras, notes kept only here).
    for key in ("image", "extra", "dm_notes", "backstory", "leads", "deck"):
        if key in c:
            imported[key] = c[key]
    # Replace list sections wholesale so row counts match the PDF.
    changes = []
    for key, val in imported.items():
        if key in model.PROTECTED_KEYS:
            continue
        if c.get(key) != val:
            changes.append({"path": key, "value": val})
    applied = model.apply_changes(c, changes) if changes else []
    if applied:
        _record_edit(store, c, applied, source="pdf")
    c["review"] = result.uncertain
    return jsonify(
        sheet=_save_and_broadcast(store, c),
        uncertain=result.uncertain,
        flat=result.flat,
        values_read=result.values_read,
    )


@bp.post("/characters/import-json")
@login_required
def import_new_character_json():
    """DM only. Body ``{"sheet": {...}, "user_id": optional}``: a new PC from sheet JSON.

    For preloading the players' characters before a session: with ``user_id`` the sheet becomes
    that player's character and they skip character creation. Nothing is created if the JSON or
    the player is wrong.
    """
    if not g.user.get("is_dm"):
        abort(403, "DM only")
    store = get_store()
    data = body()
    if not isinstance(data.get("sheet"), dict):
        abort(400, "expected {sheet: {...}, user_id?}")
    user_id = data.get("user_id") or None
    if user_id:
        user = store.users.get(user_id)
        if not user:
            abort(400, "no such user")
        if user.get("is_dm"):
            abort(400, "that's a DM account")
    try:
        changes_from_json(model.blank_sheet(), data["sheet"])  # check before creating anything
    except JsonImportError as e:
        abort(400, str(e))
    c = create_character(store, kind="pc", owner_id=None, created_by=g.user["id"])
    applied = model.apply_changes(c, changes_from_json(c, data["sheet"]))
    if applied:
        _record_edit(store, c, applied, source="json")
    _save_and_broadcast(store, c)
    if user_id:
        from .users import assign_character

        assign_character(store, user_id, c["id"])
        c = store.characters.get(c["id"])
    return jsonify(_out(c)), 201


@bp.post("/characters/<character_id>/import-json")
@login_required
def import_character_json(character_id: str):
    """Body: a sheet document (or ``{"sheet": {...}}``), e.g. pasted into the import dialog.

    Replaces only the top-level keys given (see ``json_import``); one undoable edit. Clears the
    review flags of the replaced sections.
    """
    store = get_store()
    c = _load(character_id, edit=True)
    try:
        changes = changes_from_json(c, body())
    except JsonImportError as e:
        abort(400, str(e))
    if not g.user.get("is_dm") and _touches_dm_notes(changes):
        abort(403, "DM notes are for the DM")
    if not changes:
        return jsonify(_out(c))
    applied = model.apply_changes(c, changes)
    _record_edit(store, c, applied, source="json")
    _clear_review(c, [a["path"] for a in applied])
    return jsonify(_save_and_broadcast(store, c))


@bp.get("/characters/<character_id>/history")
@login_required
def history(character_id: str):
    c = _load(character_id)
    if not can_edit(g.user, c):
        abort(403, "you can't see this history")
    edits = get_store().sheet_edits.find(character_id=character_id)
    if not g.user.get("is_dm"):
        # hide the DM's notes from the player's view of the log
        edits = [
            {**e, "changes": [ch for ch in e["changes"] if not _touches_dm_notes([ch])]}
            for e in edits
        ]
        edits = [e for e in edits if e["changes"]]
    edits.sort(key=lambda e: e["ts"], reverse=True)
    limit = request.args.get("limit", default=100, type=int)
    return jsonify(edits[:limit])


@bp.post("/characters/<character_id>/undo")
@login_required
def undo(character_id: str):
    """Undo ``edit_id`` if given, otherwise the most recent edit that hasn't been undone.

    Undoing creates a new edit (``undo_of``) so it is itself undoable (= redo).
    """
    store = get_store()
    c = _load(character_id, edit=True)
    data = request.get_json(silent=True) or {}
    if data.get("edit_id"):
        target = store.sheet_edits.get(data["edit_id"])
        if not target or target["character_id"] != character_id:
            abort(404, "no such edit")
        if target["undone"]:
            abort(409, "already undone")
    else:
        is_dm = bool(g.user.get("is_dm"))
        candidates = store.sheet_edits.find(
            lambda e: not e["undone"] and not e.get("undo_of") and (is_dm or not _touches_dm_notes(e["changes"])),
            character_id=character_id,
        )
        if not candidates:
            abort(409, "nothing to undo")
        target = max(candidates, key=lambda e: e["ts"])
    if not g.user.get("is_dm") and _touches_dm_notes(target["changes"]):
        abort(403, "DM notes are for the DM")
    try:
        applied = model.apply_changes(c, model.inverse_changes(target["changes"]))
    except model.PathError as e:
        abort(409, f"can't undo: {e}")
    store.sheet_edits.update(target["id"], {"undone": True})
    _record_edit(store, c, applied, source="undo", undo_of=target["id"])
    if target.get("source") == "pdf":
        c["review"] = []  # the import's doubts went with it
    else:
        _clear_review(c, [a["path"] for a in applied])
    return jsonify(_save_and_broadcast(store, c))


@bp.delete("/characters/<character_id>")
@login_required
def delete_character(character_id: str):
    if not g.user.get("is_dm"):
        abort(403, "DM only")
    store = get_store()
    c = store.characters.get(character_id)
    if not c:
        abort(404, "no such character")
    store.characters.delete(character_id)
    store.sheet_edits.delete_where(lambda e: e["character_id"] == character_id)
    if c.get("resource_id"):
        store.resources.delete(c["resource_id"])
        for el in store.board_elements.find(resource_id=c["resource_id"]):
            store.board_elements.delete(el["id"])
            emit_all("board:element:deleted", {"id": el["id"]})
    from .board import sheet_tokens_of

    for el in sheet_tokens_of(store, character_id):
        store.board_elements.delete(el["id"])
        (emit_dm if el.get("hidden") else emit_all)("board:element:deleted", {"id": el["id"]})
    for u in store.users.find(character_id=character_id):
        store.users.update(u["id"], {"character_id": None})
        emit_all("users:changed", {"id": u["id"]})
    emit_all("character:deleted", {"id": character_id})
    emit_dm("resources:changed", {})
    return jsonify(ok=True)
