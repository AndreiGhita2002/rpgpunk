"""Character sheet documents, derived stats and path-based editing with an undo log.

A sheet is a free-form JSON document seeded from ``blank_sheet()``. Edits are expressed as
``{"path": "stats.REF", "value": 7}`` where the path is dot-separated and list items are
addressed by index (``"weapons.0.name"``). Every edit is recorded in ``sheet_edits`` with the old
value so it can be undone.
"""

from __future__ import annotations

import copy
import re
import time
from typing import Any

from . import rules

# Top-level keys a client may never write through the edit API.
PROTECTED_KEYS = {
    "id", "owner_id", "kind", "resource_id", "created_at", "updated_at", "derived", "draft", "schema",
    "review",  # paths a PDF import wasn't sure about; cleared by editing them (api/characters.py)
}

_MISSING = object()


def blank_sheet(kind: str = "pc", owner_id: str | None = None) -> dict:
    return {
        "kind": kind,  # "pc" (player character) or "npc"
        "owner_id": owner_id,
        "created_at": time.time(),
        "updated_at": time.time(),
        # --- page 1 ---
        "handle": "",
        "role": "",
        "role_ability": "",
        "role_ability_rank": 0,
        "notes": "",
        "image": None,  # URL of an uploaded portrait (/api/files/<resource id>)
        "stats": {s: 0 for s in rules.STATS},
        "luck_current": 0,
        "hp_current": 0,
        "humanity": {"current": 0, "max": 0},
        "death_save_penalty": 0,
        "critical_injuries": "",
        "addictions": "",
        "skills": {s["key"]: 0 for s in rules.SKILLS},
        "multi_skills": {
            "language": [{"name": "Streetslang", "level": 0}, {"name": "", "level": 0}, {"name": "", "level": 0}],
            "local_expert": [{"name": "Your Home", "level": 0}, {"name": "", "level": 0}, {"name": "", "level": 0}],
            "science": [{"name": "", "level": 0}, {"name": "", "level": 0}],
            "play_instrument": [{"name": "", "level": 0}, {"name": "", "level": 0}],
        },
        # sp_current: what's left after ablation (the paper sheet only has SP)
        "armor": {loc: {"name": "", "sp": 0, "sp_current": 0, "penalty": 0} for loc in rules.ARMOR_LOCATIONS},
        # skill: key of the skill used for ATK rolls; mag: magazine size (ammo pips)
        "weapons": [blank_weapon() for _ in range(rules.WEAPON_ROWS)],
        # --- page 2 ---
        "aliases": "",
        "improvement_points": {"current": 0, "total": 0},
        "reputation": 0,
        "reputation_events": "",
        # Ordered prompt/answer pairs; players may use prompts that differ from the book.
        "lifepath": [{"prompt": p, "answer": ""} for p in rules.book_prompts()],
        # Friends, enemies and love affairs: [{"tag": FRIEND|ENEMY|ROMANCE, "name", "note"}]
        "people": [],
        "gear": [{"name": "", "qty": "", "notes": ""} for _ in range(rules.GEAR_ROWS)],
        "ammunition": "",
        "cash": "",
        "fashion": "",
        "housing": "",
        "rent": "",
        "lifestyle": "",
        "role_lifepath": "",
        "backstory": "",
        "leads": [],
        # Only the DM ever sees this (stripped from every response to a player).
        "dm_notes": "",
        # --- page 3 ---
        # hl: humanity loss of each piece
        "cyberware": {
            sec["key"]: (
                {"installed": False, "slots": [blank_cyberware() for _ in range(sec["slots"])]}
                if sec["foundational"]
                else {"slots": [blank_cyberware() for _ in range(sec["slots"])]}
            )
            for sec in rules.CYBERWARE_SECTIONS
        },
        # Cyberdeck: number of program slots and the programs loaded.
        "deck": {"slots": 0, "programs": []},
        # Free-form extras the DM may want on NPC stat blocks.
        "extra": {},
        "schema": SCHEMA_VERSION,
    } | (_npc_block() if kind == "npc" else {})


def _npc_block() -> dict:
    from .npcs import blank_npc_block  # npcs imports this module

    return {"npc": blank_npc_block()}


def blank_weapon() -> dict:
    return {"name": "", "dmg": "", "ammo": "", "mag": "", "rof": "", "skill": "", "notes": ""}


def blank_cyberware() -> dict:
    return {"name": "", "data": "", "hl": 0}


SCHEMA_VERSION = 4


