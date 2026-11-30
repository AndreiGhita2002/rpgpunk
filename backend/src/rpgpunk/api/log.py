"""Game log: chat messages and dice rolls. DM rolls can be hidden from players."""

from __future__ import annotations

import time

from flask import Blueprint, abort, g, jsonify, request

from .. import characters as model
from .. import dice, get_store, rules
from ..auth import login_required
from ..realtime import emit_dm, emit_players
from . import body
from .characters import can_view

bp = Blueprint("log", __name__)

MAX_CHAT = 2000


def redact(msg: dict) -> dict:
    """What players see of a hidden roll."""
    return {
        "id": msg["id"],
        "ts": msg["ts"],
        "type": msg["type"],
        "user_id": msg["user_id"],
        "user_name": msg["user_name"],
        "user_color": msg["user_color"],
        "hidden": True,
        "text": "",
        "roll": None,
    }


def visible_to(user: dict, msg: dict) -> dict:
    if msg.get("hidden") and not user.get("is_dm") and msg["user_id"] != user["id"]:
        return redact(msg)
    return msg


def _post(type_: str, *, text: str = "", roll: dict | None = None, hidden: bool = False) -> dict:
    msg = get_store().log.insert(
        {
            "ts": time.time(),
            "type": type_,
            "user_id": g.user["id"],
            "user_name": g.user.get("name") or "?",
            "user_color": g.user.get("color"),
            "text": text,
            "roll": roll,
            "hidden": hidden,
        }
    )
    emit_dm("log:new", msg)
    emit_players("log:new", redact(msg) if hidden else msg)
    return msg


def _hidden_flag(data: dict) -> bool:
    hidden = bool(data.get("hidden"))
    if hidden and not g.user.get("is_dm"):
        abort(403, "only the DM can roll hidden")
    return hidden


@bp.get("/log")
@login_required
def get_log():
    limit = min(request.args.get("limit", default=200, type=int), 1000)
    before = request.args.get("before", type=float)
    msgs = get_store().log.all()
    if before:
        msgs = [m for m in msgs if m["ts"] < before]
    msgs.sort(key=lambda m: m["ts"])
    return jsonify([visible_to(g.user, m) for m in msgs[-limit:]])


@bp.post("/log/chat")
@login_required
def chat():
    text = str(body().get("text", "")).strip()
    if not text:
        abort(400, "empty message")
    if len(text) > MAX_CHAT:
        abort(400, f"messages are limited to {MAX_CHAT} characters")
    return jsonify(_post("chat", text=text)), 201


@bp.post("/log/roll")
@login_required
def roll():
    """Body: ``{expr: "2d12+1", label?: str, hidden?: bool}``."""
    data = body()
    hidden = _hidden_flag(data)
    try:
        result = dice.roll(data.get("expr", ""))
    except dice.DiceError as e:
        abort(400, str(e))
    result["label"] = str(data.get("label", ""))[:120]
    return jsonify(_post("roll", roll=result, hidden=hidden)), 201


@bp.post("/log/check")
@login_required
def check():
    """Cyberpunk RED check from a sheet: 1d10 + STAT + skill level (+ modifier).

    Body: ``{character_id, skill?: key, multi_skill?: {key, index}, stat?: "REF",
    modifier?: int, hidden?: bool}``. Exactly one of skill / multi_skill / stat.
    """
    data = body()
    hidden = _hidden_flag(data)
    store = get_store()
    c = store.characters.get(data.get("character_id", ""))
    if not c or not can_view(store, g.user, c):
        abort(404, "no such character")
    d = model.derived(c)
    if data.get("skill"):
        key = data["skill"]
        if key not in rules.SKILLS_BY_KEY:
            abort(400, "unknown skill")
        base, label = d["skill_base"][key], rules.SKILLS_BY_KEY[key]["name"]
    elif data.get("multi_skill"):
        ms = data["multi_skill"]
        key, idx = ms.get("key"), ms.get("index", 0)
        bases = d["multi_skill_base"].get(key)
        if bases is None or not isinstance(idx, int) or not 0 <= idx < len(bases):
            abort(400, "unknown multi skill")
        entry = c["multi_skills"][key][idx]
        base = bases[idx]
        label = f"{rules.MULTI_SKILLS_BY_KEY[key]['name']}: {entry.get('name') or '?'}"
    elif data.get("stat"):
        stat = data["stat"]
        if stat not in rules.STATS:
            abort(400, "unknown stat")
        base = d["emp_current"] if stat == "EMP" else model._int(c["stats"].get(stat))
        label = stat
    else:
        abort(400, "give a skill, multi_skill or stat")

    mod = data.get("modifier", 0)
    if isinstance(mod, bool) or not isinstance(mod, int):
        abort(400, "modifier must be an integer")
    if d["is_seriously_wounded"]:
        mod -= 2  # -2 to all actions when Seriously Wounded
    result = dice.skill_check(base + mod, label)
    result["check"].update(
        {"character_id": c["id"], "handle": c.get("handle", ""), "modifier": mod, "seriously_wounded": d["is_seriously_wounded"]}
    )
    result["label"] = f"{c.get('handle') or '?'}: {label}"
    return jsonify(_post("roll", roll=result, hidden=hidden)), 201
