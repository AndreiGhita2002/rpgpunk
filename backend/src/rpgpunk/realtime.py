"""Socket.IO push channel.

Clients never mutate state over the socket: all writes go through the REST API, which then
broadcasts what changed. Two client -> server events are relayed to the other clients and never
stored: ``board:preview``, the DM's element geometry (or a player's own token) while dragging
(~20/s; the drop is a normal PATCH), and ``board:ruler``, anyone's ruler (two board-grid cells,
or null once it's put away).

Rooms: ``all`` (everyone), ``dm`` (DM accounts), ``players`` (non-DM), ``user:<id>``.
"""

from __future__ import annotations

import threading
import time

from flask import request
from flask_socketio import SocketIO, join_room

socketio = SocketIO()

# Presence: which socket belongs to which user. A user is online while they have >= 1 socket.
_sids: dict[str, str] = {}
_lock = threading.Lock()


def online_user_ids() -> set[str]:
    with _lock:
        return set(_sids.values())


def _sids_of(user_id: str) -> list[str]:
    with _lock:
        return [sid for sid, uid in _sids.items() if uid == user_id]


def _touch(user_id: str) -> None:
    from . import get_store

    store = get_store()
    if store.users.get(user_id):
        store.users.update(user_id, {"last_seen_at": time.time()})


def _register_handlers() -> None:
    @socketio.on("connect")
    def on_connect(auth=None):
        from . import get_store
        from .auth import user_from_session

        user = user_from_session(get_store())
        if not user:
            return False  # reject
        join_room("all")
        join_room(f"user:{user['id']}")
        join_room("dm" if user.get("is_dm") else "players")
        with _lock:
            was_online = user["id"] in _sids.values()
            _sids[request.sid] = user["id"]
        _touch(user["id"])
        if not was_online:
            emit_all("presence", {"user_id": user["id"], "online": True})

    @socketio.on("disconnect")
    def on_disconnect(*_args):
        with _lock:
            uid = _sids.pop(request.sid, None)
            still_online = uid in _sids.values()
        if uid:
            _touch(uid)
            # a ruler doesn't outlive its socket
            socketio.emit("board:ruler", {"user_id": uid, "a": None, "b": None}, to="all")
            if not still_online:
                from .api.combat import drop_pending

                drop_pending(uid)  # nobody left to confirm their attack
                emit_all("presence", {"user_id": uid, "online": False})

    @socketio.on("board:preview")
    def on_board_preview(data=None):
        from . import get_store

        with _lock:
            uid = _sids.get(request.sid)
        store = get_store()
        user = store.users.get(uid) if uid else None
        if not user or not isinstance(data, dict):
            return
        el = store.board_elements.get(str(data.get("id", "")))
        if not el:
            return
        if not user.get("is_dm"):
            from .api.board import owns_token

            if el.get("hidden") or not owns_token(user, el):
                return
            data = {k: data.get(k) for k in ("x", "y")}
        out = {"id": el["id"]}
        for k in ("x", "y", "w", "h", "rotation"):
            v = data.get(k)
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                out[k] = float(v)
        socketio.emit("board:preview", out, to="dm" if el.get("hidden") else "all", skip_sid=request.sid)


    @socketio.on("board:ruler")
    def on_board_ruler(data=None):
        """``{a: [c, r], b: [c, r]}`` (board-grid cells) while measuring, ``null`` / no cells when done."""
        with _lock:
            uid = _sids.get(request.sid)
        if not uid:
            return
        data = data if isinstance(data, dict) else {}
        a, b = _cell(data.get("a")), _cell(data.get("b"))
        out = {"user_id": uid, "a": a, "b": b} if a and b else {"user_id": uid, "a": None, "b": None}
        socketio.emit("board:ruler", out, to="all", skip_sid=request.sid)


MAX_CELL = 1000  # the board is 8000 px of 32 px cells: 250 a side, with room to spare


def _cell(v) -> list[int] | None:
    if not isinstance(v, (list, tuple)) or len(v) != 2:
        return None
    if not all(isinstance(n, int) and not isinstance(n, bool) and -MAX_CELL <= n <= MAX_CELL for n in v):
        return None
    return [v[0], v[1]]


_register_handlers()


def kick_user(user_id: str) -> None:
    """Disconnect every live socket of a user (their token was reissued or they were deleted)."""
    for sid in _sids_of(user_id):
        try:
            socketio.server.disconnect(sid, namespace="/")
        except Exception:  # already gone
            pass


def emit_all(event: str, data) -> None:
    socketio.emit(event, data, to="all")


def emit_dm(event: str, data) -> None:
    socketio.emit(event, data, to="dm")


def emit_players(event: str, data) -> None:
    socketio.emit(event, data, to="players")


def emit_user(user_id: str, event: str, data) -> None:
    socketio.emit(event, data, to=f"user:{user_id}")