def migrate_sheet(sheet: dict) -> bool:
    """Bring an older sheet up to SCHEMA_VERSION in place. Returns True if anything changed.

    v2 (2026-12): lifepath becomes a prompt/answer list; friends, love_affairs and enemies merge
    into a tagged ``people`` list; new fields backstory, leads, dm_notes, deck, armor sp_current,
    gear qty, cyberware hl, weapon mag/skill.
    v3 (2026-12): weapons without a skill get one guessed from their name, and a bare damage
    number (the paper sheet's "2") becomes "2d6", so their ATK / DMG buttons can roll.
    v4 (2026-12): NPC sheets get an ``npc`` block (see npcs.py); their card shows the skills they have.
    """
    schema = sheet.get("schema", 1)
    if schema >= SCHEMA_VERSION:
        return False
    if schema < 2:
        _to_v2(sheet)
    for w in sheet.get("weapons") or []:
        if isinstance(w, dict):
            fill_weapon(w)
    if sheet.get("kind") == "npc" and not isinstance(sheet.get("npc"), dict):
        from .npcs import blank_npc_block

        trained = [k for k, v in (sheet.get("skills") or {}).items() if _int(v)]
        sheet["npc"] = blank_npc_block(type=sheet.get("role") or "", skills=trained)
    sheet["schema"] = SCHEMA_VERSION
    return True


# Cyberpunk RED weapon types → the skill that attacks with them; first match wins.
_WEAPON_SKILLS = [
    (re.compile(r"launcher|rocket|flamethrower|missile"), "heavy_weapons"),
    (re.compile(r"\bbows?\b|crossbow"), "archery"),
    (re.compile(r"rifle|shotgun|carbine"), "shoulder_arms"),
    (re.compile(r"pistol|handgun|revolver|\bsmg\b|sub-?machine"), "handgun"),
    (re.compile(r"melee|knife|blade|sword|katana|machete|\baxe\b|club|baton|\bbat\b"), "melee_weapon"),
]


def guess_weapon_skill(*texts: str) -> str:
    """The attack skill for a weapon, from its name (then its notes); "" when nothing matches."""
    for text in texts:
        low = (text or "").lower()
        for pattern, skill in _WEAPON_SKILLS:
            if pattern.search(low):
                return skill
    return ""


def fill_weapon(w: dict) -> None:
    """Guess a missing skill and turn a bare damage number into d6s (all RED damage is d6)."""
    if not w.get("skill"):
        w["skill"] = guess_weapon_skill(str(w.get("name") or ""), str(w.get("notes") or ""))
    m = re.fullmatch(r"\s*(\d+)\s*", str(w.get("dmg") or ""))
    if m and int(m.group(1)) > 0:
        w["dmg"] = f"{int(m.group(1))}d6"


def _to_v2(sheet: dict) -> None:
    names = dict(rules.LIFEPATH_FIELDS)
    lp = sheet.get("lifepath")
    if isinstance(lp, dict):
        rows = [{"prompt": names[k], "answer": str(lp.get(k) or "")} for k, _ in rules.LIFEPATH_FIELDS]
        rows += [{"prompt": k, "answer": str(v)} for k, v in lp.items() if k not in names and v]
        sheet["lifepath"] = rows
    elif not isinstance(lp, list):
        sheet["lifepath"] = [{"prompt": p, "answer": ""} for p in rules.book_prompts()]

    people = sheet.get("people") if isinstance(sheet.get("people"), list) else []
    for name in sheet.pop("friends", None) or []:
        if isinstance(name, str) and name.strip():
            people.append({"tag": "FRIEND", "name": name.strip(), "note": ""})
    for name in sheet.pop("love_affairs", None) or []:
        if isinstance(name, str) and name.strip():
            people.append({"tag": "ROMANCE", "name": name.strip(), "note": ""})
    for e in sheet.pop("enemies", None) or []:
        if not isinstance(e, dict) or not any(str(v).strip() for v in e.values()):
            continue
        bits = [("cause", e.get("cause")), ("can throw at you", e.get("throw_at_you")),
                ("what's gonna happen", e.get("whats_gonna_happen"))]
        note = " · ".join(f"{k}: {v}" for k, v in bits if str(v or "").strip())
        people.append({"tag": "ENEMY", "name": str(e.get("who") or "").strip() or "?", "note": note})
    sheet["people"] = people

    for key, default in (("backstory", ""), ("leads", []), ("dm_notes", "")):
        sheet.setdefault(key, default)
    sheet.setdefault("deck", {"slots": 0, "programs": []})
    for loc in (sheet.get("armor") or {}).values():
        if isinstance(loc, dict):
            loc.setdefault("sp_current", loc.get("sp", 0))
    for g in sheet.get("gear") or []:
        if isinstance(g, dict):
            g.setdefault("qty", "")
    for w in sheet.get("weapons") or []:
        if isinstance(w, dict):
            w.setdefault("mag", "")
            w.setdefault("skill", "")
    for sec in (sheet.get("cyberware") or {}).values():
        for slot in (sec or {}).get("slots") or []:
            if isinstance(slot, dict):
                slot.setdefault("hl", 0)


