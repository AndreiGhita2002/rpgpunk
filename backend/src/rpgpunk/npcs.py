"""NPCs: compact sheets for the people the Edgerunners fight, hire or meet, and the templates they come from.

An NPC is a character (``kind: "npc"``) like any other, so tokens, health bars, attacks, damage and undo
work on it unchanged. What makes it compact is its ``npc`` block:

    npc: {
      type:        what it is ("Bodyguard"), shown under its name
      threat:      one of THREATS (the book's Mook / Lieutenant / Mini-Boss / Boss)
      template_id: the template it was made from (``book:<slug>`` or a saved one's id), or None
      active:      False once the DM retires it (dead, gone): it leaves the NPC list, nothing is deleted
      initiative:  a number or None (shown on its card; the initiative tracker comes later)
      hp_max:      its HP as the stat block gives it (book NPCs don't follow the PC formula); None = formula
      skills:      the skill keys it has, in its stat block's order: only these show on its card
      other:       the base for every skill it doesn't list ("Other")
    }

Book NPCs are the "Mooks and Grunts" of the core book (pp.412-416). Their skill bases already include
the STAT (and anything else), so a sheet stores ``level = base - STAT``. The Security Officer's stats
and skills are the ones in brackets, with its armour's penalty already applied.
"""

from __future__ import annotations

import copy
import math
import re
import time

from . import rules
from .characters import _int, blank_sheet, blank_weapon

THREATS = ["mook", "lieutenant", "miniboss", "boss"]
THREAT_NAMES = {"mook": "Mook", "lieutenant": "Lieutenant", "miniboss": "Mini-Boss", "boss": "Boss"}
BOOK_PREFIX = "book:"

# The template fields a saved template keeps (everything a card shows, nothing about this instance).
TEMPLATE_KEYS = ("stats", "skills", "multi_skills", "armor", "weapons", "role", "role_ability", "role_ability_rank",
                 "notes", "image")

ROLL_STATS = ("INT", "REF", "DEX", "TECH", "COOL", "WILL", "BODY", "EMP")


def blank_npc_block(**over) -> dict:
    block = {"type": "", "threat": "mook", "template_id": None, "active": True, "initiative": None,
             "hp_max": None, "skills": [], "other": 0}
    block.update(over)
    return block


def other_base(stats: dict) -> int:
    """The "Other" skill of a book NPC: its stats averaged, rounded down."""
    return math.floor(sum(_int(stats.get(s)) for s in ROLL_STATS) / len(ROLL_STATS))


# ------------------------------------------------------------------------------------------ the book

def _b(name, threat, page, stats, hp, armor, weapons, skills, gear, role=None, programs=""):
    return {"name": name, "threat": threat, "page": page, "stats": stats, "hp": hp, "armor": armor,
            "weapons": weapons, "skills": skills, "gear": gear, "role": role, "programs": programs}


def _s(INT, REF, DEX, TECH, COOL, WILL, MOVE, BODY, EMP):  # noqa: N803 (the book's names)
    return {"INT": INT, "REF": REF, "DEX": DEX, "TECH": TECH, "COOL": COOL, "WILL": WILL, "LUCK": 0,
            "MOVE": MOVE, "BODY": BODY, "EMP": EMP}


