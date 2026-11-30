"""Character sheet documents, derived stats and path-based editing with an undo log.

A sheet is a free-form JSON document seeded from ``blank_sheet()``. Edits are expressed as
``{"path": "stats.REF", "value": 7}`` where the path is dot-separated and list items are
addressed by index (``"weapons.0.name"``). Every edit is recorded in ``sheet_edits`` with the old
value so it can be undone.
"""

from __future__ import annotations

import copy
import time
from typing import Any

from . import rules

# Top-level keys a client may never write through the edit API.
PROTECTED_KEYS = {"id", "owner_id", "kind", "resource_id", "created_at", "updated_at", "derived", "draft"}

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
        "image": None,  # resource id of an uploaded portrait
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
        "armor": {loc: {"name": "", "sp": 0, "penalty": 0} for loc in rules.ARMOR_LOCATIONS},
        "weapons": [{"name": "", "dmg": "", "ammo": "", "rof": "", "notes": ""} for _ in range(rules.WEAPON_ROWS)],
        # --- page 2 ---
        "aliases": "",
        "improvement_points": {"current": 0, "total": 0},
        "reputation": 0,
        "reputation_events": "",
        "lifepath": {k: "" for k, _ in rules.LIFEPATH_FIELDS},
        "friends": ["" for _ in range(rules.FRIEND_ROWS)],
        "love_affairs": ["" for _ in range(rules.LOVE_AFFAIR_ROWS)],
        "enemies": [
            {"who": "", "cause": "", "throw_at_you": "", "whats_gonna_happen": ""} for _ in range(rules.ENEMY_ROWS)
        ],
        "gear": [{"name": "", "notes": ""} for _ in range(rules.GEAR_ROWS)],
        "ammunition": "",
        "cash": "",
        "fashion": "",
        "housing": "",
        "rent": "",
        "lifestyle": "",
        "role_lifepath": "",
        # --- page 3 ---
        "cyberware": {
            sec["key"]: (
                {"installed": False, "slots": [{"name": "", "data": ""} for _ in range(sec["slots"])]}
                if sec["foundational"]
                else {"slots": [{"name": "", "data": ""} for _ in range(sec["slots"])]}
            )
            for sec in rules.CYBERWARE_SECTIONS
        },
        # Free-form extras the DM may want on NPC stat blocks.
        "extra": {},
    }


def _int(v: Any) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def derived(sheet: dict) -> dict:
    stats = {s: _int(sheet.get("stats", {}).get(s)) for s in rules.STATS}
    hp_max = rules.hit_points(stats["BODY"], stats["WILL"])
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