def migrate_all(store) -> int:
    n = 0
    for c in store.characters.all():
        if migrate_sheet(c):
            store.characters.replace(c)
            n += 1
    return n


def for_viewer(sheet: dict, is_dm: bool) -> dict:
    """What a viewer may see of a sheet: players never get the DM's notes."""
    if is_dm:
        return sheet
    return {k: v for k, v in sheet.items() if k != "dm_notes"}


def _int(v: Any) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def derived(sheet: dict) -> dict:
    from .combat import weapon_type  # combat imports this module

    stats = {s: _int(sheet.get("stats", {}).get(s)) for s in rules.STATS}
    hp_max = rules.hit_points(stats["BODY"], stats["WILL"])
    npc_hp = _int((sheet.get("npc") or {}).get("hp_max")) if sheet.get("kind") == "npc" else 0
    if npc_hp > 0:  # an NPC's stat block gives its HP (the book's don't follow the formula)
        hp_max = npc_hp
    sw = rules.seriously_wounded_threshold(hp_max)
    hp_current = _int(sheet.get("hp_current"))
    humanity = sheet.get("humanity") or {}
    emp_current = min(stats["EMP"], rules.emp_from_humanity(_int(humanity.get("current"))))

    skill_base = {}
    for s in rules.SKILLS:
        stat_val = emp_current if s["stat"] == "EMP" else stats[s["stat"]]
        skill_base[s["key"]] = stat_val + _int(sheet.get("skills", {}).get(s["key"]))
    multi_base = {}
    for ms in rules.MULTI_SKILLS:
        entries = (sheet.get("multi_skills") or {}).get(ms["key"]) or []
        multi_base[ms["key"]] = [stats[ms["stat"]] + _int(e.get("level")) for e in entries]

    humanity_loss = 0
    for sec in (sheet.get("cyberware") or {}).values():
        for slot in (sec or {}).get("slots") or []:
            if isinstance(slot, dict) and slot.get("name"):
                humanity_loss += _int(slot.get("hl"))

    armor = sheet.get("armor") or {}
    armor_penalty = max([_int((armor.get(loc) or {}).get("penalty")) for loc in rules.ARMOR_LOCATIONS] or [0])

    return {
        "hp_max": hp_max,
        "seriously_wounded_threshold": sw,
        "is_seriously_wounded": 0 < hp_current < sw,
        "is_mortally_wounded": hp_current <= 0,
        "death_save": stats["BODY"] - _int(sheet.get("death_save_penalty")),
        "humanity_from_emp": rules.humanity_from_emp(stats["EMP"]),
        "emp_current": emp_current,
        # Penalty from the heaviest armor piece, applies to REF, DEX and MOVE.
        "armor_penalty": armor_penalty,
        "skill_base": skill_base,
        "multi_skill_base": multi_base,
        "humanity_loss": humanity_loss,
        # what each weapon row is by the book (combat.WEAPON_TYPES key, or None), for SHOOT / STRIKE / THROW
        "weapon_types": [weapon_type(w) if isinstance(w, dict) else None for w in sheet.get("weapons") or []],
    }


def with_derived(sheet: dict) -> dict:
    out = copy.deepcopy(sheet)
    out["derived"] = derived(sheet)
    return out


def initialise_derived_fields(sheet: dict) -> dict:
    """Fill current HP/Humanity/Luck from the stats. Used after creation/import when unset."""
    d = derived(sheet)
    if not _int(sheet.get("hp_current")):
        sheet["hp_current"] = d["hp_max"]
    hum = sheet.setdefault("humanity", {"current": 0, "max": 0})
    if not _int(hum.get("max")):
        hum["max"] = d["humanity_from_emp"]
    if not _int(hum.get("current")):
        hum["current"] = hum["max"]
    if not _int(sheet.get("luck_current")):
        sheet["luck_current"] = _int(sheet["stats"].get("LUCK"))
    return sheet


# --------------------------------------------------------------------------- path helpers


class PathError(ValueError):
    pass