# armour: (name, head SP, body SP); weapons: (name, damage, how many) for grenades
BOOK_NPCS = [
    _b("Bodyguard", "mook", 412, _s(3, 6, 5, 2, 4, 4, 4, 6, 3), 35, ("Kevlar", 7, 7),
       [("Poor Quality Shotgun", "5d6"), ("Very Heavy Pistol", "4d6")],
       "Athletics 9, Brawling 11, Concentration 6, Conversation 5, Drive Land Vehicle 10, Education 5, Endurance 9, "
       "Evasion 7, First Aid 4, Handgun 10, Human Perception 5, Interrogation 6, Language (Native) 5, "
       "Language (Streetslang) 5, Local Expert (Your Home) 5, Perception 9, Persuasion 6, Resist Torture/Drug 8, "
       "Shoulder Arms 10, Stealth 7",
       "Slug Ammo x25, Very Heavy Pistol Ammo x25, Radio Communicator"),
    _b("Boosterganger", "mook", 412, _s(2, 6, 5, 2, 4, 2, 4, 4, 3), 20, ("Leather", 4, 4),
       [("Poor Quality VH Pistol", "4d6"), ("Rippers", "2d6")],
       "Athletics 9, Brawling 9, Conceal/Reveal Object 4, Concentration 4, Conversation 5, Drive Land Vehicle 10, "
       "Education 4, Endurance 6, Evasion 7, First Aid 4, Handgun 12, Human Perception 5, Interrogation 6, "
       "Language (Native) 4, Language (Streetslang) 4, Local Expert (Your Home) 4, Melee Weapon 11, Perception 6, "
       "Persuasion 6, Resist Torture/Drugs 4, Stealth 7",
       "VH Pistol Ammo x30, Disposable Cellphone, Rippers, Techhair"),
    _b("Road Ganger", "mook", 413, _s(4, 6, 4, 4, 3, 3, 3, 3, 3), 25, ("Leather", 4, 4),
       [("Very Heavy Pistol", "4d6"), ("Crossbow", "4d6"), ("Light Melee Weapon", "1d6")],
       "Archery 10, Athletics 10, Brawling 6, Concentration 5, Conversation 6, Drive Land Vehicle 12, Education 6, "
       "Endurance 5, Evasion 6, First Aid 6, Handgun 10, Human Perception 5, Land Vehicle Tech 10, "
       "Language (Native) 6, Language (Streetslang) 6, Local Expert (Your Home) 6, Melee Weapon 8, Perception 6, "
       "Persuasion 5, Stealth 8, Tracking 8, Wilderness Survival 8",
       "VH Pistol Ammo x20, Arrow Ammo x20, Rope, Flashlight, Neural Link (Interface Plugs)"),
    _b("Security Operative", "mook", 413, _s(3, 7, 4, 2, 2, 3, 3, 5, 3), 30, ("Kevlar", 7, 7),
       [("Poor Quality Assault Rifle", "5d6"), ("Very Heavy Pistol", "4d6"), ("Medium Melee Weapon", "2d6")],
       "Athletics 8, Autofire 10, Brawling 6, Concentration 7, Conversation 5, Education 5, Evasion 6, First Aid 4, "
       "Handgun 10, Human Perception 5, Interrogation 6, Language (Native) 5, Language (Streetslang) 5, "
       "Local Expert (Your Home) 5, Melee Weapon 6, Perception 5, Persuasion 4, Resist Torture/Drugs 5, "
       "Shoulder Arms 10, Stealth 6",
       "Rifle Ammo x40, VH Pistol Ammo x20, Radio Communicator"),
    _b("Netrunner", "lieutenant", 414, _s(7, 5, 4, 7, 4, 5, 5, 3, 4), 30, ("Bodyweight Suit", 11, 11),
       [("Very Heavy Pistol", "4d6")],
       "Athletics 9, Basic Tech 13, Brawling 6, Conceal/Reveal Object 11, Concentration 9, Conversation 6, "
       "Cryptography 11, Deduction 11, Education 11, Electronics/Security Tech 11, Evasion 6, First Aid 9, "
       "Forgery 13, Handgun 10, Human Perception 6, Language (Native) 9, Language (Streetslang) 9, "
       "Local Expert (Your Home) 13, Library Search 9, Perception 11, Persuasion 6, Pick Lock 11, "
       "Resist Torture/Drugs 7, Stealth 8",
       "VH Pistol Ammo x50, Flashlight, Virtuality Goggles, Neural Link (Interface Plugs)",
       role=("Netrunner", "Interface", 4), programs="Banhammer, DeckKRASH, Eraser, Hellbolt, Shield, Sword, Worm"),
    _b("Reclaimer Chief", "lieutenant", 414, _s(3, 6, 6, 5, 4, 5, 4, 6, 4), 40, ("Light Armorjack", 11, 11),
       [("Shotgun", "5d6"), ("Heavy Pistol", "3d6"), ("Light Melee Weapon", "1d6"), ("Heavy Melee Weapon", "3d6")],
       "Athletics 12, Basic Tech 9, Brawling 8, Concentration 7, Conversation 6, Deduction 7, Drive Land Vehicle 10, "
       "Education 5, Electronics/Security Tech 9, Endurance 11, Evasion 8, First Aid 7, Handgun 10, "
       "Human Perception 6, Land Vehicle Tech 7, Language (Native) 5, Language (Streetslang) 5, "
       "Local Expert (Your Home) 5, Melee Weapon 10, Paramedic 7, Perception 8, Persuasion 6, Pick Lock 7, "
       "Resist Torture/Drugs 10, Shoulder Arms 10, Stealth 10, Weaponstech 9, Wilderness Survival 7",
       "Slug Ammo x25, H Pistol Ammo x25, Agent, Grapple Gun, Radio Communicator, Tent & Camping Equipment, "
       "Nasal Filters, Neural Link (Chipware Socket, Tactile Boost)"),
    # the book prints Tactics without a number: 6, like its other INT skills
    _b("Security Officer", "lieutenant", 415, _s(4, 6, 4, 4, 6, 5, 4, 7, 4), 40, ("Medium Armorjack", 13, 13),
       [("Assault Rifle", "5d6"), ("Very Heavy Pistol", "4d6"), ("Medium Melee Weapon", "2d6")],
       "Athletics 8, Autofire 10, Brawling 8, Concentration 7, Conversation 6, Deduction 6, Drive Land Vehicle 10, "
       "Education 6, Evasion 8, First Aid 6, Handgun 8, Human Perception 6, Interrogation 8, Language (Native) 6, "
       "Language (Streetslang) 6, Local Expert (Your Home) 6, Melee Weapon 8, Perception 6, Persuasion 8, "
       "Resist Torture/Drugs 10, Shoulder Arms 8, Stealth 4, Tactics 6",
       "Rifle Ammo x50, VH Pistol Ammo x30, Bulletproof Shield (10 HP), Binoculars, Disposable Cellphone, "
       "Flashlight, Handcuffs x2, Radio Communicator, Radio Scanner/Music Player, Neural Link (Kerenzikov Speedware)\n"
       "Stats and skills include the Medium Armorjack's −2 REF, DEX and MOVE (REF 8, DEX 6, MOVE 6 out of it)."),
    _b("Outrider", "miniboss", 415, _s(6, 8, 8, 3, 5, 6, 6, 6, 6), 40, ("Light Armorjack", 11, 11),
       [("Assault Rifle", "5d6"), ("Very Heavy Pistol", "4d6"), ("Light Melee Weapon", "1d6")],
       "Animal Handling 8, Athletics 14, Autofire 12, Basic Tech 5, Brawling 14, Concentration 10, Conversation 6, "
       "Criminology 10, Drive Land Vehicle 14, Education 8, Endurance 10, Evasion 14, First Aid 5, Handgun 14, "
       "Human Perception 8, Land Vehicle Tech 7, Language (Native) 8, Language (Streetslang) 8, "
       "Local Expert (Badlands) 10, Local Expert (Your Home) 8, Melee Weapons 12, Perception 14, Persuasion 7, "
       "Resist Torture/Drugs 12, Shoulder Arms 14, Stealth 12, Streetwise 9, Tracking 10",
       "Rifle Ammo x60, VH Pistol Ammo x40, Handcuffs x2, Homing Tracers, Radio Communicator, "
       "Cyberaudio Suite (Amplified Hearing), Cybereye (Targeting Scope, TeleOptics), Neural Link (Interface Plugs)",
       role=("Nomad", "Moto Family", 4)),
    _b("Pyro", "miniboss", 416, _s(5, 8, 6, 7, 4, 4, 6, 5, 3), 35, ("Light Armorjack", 11, 11),
       [("Flamethrower", "3d6"), ("Heavy Pistol", "3d6"), ("Heavy Melee Weapon", "3d6"),
        ("Incendiary Grenade", "6d6", 1), ("Flashbang Grenade", "", 1)],
       "Athletics 11, Basic Tech 12, Brawling 10, Concentration 8, Conversation 5, Demolition 13, "
       "Drive Land Vehicle 10, Education 7, Evasion 13, First Aid 9, Handgun 14, Heavy Weapons 14, "
       "Human Perception 5, Interrogation 10, Language (Native) 7, Language (Streetslang) 7, "
       "Local Expert (Your Home) 7, Melee Weapon 13, Perception 12, Persuasion 6, Resist Torture/Drugs 14, "
       "Science (Chemistry) 10, Stealth 10, Streetwise 8, Tactics 8",
       "Flamethrower Ammo (Incendiary Shotgun Shells) x8, VH Pistol Ammo x50, Cyberaudio Suite (Level Dampners), "
       "Cybereye x2 (Anti-Dazzle x2), Nasal Filters",
       role=("Solo", "Combat Awareness", 4)),
    _b("Cyberpsycho", "boss", 416, _s(5, 8, 8, 5, 4, 7, 8, 10, 0), 55, ("Subdermal Armor", 11, 11),
       [("Popup Grenade Launcher", "6d6"), ("Popup Heavy SMG", "3d6"), ("Cybersnake", "4d6"), ("Wolvers", "3d6")],
       "Athletics 16, Autofire 14, Basic Tech 11, Brawling 15, Concentration 6, Conversation 2, Drive Land Vehicle 10, "
       "Education 7, Endurance 10, Evasion 13, First Aid 6, Handgun 12, Heavy Weapons 14, Human Perception 2, "
       "Interrogation 13, Language (Native) 7, Language (Streetslang) 7, Local Expert (Your Home) 7, "
       "Melee Weapon 17, Perception 9, Persuasion 6, Resist Torture/Drugs 15, Stealth 10, Tracking 10",
       "Armor Piercing Grenade x2, Heavy Pistol Ammo x100, Cyberarm x2 (Popup Grenade Launcher x2, Popup Heavy SMG, "
       "Wolvers), Cyberleg x2 (Jump Boosters x2), Cybersnake, Grafted Muscle & Bone Lace, "
       "Neural Link (Chipware Socket, Pain Editor), Subdermal Armor"),
]


