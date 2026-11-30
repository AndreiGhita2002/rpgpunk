"""Socket.IO push channel.

Clients never mutate state over the socket: all writes go through the REST API, which then
broadcasts what changed. The socket is only used server -> client.

Rooms: ``all`` (everyone), ``dm`` (DM accounts), ``players`` (non-DM), ``user:<id>``.
"""

from __future__ import annotations

from flask_socketio import SocketIO, join_room

socketio = SocketIO()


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


_register_handlers()


def emit_all(event: str, data) -> None:
    socketio.emit(event, data, to="all")


def emit_dm(event: str, data) -> None:
    socketio.emit(event, data, to="dm")


def emit_players(event: str, data) -> None:
    socketio.emit(event, data, to="players")


def emit_user(user_id: str, event: str, data) -> None:
    socketio.emit(event, data, to=f"user:{user_id}")