def _split(path: str) -> list[str | int]:
    if not path or not isinstance(path, str):
        raise PathError("empty path")
    parts: list[str | int] = []
    for p in path.split("."):
        if p == "":
            raise PathError(f"bad path {path!r}")
        parts.append(int(p) if p.isdigit() else p)
    if parts[0] in PROTECTED_KEYS:
        raise PathError(f"{parts[0]!r} cannot be edited")
    return parts


def get_path(doc: Any, path: str) -> Any:
    cur = doc
    for p in _split(path):
        if isinstance(cur, list) and isinstance(p, int):
            if p >= len(cur):
                return _MISSING
            cur = cur[p]
        elif isinstance(cur, dict):
            if str(p) not in cur:
                return _MISSING
            cur = cur[str(p)]
        else:
            return _MISSING
    return cur


def set_path(doc: dict, path: str, value: Any) -> None:
    """Set ``value`` at ``path``. ``_MISSING`` deletes. Appending one past the end of a list works."""
    parts = _split(path)
    cur: Any = doc
    for i, p in enumerate(parts[:-1]):
        nxt = parts[i + 1]
        if isinstance(cur, list):
            if not isinstance(p, int) or p >= len(cur):
                raise PathError(f"index {p} out of range in {path!r}")
            cur = cur[p]
        elif isinstance(cur, dict):
            key = str(p)
            if key not in cur or cur[key] is None:
                cur[key] = [] if isinstance(nxt, int) else {}
            cur = cur[key]
        else:
            raise PathError(f"cannot descend into {path!r}")
    last = parts[-1]
    if isinstance(cur, list):
        if not isinstance(last, int):
            raise PathError(f"list index expected in {path!r}")
        if value is _MISSING:
            if last < len(cur):
                cur.pop(last)
        elif last < len(cur):
            cur[last] = value
        elif last == len(cur):
            cur.append(value)
        else:
            raise PathError(f"index {last} out of range in {path!r}")
    elif isinstance(cur, dict):
        if value is _MISSING:
            cur.pop(str(last), None)
        else:
            cur[str(last)] = value
    else:
        raise PathError(f"cannot set {path!r}")


def apply_changes(sheet: dict, changes: list[dict]) -> list[dict]:
    """Apply ``[{"path", "value"}]`` in order. Returns ``[{"path", "old", "new"}]`` for the log.

    ``old`` / ``new`` of ``None`` with ``"old_missing": True`` means the key did not exist.
    Raises PathError and leaves ``sheet`` untouched if any change is invalid.
    """
    work = copy.deepcopy(sheet)
    applied = []
    for ch in changes:
        if not isinstance(ch, dict) or "path" not in ch:
            raise PathError("each change needs a path")
        path = ch["path"]
        old = get_path(work, path)
        new = ch.get("value")
        delete = ch.get("delete", False)
        set_path(work, path, _MISSING if delete else copy.deepcopy(new))
        entry = {"path": path, "old": None if old is _MISSING else old, "new": None if delete else new}
        if old is _MISSING:
            entry["old_missing"] = True
        if delete:
            entry["deleted"] = True
        applied.append(entry)
    sheet.clear()
    sheet.update(work)
    return applied


def inverse_changes(applied: list[dict]) -> list[dict]:
    """Changes that undo ``applied`` (in reverse order)."""
    inv = []
    for e in reversed(applied):
        if e.get("old_missing"):
            inv.append({"path": e["path"], "delete": True})
        else:
            inv.append({"path": e["path"], "value": e["old"]})
    return inv


def flatten(doc: Any, prefix: str = "") -> dict[str, Any]:
    """Flatten a nested doc into ``{dot.path: leaf}``. Used to diff whole-sheet imports."""
    out: dict[str, Any] = {}
    if isinstance(doc, dict) and doc:
        for k, v in doc.items():
            out.update(flatten(v, f"{prefix}{k}."))
    elif isinstance(doc, list) and doc:
        for i, v in enumerate(doc):
            out.update(flatten(v, f"{prefix}{i}."))
    else:
        out[prefix[:-1]] = doc
    return out


def diff_changes(old: dict, new: dict) -> list[dict]:
    """Leaf-level changes turning ``old`` into ``new`` (only for keys present in ``new``)."""
    of, nf = flatten(old), flatten(new)
    changes = []
    for path, val in nf.items():
        if path.split(".")[0] in PROTECTED_KEYS:
            continue
        if of.get(path, _MISSING) != val:
            changes.append({"path": path, "value": val})
    return changes