def _norm(s: str) -> str:
    return re.sub(r"[^a-z]", "", s.lower())


_SKILL_KEYS = {_norm(s["name"]): s["key"] for s in rules.SKILLS}
_SKILL_KEYS.update({_norm("Resist Torture/Drug"): "resist_torture_drugs", _norm("Demolition"): "demolitions",
                    _norm("Melee Weapons"): "melee_weapon"})
_MULTI_KEYS = {_norm(m["name"]): m["key"] for m in rules.MULTI_SKILLS}
_ENTRY = re.compile(r"^\s*(?P<name>[^()]+?)\s*(?:\((?P<sub>[^)]*)\))?\s+(?P<base>-?\d+)\s*$")


def parse_skills(text: str) -> tuple[dict[str, int], dict[str, list[tuple[str, int]]]]:
    """A stat block's "Skill Bases" -> ({skill key: base}, {multi-skill key: [(name, base)]}) in its order."""
    skills: dict[str, int] = {}
    multi: dict[str, list[tuple[str, int]]] = {}
    for part in text.split(","):
        m = _ENTRY.match(part)
        if not m:
            raise ValueError(f"can't read skill {part!r}")
        name, sub, base = m.group("name"), m.group("sub"), int(m.group("base"))
        if _norm(name) in _MULTI_KEYS and sub:
            multi.setdefault(_MULTI_KEYS[_norm(name)], []).append((sub, base))
        elif _norm(name) in _SKILL_KEYS:
            skills[_SKILL_KEYS[_norm(name)]] = base
        else:
            raise ValueError(f"no such skill {name!r}")
    return skills, multi


