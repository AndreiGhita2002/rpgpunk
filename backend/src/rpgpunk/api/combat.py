"""Attacks from the board: SHOOT / STRIKE / THROW on a sheet's weapon, then a target on the board.

  POST   /api/combat/aim       ``{character_id, weapon, from_element, target: {element_id} | {cell: [c, r]},
                                 aimed?, autofire?, modifier?}`` -> the preview (chance to hit, damage range),
                                 shown to everyone as a popup until confirmed or cancelled
  DELETE /api/combat/aim       cancel your own
  POST   /api/combat/confirm   roll it: hit or miss, damage onto the target's sheet, ammo, and the log
  GET    /api/combat/pending   every open popup (after a reconnect)
  POST   /api/combat/<log_id>/undo   DM: cancel an attack (HP, armour and ammo go back)

Rules in ``combat.py``. One open attack per user; it lives in memory (a restart drops it).
"""

from __future__ import annotations

import copy
import threading
import time

from flask import Blueprint, abort, current_app, g, jsonify

from .. import characters as model
from .. import combat, dice, get_store
from ..terrain import BLOCKED, COVER, Terrain, distance
from ..auth import dm_required, login_required
from ..realtime import emit_all, emit_dm
from ..store import new_id
from . import body
from .board import CELL, board_settings, token_character
from .characters import _record_edit, _save_and_broadcast, can_edit

bp = Blueprint("combat", __name__)

_lock = threading.Lock()


def _pending() -> dict[str, dict]:
    return current_app.extensions.setdefault("rpgpunk_attacks", {})


def _emit(event: str, data: dict, dm_only: bool) -> None:
    (emit_dm if dm_only else emit_all)(event, data)


def drop_pending(user_id: str) -> None:
    """Close a user's open attack (they cancelled, confirmed or went offline)."""
    with _lock:
        p = _pending().pop(user_id, None)
    if p:
        _emit("combat:cleared", {"user_id": user_id}, p["preview"]["dm_only"])


