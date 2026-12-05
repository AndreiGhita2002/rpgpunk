from __future__ import annotations

import copy
import re
import threading
import time
from collections import deque

from flask import Blueprint, abort, current_app, g, jsonify, request, session

from .. import characters, get_store
from ..auth import (
    create_user,
    dm_required,
    find_by_token,
    format_token,
    login_required,
    login_session,
    public_user,
    reissue_token,
)
from ..realtime import emit_all, kick_user, online_user_ids
from . import body
from .board import emit_pc_tokens, ensure_pc_token

bp = Blueprint("users", __name__)

HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
MAX_NAME = 40

# Wrong tokens: at most LOGIN_TRIES per LOGIN_WINDOW seconds per IP.
LOGIN_TRIES = 10
LOGIN_WINDOW = 60.0
_login_lock = threading.Lock()


def _login_failures() -> dict[str, deque]:
    return current_app.extensions.setdefault("rpgpunk_login_failures", {})


def _too_many_failures(ip: str) -> bool:
    now = time.monotonic()
    with _login_lock:
        q = _login_failures().setdefault(ip, deque())
        while q and now - q[0] > LOGIN_WINDOW:
            q.popleft()
        return len(q) >= LOGIN_TRIES


def _record_failure(ip: str) -> None:
    with _login_lock:
        _login_failures().setdefault(ip, deque()).append(time.monotonic())


def crew_user(user: dict) -> dict:
    """What the DM sees in the crew dialog. The token itself is never stored, only its last 4."""
    out = public_user(user)
    out.update(
        online=user["id"] in online_user_ids(),
        last_seen_at=user.get("last_seen_at"),
        token_last4=user.get("token_last4"),
        onboarded=bool(user.get("onboarded")),
    )
    return out


def _me(user: dict) -> dict:
    out = public_user(user)
    # The frontend uses this to route: profile setup -> character creation -> main board.
    out["needs_profile"] = not user.get("name")
    # Players stay in character creation until they press "done" (POST /me/finish-character).
    out["needs_character"] = not user.get("is_dm") and (not user.get("character_id") or not user.get("onboarded"))
    return out


def _validate_profile(data: dict) -> dict:
    fields = {}
    if "name" in data:
        name = str(data["name"]).strip()
        if not name or len(name) > MAX_NAME:
            abort(400, f"name must be 1-{MAX_NAME} characters")
        fields["name"] = name
    if "color" in data:
        if not isinstance(data["color"], str) or not HEX_COLOR.match(data["color"]):
            abort(400, "color must be a hex code like #ff00aa")
        fields["color"] = data["color"].lower()
    return fields


@bp.post("/auth/login")
def login():
    ip = request.remote_addr or "?"
    if _too_many_failures(ip):
        abort(429, "too many tries, wait a minute")
    data = body()
    user = find_by_token(get_store(), data.get("token", ""))
    if not user:
        _record_failure(ip)
        abort(401, "unknown or revoked token")
    login_session(user)
    return jsonify(_me(user))