def _weapon(name: str, dmg: str, count: int | None = None) -> dict:
    from .combat import WEAPON_TYPES, weapon_type  # combat imports characters, which this module needs first

    w = blank_weapon()
    w.update(name=name, dmg=dmg)
    key = weapon_type(w)
    t = WEAPON_TYPES[key] if key else None
    if t:
        w["skill"] = t["skill"]
        w["rof"] = str(t["rof"]) if t["kind"] != "thrown" else ""
    mag = count or (t["mag"] if t else 0)
    if mag:
        w["mag"] = w["ammo"] = str(mag)
    return w


def book_sheet(b: dict) -> dict:
    """A book stat block as the sheet fields of a template (see TEMPLATE_KEYS) plus its ``npc`` block."""
    stats = dict(b["stats"])
    skills, multi = parse_skills(b["skills"])
    stat_of = {s["key"]: s["stat"] for s in rules.SKILLS}
    multi_stat = {m["key"]: m["stat"] for m in rules.MULTI_SKILLS}
    levels = {k: 0 for k in stat_of}
    levels.update({k: base - stats[stat_of[k]] for k, base in skills.items()})
    multi_skills = {m["key"]: [] for m in rules.MULTI_SKILLS}
    for key, entries in multi.items():
        multi_skills[key] = [{"name": n, "level": base - stats[multi_stat[key]]} for n, base in entries]
    armor_name, head, body = b["armor"]
    armor = {loc: {"name": "", "sp": 0, "sp_current": 0, "penalty": 0} for loc in rules.ARMOR_LOCATIONS}
    armor["head"] = {"name": armor_name, "sp": head, "sp_current": head, "penalty": 0}
    armor["body"] = {"name": armor_name, "sp": body, "sp_current": body, "penalty": 0}
    role, ability, rank = b["role"] or ("", "", 0)
    notes = f"Gear: {b['gear']}"
    if b["programs"]:
        notes += f"\nCyberdeck programs: {b['programs']}"
    weapons = [_weapon(*w) for w in b["weapons"]]
    weapons += [blank_weapon() for _ in range(max(0, rules.WEAPON_ROWS - len(weapons)))]
    sheet = {
        "stats": stats, "skills": levels, "multi_skills": multi_skills, "armor": armor, "weapons": weapons,
        "role": role, "role_ability": ability, "role_ability_rank": rank, "notes": notes, "image": None,
    }
    npc = blank_npc_block(type=b["name"], threat=b["threat"], hp_max=b["hp"], skills=list(skills),
                          other=other_base(stats))
    return {**sheet, "npc": npc}


