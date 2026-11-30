"""Access-token auth.

Users log in with a 16-character access token. Tokens are stored hashed and are *not* user
ids, so the DM can reissue one (which also kicks out sessions created with the old token via
``token_version``).
"""

from __future__ import annotations

import functools
import hashlib
import secrets
import time

from flask import abort, g, session

from .store import Store

TOKEN_LENGTH = 16
# No 0/O/1/l/I so tokens can be read out loud / copied off a phone.
_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"

DEFAULT_COLOR = "#00ff9f"


def generate_token() -> str:
    return "".join(secrets.choice(_ALPHABET) for _ in range(TOKEN_LENGTH))


def hash_token(token: str) -> str:
    return hashlib.sha256(token.strip().encode()).hexdigest()


def create_user(store: Store, *, name: str = "", is_dm: bool = False, color: str = DEFAULT_COLOR) -> tuple[dict, str]:
    token = generate_token()
    user = store.users.insert(
        {
            "token_hash": hash_token(token),
            "token_version": 1,
            "name": name,
            "color": color,
            "is_dm": is_dm,
            "character_id": None,
            "created_at": time.time(),
        }
    )
    return user, token


def reissue_token(store: Store, user_id: str) -> str | None:
    user = store.users.get(user_id)
    if not user:
        return None
    token = generate_token()
    store.users.update(user_id, {"token_hash": hash_token(token), "token_version": user.get("token_version", 1) + 1})
    return token


def find_by_token(store: Store, token: str) -> dict | None:
    if not isinstance(token, str) or not token.strip():
        return None
    return store.users.find_one(token_hash=hash_token(token))


def public_user(user: dict) -> dict:
    return {k: user.get(k) for k in ("id", "name", "color", "is_dm", "character_id")}


def login_session(user: dict) -> None:
    session.clear()
    session["uid"] = user["id"]
    session["tv"] = user.get("token_version", 1)
    session.permanent = True


def user_from_session(store: Store) -> dict | None:
    uid = session.get("uid")
    if not uid:
        return None
    user = store.users.get(uid)
    if not user or user.get("token_version", 1) != session.get("tv"):
        return None
    return user


def login_required(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        from . import get_store

        user = user_from_session(get_store())
        if not user:
            abort(401, "not logged in")
        g.user = user
        return fn(*args, **kwargs)

    return wrapper


def dm_required(fn):
    @functools.wraps(fn)
    @login_required
    def wrapper(*args, **kwargs):
        if not g.user.get("is_dm"):
            abort(403, "DM only")
        return fn(*args, **kwargs)

    return wrapper