@bp.post("/auth/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@bp.get("/me")
@login_required
def me():
    return jsonify(_me(g.user))


@bp.patch("/me")
@login_required
def update_me():
    fields = _validate_profile(body())
    user = get_store().users.update(g.user["id"], fields)
    emit_all("users:changed", public_user(user))
    return jsonify(_me(user))


@bp.post("/me/finish-character")
@login_required
def finish_character():
    """End of character creation: start at full HP / Humanity / Luck (unless set) and go to the board.

    ``{"skip": true}`` ("skip for now") is allowed with an empty sheet: it gets the player's name
    as its handle so it isn't an anonymous draft, and stays editable later.
    """
    store = get_store()
    c = store.characters.get(g.user.get("character_id") or "")
    if not c:
        abort(400, "create a character first")
    before = copy.deepcopy(c)
    if not c.get("handle"):
        if not body().get("skip"):
            abort(400, "give your character a handle first")
        c["handle"] = g.user.get("name") or "unnamed"
    characters.initialise_derived_fields(c)
    changes = characters.diff_changes(before, c)
    from .characters import _record_edit, _save_and_broadcast, publish_character

    if changes:
        applied = characters.apply_changes(before, changes)
        _record_edit(store, before, applied)
        _save_and_broadcast(store, before)
    publish_character(store, before)
    user = store.users.update(g.user["id"], {"onboarded": True})
    ensure_pc_token(store, user)
    return jsonify(_me(user))


@bp.get("/users")
@login_required
def list_users():
    online = online_user_ids()
    if g.user.get("is_dm"):
        return jsonify([crew_user(u) for u in get_store().users.all()])
    return jsonify([{**public_user(u), "online": u["id"] in online} for u in get_store().users.all()])


# ----------------------------------------------------------------------------- DM admin


@bp.post("/users")
@dm_required
def add_user():
    data = body()
    fields = _validate_profile({k: v for k, v in data.items() if k in ("name", "color")})
    user, token = create_user(get_store(), is_dm=bool(data.get("is_dm")), **fields)
    emit_all("users:changed", public_user(user))
    # The plain token is only ever returned here and from /reissue.
    return jsonify(user=crew_user(user), token=format_token(token)), 201


def assign_character(store, user_id: str, cid: str | None) -> dict:
    """Make ``cid`` the player's character (None: take it away). Returns the updated user.

    A sheet handed over by the DM counts as finished: the player skips character creation. A sheet
    is one player's character at a time, so whoever had it loses it (and goes back to character
    creation; their token stays and shows whatever they make next).
    """
    c = store.characters.get(cid) if cid is not None else None
    if cid is not None and not c:
        abort(400, "no such character")
    if c and c.get("draft") and c.get("owner_id") != user_id:
        abort(409, "that character is still being created")
    # no sheet: back to character creation (it makes them a fresh draft)
    fields: dict = {"character_id": cid, "onboarded": False}
    if cid:
        from .characters import summary

        c = store.characters.update(cid, {"owner_id": user_id, "kind": "pc"})
        emit_all("character:updated", {"id": cid, "summary": summary(c)})  # owner colour on the chips
        fields["onboarded"] = True
    previous = [u for u in store.users.find(character_id=cid) if u["id"] != user_id] if cid else []
    for prev in previous:
        store.users.update(prev["id"], {"character_id": None, "onboarded": False})
    user = store.users.update(user_id, fields)
    for prev in previous:
        emit_all("users:changed", {"id": prev["id"]})
        emit_pc_tokens(store, prev["id"])
    emit_all("users:changed", public_user(user))
    if cid:
        ensure_pc_token(store, user)
    emit_pc_tokens(store, user_id)  # the token shows the new sheet's handle / portrait
    return user


@bp.patch("/users/<user_id>")
@dm_required
def edit_user(user_id: str):
    store = get_store()
    if not store.users.get(user_id):
        abort(404, "no such user")
    data = body()
    fields = _validate_profile(data)
    if "is_dm" in data:
        if user_id == g.user["id"] and not data["is_dm"]:
            abort(400, "you can't remove your own DM rights")
        fields["is_dm"] = bool(data["is_dm"])
    if "character_id" in data:
        assign_character(store, user_id, data["character_id"])
    user = store.users.update(user_id, fields) if fields else store.users.get(user_id)
    emit_all("users:changed", public_user(user))
    return jsonify(public_user(user))


@bp.post("/users/<user_id>/reissue")
@dm_required
def reissue(user_id: str):
    store = get_store()
    token = reissue_token(store, user_id)
    if not token:
        abort(404, "no such user")
    kick_user(user_id)  # their open tabs drop to the login screen
    emit_all("users:changed", public_user(store.users.get(user_id)))
    return jsonify(token=format_token(token))


@bp.delete("/users/<user_id>")
@dm_required
def delete_user(user_id: str):
    if user_id == g.user["id"]:
        abort(400, "you can't delete yourself")
    store = get_store()
    if not store.users.delete(user_id):
        abort(404, "no such user")
    # Their character stays (the DM can reassign or delete it) but loses its owner.
    for c in store.characters.find(owner_id=user_id):
        store.characters.update(c["id"], {"owner_id": None})
    # their map tokens go with them
    for el in store.board_elements.find(lambda e: (e.get("token") or {}).get("user_id") == user_id):
        store.board_elements.delete(el["id"])
        emit_all("board:element:deleted", {"id": el["id"]})
    kick_user(user_id)
    emit_all("users:deleted", {"id": user_id})
    return jsonify(ok=True)