def _cell_of(el: dict) -> tuple[int, int]:
    return int((el["x"] + el["w"] / 2) // CELL), int((el["y"] + el["h"] / 2) // CELL)


def _cell_name(c: int, r: int) -> str:
    return f"square {c},{r}"


def _token_name(store, el: dict) -> str:
    t = el.get("token") or {}
    ch = token_character(store, t)
    if ch:
        return ch.get("handle") or "?"
    return t.get("label") or ("enemy" if t.get("kind") == "enemy" else "token")


def _int_arg(v, lo: int, hi: int, name: str) -> int:
    if v is None:
        return 0
    if isinstance(v, bool) or not isinstance(v, int):
        abort(400, f"{name} must be an integer")
    return max(lo, min(hi, v))


def _plan(store, user: dict, data: dict) -> dict:
    """Everything about an attack before the dice: who, what, where, the odds. Aborts on bad input."""
    c = store.characters.get(str(data.get("character_id") or ""))
    if not c or c.get("draft"):
        abort(404, "no such character")
    if not can_edit(user, c):
        abort(403, "not your character")
    weapons = c.get("weapons") or []
    idx = data.get("weapon")
    if isinstance(idx, bool) or not isinstance(idx, int) or not 0 <= idx < len(weapons) or not (weapons[idx] or {}).get("name"):
        abort(400, "no such weapon")
    w = weapons[idx]
    tkey = combat.weapon_type(w)
    if not tkey:
        abort(400, f"don't know what kind of weapon {w.get('name')!r} is")
    t = combat.WEAPON_TYPES[tkey]
    is_dm = bool(user.get("is_dm"))

    shooter = store.board_elements.get(str(data.get("from_element") or ""))
    if not shooter or (shooter.get("hidden") and not is_dm):
        abort(400, "put this character's token on the board first")
    sc = token_character(store, shooter.get("token") or {})
    if not sc or sc["id"] != c["id"]:
        abort(400, "that token isn't this character")
    from_cell = _cell_of(shooter)

    target = data.get("target") if isinstance(data.get("target"), dict) else {}
    target_el = None
    if target.get("element_id"):
        target_el = store.board_elements.get(str(target["element_id"]))
        if not target_el or not target_el.get("token") or (target_el.get("hidden") and not is_dm):
            abort(400, "no such target")
        if target_el["id"] == shooter["id"]:
            abort(400, "pick someone else")
        cell = _cell_of(target_el)
    else:
        raw = target.get("cell")
        if not (isinstance(raw, list) and len(raw) == 2 and all(isinstance(n, int) and not isinstance(n, bool) for n in raw)):
            abort(400, "pick a target")
        cell = (raw[0], raw[1])
    target_char = token_character(store, target_el["token"]) if target_el else None

    rules = board_settings(store)
    terrain = Terrain.from_board(store)
    squares = distance(from_cell, cell, rules["diagonal_sqrt2"])
    metres = round(squares * 2, 1)
    explosive, kind = t["explosive"], t["kind"]
    # walls and closed doors stop everything; cover (low walls, crates, cars...) is a penalty on direct shots
    sight = terrain.line_of_fire(from_cell, cell)
    cover = sight == COVER and kind == "ranged" and not explosive
    allowed = {
        "aimed": kind == "ranged" and not explosive and bool(t["dmg"]) and not (t["effect"] or {}).get("no_aim"),
        "autofire": kind == "ranged" and t["autofire"] > 0,
    }
    aimed = bool(data.get("aimed")) and allowed["aimed"]
    autofire = bool(data.get("autofire")) and allowed["autofire"] and not aimed

    d = model.derived(c)
    skill = "autofire" if autofire else t["skill"]
    modifier = _int_arg(data.get("modifier"), -20, 20, "modifier")
    cover_penalty = rules["cover_penalty"] if cover else 0
    mods = modifier - (combat.AIMED_PENALTY if aimed else 0) - (2 if d["is_seriously_wounded"] else 0) - cover_penalty
    base = d["skill_base"].get(skill, 0) + mods

    reason = ""
    dv: int | None = None
    defend_base: int | None = None
    if kind == "melee":
        if combat.squares_between(from_cell, cell) > combat.MELEE_REACH:
            reason = "out of reach: melee needs the next square"
        if target_char:
            defend_base = combat.evasion_base(target_char)
            defence = "their DEX + Evasion + 1d10"
        else:
            dv = combat.NO_SHEET_MELEE_DV
            defence = f"DV {dv} (no sheet)"
    else:
        dv = combat.range_dv(t, metres, autofire)
        if dv is None:
            reason = f"too far to throw ({combat.THROW_MAX_M} m max)" if kind == "thrown" and metres > combat.THROW_MAX_M else "out of range"
        if not explosive and combat.can_dodge(target_char):
            defend_base = combat.evasion_base(target_char)
            defence = f"DV {dv} or their dodge, whichever is higher"
        else:
            defence = f"DV {dv}" + (" (the target square)" if explosive else "")

    if not reason and sight == BLOCKED:
        reason = "no line of fire: a wall or closed door is in the way"

    left = combat.ammo_left(w)
    cost = combat.AUTOFIRE_ROUNDS if autofire else 1
    if not reason and autofire and (left is None or left < cost):
        reason = f"autofire needs {cost} rounds"
    elif not reason and left is not None and left < cost:
        reason = "out of ammo: reload" if kind != "thrown" else "none left"

    expr = w.get("dmg") if combat.parse_damage(w.get("dmg") or "") else t["dmg"]
    effect = t["effect"] or {}
    if autofire:
        dmg = {"expr": f"2d6 × beat-by (max {t['autofire']})", "min": 2, "max": 12 * t["autofire"]}
    elif effect.get("resist") or effect.get("area"):
        dmg = None
    else:
        lo_hi = combat.damage_range(expr)
        dmg = {"expr": expr, "min": lo_hi[0], "max": lo_hi[1]} if lo_hi else None
    notes = []
    if cover_penalty:
        notes.append(f"target behind cover: −{cover_penalty}")
    if aimed:
        notes.append("aimed at the head: head armour, damage through it doubled")
    if kind == "melee":
        notes.append("melee ignores half the armour")
    if effect.get("resist"):
        notes.append(f"no damage: everyone hit beats DV{effect['dv']} Resist Torture/Drugs or suffers {effect['fail']}")
    if effect.get("area"):
        notes.append(effect["area"])
    if effect.get("ignite"):
        notes.append(f"sets alight anyone it damages ({effect['ignite']} HP a turn until they put it out)")
    if explosive:
        notes.append("hits everyone in the 5 × 5 squares; REF 8+ can dodge out of it")

    r = combat.BLAST_RADIUS
    area = {"c0": cell[0] - r, "r0": cell[1] - r, "c1": cell[0] + r, "r1": cell[1] + r} if explosive else None
    chance = 0.0 if reason else combat.p_beats(base, dv, defend_base)
    preview = {
        "id": new_id(),
        "user_id": user["id"],
        "user_name": user.get("name") or "?",
        "user_color": user.get("color"),
        "character_id": c["id"],
        "handle": c.get("handle") or "?",
        "weapon_index": idx,
        "weapon": w.get("name"),
        "type": tkey,
        "type_name": t["name"],
        "kind": kind,
        "from_element": shooter["id"],
        "from_cell": list(from_cell),
        "target": {
            "element_id": target_el["id"] if target_el else None,
            "cell": list(cell),
            "name": _token_name(store, target_el) if target_el else _cell_name(*cell),
        },
        "squares": squares,
        "cover": cover,
        "cover_penalty": cover_penalty,
        "metres": metres,
        "dv": dv,
        "defence": defence,
        "skill": skill,
        "base": base,
        "modifier": modifier,
        "seriously_wounded": d["is_seriously_wounded"],
        "aimed": aimed,
        "autofire": autofire,
        "allowed": allowed,
        "chance": round(chance, 4),
        "damage": dmg,
        "notes": notes,
        "area": area,
        "ammo": {"left": left, "cost": cost if left is not None else 0},
        "can_fire": not reason,
        "reason": reason,
        "dm_only": bool(shooter.get("hidden") or (target_el or {}).get("hidden")),
    }
    return {
        "request": {k: data.get(k) for k in ("character_id", "weapon", "from_element", "target", "aimed", "autofire", "modifier")},
        "preview": preview,
        "defend_base": defend_base,
        "damage_expr": expr,
        "target_character_id": target_char["id"] if target_char else None,
    }


@bp.post("/combat/aim")
@login_required
def aim():
    plan = _plan(get_store(), g.user, body())
    with _lock:
        old = _pending().get(g.user["id"])
        _pending()[g.user["id"]] = plan
    # moving from a DM-only popup to a public one (or back): nobody keeps a stale copy
    if old and old["preview"]["dm_only"] and not plan["preview"]["dm_only"]:
        _emit("combat:cleared", {"user_id": g.user["id"]}, True)
    if old and not old["preview"]["dm_only"] and plan["preview"]["dm_only"]:
        _emit("combat:cleared", {"user_id": g.user["id"]}, False)
    _emit("combat:aim", plan["preview"], plan["preview"]["dm_only"])
    return jsonify(plan["preview"])


@bp.delete("/combat/aim")
@login_required
def cancel_aim():
    drop_pending(g.user["id"])
    return jsonify(ok=True)


@bp.get("/combat/pending")
@login_required
def list_pending():
    with _lock:
        previews = [p["preview"] for p in _pending().values()]
    return jsonify([p for p in previews if g.user.get("is_dm") or not p["dm_only"]])


# ---------------------------------------------------------------------------------------- confirm


def _check(base: int, label: str) -> dict:
    r = dice.skill_check(base, label)
    return {"total": r["total"], "d10": r["check"]["d10"], "crit": r["check"]["crit"], "crit_roll": r["check"]["crit_roll"], "base": base}


def _change(store, c: dict, changes: list[dict]) -> str | None:
    """Apply changes to a sheet as an undoable edit and broadcast it. Returns the edit id."""
    if not changes:
        return None
    before = copy.deepcopy(c)
    applied = model.apply_changes(c, changes)
    edit = _record_edit(store, before, applied, source="attack")
    _save_and_broadcast(store, c)
    return edit["id"]


def _hit_changes(c: dict, hit: dict) -> list[dict]:
    out = []
    if hit["hp_loss"]:
        out.append({"path": "hp_current", "value": model._int(c.get("hp_current")) - hit["hp_loss"]})
    if hit.get("ablate"):
        out.append({"path": f"armor.{hit['loc']}.sp_current", "value": max(0, combat.armor_sp(c, hit["loc"]) - hit["ablate"])})
    return out


def _resist(store, target: dict, effect: dict) -> dict:
    r = _check(combat.resist_base(target, effect["resist"]), "Resist Torture/Drugs")
    out = {"roll": r, "dv": effect["dv"], "passed": r["total"] > effect["dv"], "fail": effect["fail"]}
    if not out["passed"] and effect.get("damage"):
        dmg = combat.roll_damage(effect["damage"])
        out["damage"] = dmg
        out["hit"] = {"loc": "body", "sp": 0, "effective_sp": 0, "through": dmg["total"], "hp_loss": dmg["total"], "ablate": 0,
                      "crit": False, "doubled": False}
    return out


@bp.post("/combat/confirm")
@login_required
def confirm():
    store = get_store()
    with _lock:
        held = _pending().get(g.user["id"])
    if not held:
        abort(409, "nothing to confirm")
    plan = _plan(store, g.user, held["request"])  # positions, HP or ammo may have changed since
    p = plan["preview"]
    if not p["can_fire"]:
        abort(409, p["reason"])
    drop_pending(g.user["id"])

    t = combat.WEAPON_TYPES[p["type"]]
    effect = t["effect"] or {}
    attacker = store.characters.get(p["character_id"])
    att = _check(p["base"], p["weapon"])
    result: dict = {
        "preview": p, "attack": att, "hit": False, "targets": [], "effects": [], "cancelled": False,
        "damage": None, "notes": list(p["notes"]),
    }

    # ammo first: a shot is spent whether it hits or not
    w = attacker["weapons"][p["weapon_index"]]
    left = combat.ammo_left(w)
    if left is not None:
        new_left = left - p["ammo"]["cost"]
        value = new_left if isinstance(w.get("ammo"), int) else str(new_left)
        eid = _change(store, attacker, [{"path": f"weapons.{p['weapon_index']}.ammo", "value": value}])
        result["effects"].append({"character_id": attacker["id"], "edit_id": eid, "ammo": {"index": p["weapon_index"], "spent": p["ammo"]["cost"]}})
        result["ammo_left"] = new_left

    def sheet_of(cid):
        return store.characters.get(cid) if cid else None

    if not t["explosive"]:
        target = sheet_of(plan["target_character_id"])
        dodge = _check(plan["defend_base"], "Evasion") if plan["defend_base"] is not None else None
        defence = max(x for x in (p["dv"], dodge and dodge["total"]) if x is not None)
        result.update(dodge=dodge, defence=defence, hit=att["total"] > defence)
        entry = {"name": p["target"]["name"], "character_id": target["id"] if target else None}
        if result["hit"]:
            if effect.get("resist"):
                if target:
                    entry["resist"] = _resist(store, target, effect)
            else:
                if p["autofire"]:
                    roll = combat.roll_damage("2d6")
                    mult = min(att["total"] - defence, t["autofire"])
                    roll = {**roll, "multiplier": mult, "total": roll["total"] * mult}
                else:
                    roll = combat.roll_damage(plan["damage_expr"])
                result["damage"] = roll
                if target:
                    entry["hit"] = combat.apply_hit(target, roll["total"], loc="head" if p["aimed"] else "body",
                                                    melee=t["kind"] == "melee", crit=roll["crit"], double=p["aimed"])
        result["targets"].append(entry)
    else:
        # the target square is hit (or not); then everyone in the 5 x 5 around it
        result.update(defence=p["dv"], hit=att["total"] > p["dv"])
        if result["hit"]:
            roll = combat.roll_damage(plan["damage_expr"]) if t["dmg"] else None
            result["damage"] = roll
            a = p["area"]
            centre = tuple(p["target"]["cell"])
            terrain = Terrain.from_board(store)
            seen: set[str] = set()
            for el in store.board_elements.all():
                if not el.get("token") or el.get("hidden"):  # the thrower too, if they stand in it
                    continue
                c_, r_ = _cell_of(el)
                if not (a["c0"] <= c_ <= a["c1"] and a["r0"] <= r_ <= a["r1"]):
                    continue
                if terrain.line_of_fire(centre, (c_, r_)) == BLOCKED:  # sheltered by a wall
                    continue
                ch = token_character(store, el["token"])
                key = ch["id"] if ch else el["id"]
                if key in seen:
                    continue
                seen.add(key)
                entry = {"name": _token_name(store, el), "character_id": ch["id"] if ch else None}
                if ch and combat.can_dodge(ch):
                    dodge = _check(combat.evasion_base(ch), "Evasion")
                    entry["dodge"] = dodge
                    if dodge["total"] > att["total"]:
                        entry["escaped"] = True
                        result["targets"].append(entry)
                        continue
                if ch and effect.get("resist"):
                    entry["resist"] = _resist(store, ch, effect)
                elif ch and roll:
                    entry["hit"] = combat.apply_hit(ch, roll["total"], crit=roll["crit"])
                result["targets"].append(entry)
        else:
            result["notes"].append("missed the square: the DM decides where in the 5 × 5 it lands")

    # damage onto the sheets
    for entry in result["targets"]:
        hit = entry.get("hit") or (entry.get("resist") or {}).get("hit")
        if not hit or not entry.get("character_id"):
            continue
        ch = store.characters.get(entry["character_id"])
        eid = _change(store, ch, _hit_changes(ch, hit))
        if eid:
            result["effects"].append({"character_id": ch["id"], "edit_id": eid, "hp_loss": hit["hp_loss"],
                                      "ablate": {hit["loc"]: hit["ablate"]} if hit.get("ablate") else {}})
            entry["hp_after"] = model._int(store.characters.get(ch["id"]).get("hp_current"))

    msg = store.log.insert(
        {
            "ts": time.time(),
            "type": "attack",
            "user_id": g.user["id"],
            "user_name": g.user.get("name") or "?",
            "user_color": g.user.get("color"),
            "text": summary_text(result),
            "roll": None,
            "attack": result,
            "hidden": p["dm_only"],
        }
    )
    _emit("log:new", msg, p["dm_only"])
    return jsonify(msg), 201


def summary_text(r: dict) -> str:
    p = r["preview"]
    head = f"{p['handle']} → {p['target']['name']} with {p['weapon']}"
    if not r["hit"]:
        return f"{head}: miss ({r['attack']['total']} vs {r['defence']})"
    dmg = f", {r['damage']['total']} damage" if r.get("damage") else ""
    return f"{head}: HIT ({r['attack']['total']} vs {r['defence']}){dmg}"


# ------------------------------------------------------------------------------------------- undo


@bp.post("/combat/<log_id>/undo")
@dm_required
def undo_attack(log_id: str):
    """Put back what an attack took: HP, armour SP and ammo (relative, so later changes survive)."""
    store = get_store()
    msg = store.log.get(log_id)
    if not msg or msg.get("type") != "attack":
        abort(404, "no such attack")
    if msg["attack"].get("cancelled"):
        abort(409, "already cancelled")
    for eff in msg["attack"].get("effects", []):
        c = store.characters.get(eff["character_id"])
        if not c:
            continue
        changes = []
        if eff.get("hp_loss"):
            changes.append({"path": "hp_current", "value": model._int(c.get("hp_current")) + eff["hp_loss"]})
        for loc, n in (eff.get("ablate") or {}).items():
            a = (c.get("armor") or {}).get(loc) or {}
            changes.append({"path": f"armor.{loc}.sp_current", "value": min(model._int(a.get("sp")), combat.armor_sp(c, loc) + n)})
        if eff.get("ammo"):
            i = eff["ammo"]["index"]
            w = (c.get("weapons") or [])[i] if i < len(c.get("weapons") or []) else None
            left = combat.ammo_left(w or {})
            if w is not None and left is not None:
                n = left + eff["ammo"]["spent"]
                changes.append({"path": f"weapons.{i}.ammo", "value": n if isinstance(w.get("ammo"), int) else str(n)})
        if changes:
            before = copy.deepcopy(c)
            applied = model.apply_changes(c, changes)
            _record_edit(store, before, applied, source="undo", undo_of=eff.get("edit_id"))
            _save_and_broadcast(store, c)
    attack = {**msg["attack"], "cancelled": True, "cancelled_by": g.user.get("name") or "DM"}
    msg = store.log.update(log_id, {"attack": attack})
    _emit("log:updated", msg, bool(msg.get("hidden")))
    return jsonify(msg)