def book_templates() -> list[dict]:
    out = []
    for b in BOOK_NPCS:
        slug = re.sub(r"[^a-z]+", "-", b["name"].lower()).strip("-")
        out.append({"id": BOOK_PREFIX + slug, "name": b["name"], "source": "book", "page": b["page"],
                    "threat": b["threat"], "sheet": book_sheet(b)})
    return out


_BOOK_CACHE: list[dict] | None = None


def book_template(template_id: str) -> dict | None:
    global _BOOK_CACHE
    if _BOOK_CACHE is None:
        _BOOK_CACHE = book_templates()
    return next((copy.deepcopy(t) for t in _BOOK_CACHE if t["id"] == template_id), None)


def all_book() -> list[dict]:
    book_template("")  # fill the cache
    return copy.deepcopy(_BOOK_CACHE or [])


# --------------------------------------------------------------------------------- sheets <-> templates

def template_from_sheet(c: dict) -> dict:
    """What a saved template keeps of an NPC: its stat block, not its HP, ammo or who owns it."""
    sheet = {k: copy.deepcopy(c.get(k)) for k in TEMPLATE_KEYS}
    for loc in (sheet.get("armor") or {}).values():
        if isinstance(loc, dict):
            loc["sp_current"] = loc.get("sp", 0)
    for w in sheet.get("weapons") or []:
        if isinstance(w, dict) and w.get("mag"):
            w["ammo"] = w["mag"]
    npc = c.get("npc") or {}
    sheet["npc"] = blank_npc_block(type=npc.get("type") or c.get("handle") or "", threat=npc.get("threat") or "mook",
                                   hp_max=npc.get("hp_max"), skills=list(npc.get("skills") or []),
                                   other=_int(npc.get("other")))
    return sheet


def sheet_from_template(tsheet: dict, *, handle: str, template_id: str | None, owner_id: str | None = None) -> dict:
    """A new NPC character document from a template's sheet fields."""
    from .characters import derived

    c = blank_sheet(kind="npc", owner_id=owner_id)
    for k in TEMPLATE_KEYS:
        if tsheet.get(k) is not None:
            c[k] = copy.deepcopy(tsheet[k])
    c["npc"] = {**blank_npc_block(), **copy.deepcopy(tsheet.get("npc") or {}), "template_id": template_id,
                "active": True, "initiative": None}
    c["handle"] = handle
    emp = _int(c["stats"].get("EMP"))
    c["humanity"] = {"current": emp * 10, "max": emp * 10}
    c["hp_current"] = derived(c)["hp_max"]
    return c


def template_summary(t: dict, usage: dict | None = None) -> dict:
    """A template as the NPC Box lists it."""
    s = t["sheet"]
    npc = s.get("npc") or {}
    armor = s.get("armor") or {}
    from .characters import derived

    probe = blank_sheet(kind="npc")
    probe.update({k: s[k] for k in ("stats", "armor") if s.get(k)})
    probe["npc"] = npc
    use = usage or {}
    return {
        "id": t["id"], "name": t["name"], "source": t["source"], "page": t.get("page"),
        "threat": npc.get("threat") or t.get("threat") or "mook", "type": npc.get("type") or t["name"],
        "hp": derived(probe)["hp_max"],
        "sp": {"head": _int((armor.get("head") or {}).get("sp")), "body": _int((armor.get("body") or {}).get("sp"))},
        "armor": (armor.get("body") or {}).get("name") or "",
        "weapons": [w["name"] for w in s.get("weapons") or [] if isinstance(w, dict) and w.get("name")],
        "image": s.get("image"),
        "last_used": use.get("last_used", t.get("last_used")),
        "uses": use.get("uses", t.get("uses", 0)),
        "created_at": t.get("created_at"),
    }


def now() -> float:
    return time.time()
