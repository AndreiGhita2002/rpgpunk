"""Cyberpunk RED attacks: weapon types, the range tables, hit chances and damage (core book pp.171-187).

Pure rules and maths; ``api/combat.py`` wires them to the board, the sheets and the log.

- A weapon's type comes from its name (``weapon_type``): "Heavy Pistol", "Combat Knife", "Flashbang"...
  ``weapon["type"]`` (a key of ``WEAPON_TYPES``) overrides the guess; custom range tables can hang
  off that later.
- Ranged: attacker REF + skill + 1d10 vs the range table's DV. A target with REF 8+ defends with the
  higher of the DV and its own DEX + Evasion + 1d10 (house rule: no choosing). Aimed shot: -8, at the
  head, damage through armour doubled. Autofire (SMG, assault rifle): 10 rounds, Autofire skill and
  table, 2d6 x how much the DV was beaten by (max 3 / 4).
- Melee: DEX + skill + 1d10 vs the defender's DEX + Evasion + 1d10 (a target without a sheet: DV 13),
  adjacent only, and it ignores half the armour (rounded up).
- Thrown (grenades): DEX + Athletics + 1d10 vs the Grenade Launcher row, up to 25 m.
- Explosives (grenades, grenade / rocket launchers) hit everything in the 5 x 5 squares around the
  target square; anyone with REF 8+ escapes by rolling DEX + Evasion + 1d10 over the attack.
- Damage: armour SP at the location is subtracted; if anything gets through, the armour ablates by 1.
  Two or more 6s on the damage dice: a Critical Injury, +5 damage straight to HP.
"""

from __future__ import annotations

import re
from fractions import Fraction

from . import dice, rules
from .characters import _int, derived

# Range bands, upper bound in m/yds (a board square is 2 m).
RANGE_BANDS = [6, 12, 25, 50, 100, 200, 400, 800]
BAND_LABELS = ["0-6", "7-12", "13-25", "26-50", "51-100", "101-200", "201-400", "401-800"]

# Single Shot DVs Based on Range (p.173). None = N/A.
SINGLE_SHOT_DV: dict[str, list[int | None]] = {
    "pistol": [13, 15, 20, 25, 30, 30, None, None],
    "smg": [15, 13, 15, 20, 25, 25, 30, None],
    "shotgun": [13, 15, 20, 25, 30, 35, None, None],
    "assault_rifle": [17, 16, 15, 13, 15, 20, 25, 30],
    "sniper_rifle": [30, 25, 25, 20, 15, 16, 17, 20],
    "bow": [15, 13, 15, 17, 20, 22, None, None],
    "grenade_launcher": [16, 15, 15, 17, 20, 22, 25, None],
    "rocket_launcher": [17, 16, 15, 15, 20, 20, 25, 30],
}
RANGE_ROW_NAMES = {
    "pistol": "Pistol", "smg": "SMG", "shotgun": "Shotgun (Slug)", "assault_rifle": "Assault Rifle",
    "sniper_rifle": "Sniper Rifle", "bow": "Bows & Crossbows", "grenade_launcher": "Grenade Launcher",
    "rocket_launcher": "Rocket Launcher",
}
# Autofire DVs Based on Range (p.173): only out to 100 m.
AUTOFIRE_DV: dict[str, list[int | None]] = {
    "smg": [20, 17, 20, 25, 30, None, None, None],
    "assault_rifle": [22, 20, 17, 20, 25, None, None, None],
}

AIMED_PENALTY = 8
THROW_MAX_M = 25
MELEE_REACH = 1  # squares
NO_SHEET_MELEE_DV = 13
AUTOFIRE_ROUNDS = 10
BLAST_RADIUS = 2  # squares each way: 5 x 5
CRIT_BONUS = 5


def _t(name, kind, skill, dmg, *, mag=0, rof=1, row=None, autofire=0, explosive=False, effect=None, patterns=()):
    return {
        "name": name, "kind": kind, "skill": skill, "dmg": dmg, "mag": mag, "rof": rof, "row": row,
        "autofire": autofire, "explosive": explosive, "effect": effect, "patterns": list(patterns),
    }


def _resist(dv: int, fail: str, damage: str = "") -> dict:
    """No damage: everyone hit rolls WILL + Resist Torture/Drugs + 1d10 against ``dv``."""
    return {"resist": "resist_torture_drugs", "dv": dv, "fail": fail, "damage": damage}


# Order matters: the first type with a matching pattern wins ("very heavy pistol" before "pistol").
WEAPON_TYPES: dict[str, dict] = {
    # exotic weapons (p.348) first: their names say nothing about their type
    "shrieker": _t("Shrieker (exotic Very Heavy Pistol)", "ranged", "handgun", "", mag=8, row="pistol",
                   effect=_resist(15, "Damaged Ear Critical Injury"), patterns=[r"shrieker"]),
    # grenades (thrown, p.177; grenade ammunition, pp.345-348)
    "flashbang": _t("Flashbang grenade", "thrown", "athletics", "", row="grenade_launcher", explosive=True,
                    effect=_resist(15, "Damaged Eye and Damaged Ear Critical Injuries for a minute (no bonus damage)"),
                    patterns=[r"flash\s*bang"]),
    "teargas": _t("Teargas grenade", "thrown", "athletics", "", row="grenade_launcher", explosive=True,
                  effect=_resist(13, "Damaged Eye Critical Injury for a minute (no bonus damage)"),
                  patterns=[r"tear\s*gas"]),
    "poison_grenade": _t("Poison grenade", "thrown", "athletics", "", row="grenade_launcher", explosive=True,
                         effect=_resist(13, "2d6 damage straight to HP", damage="2d6"),
                         patterns=[r"poison.*grenade|grenade.*poison"]),
    "sleep_grenade": _t("Sleep grenade", "thrown", "athletics", "", row="grenade_launcher", explosive=True,
                        effect=_resist(13, "Prone and Unconscious for a minute (until damaged or woken)"),
                        patterns=[r"sleep.*grenade|grenade.*sleep"]),
    "smoke": _t("Smoke grenade", "thrown", "athletics", "", row="grenade_launcher", explosive=True,
                effect={"area": "Smoke fills the 10 x 10 m area for a minute: -4 to tasks obscured by it"},
                patterns=[r"smoke"]),
    "incendiary_grenade": _t("Incendiary grenade", "thrown", "athletics", "6d6", row="grenade_launcher", explosive=True,
                             effect={"ignite": 2}, patterns=[r"incendiary.*grenade|grenade.*incendiary"]),
    # heavy weapons before "grenade" (a grenade launcher is not a grenade)
    "grenade_launcher": _t("Grenade Launcher", "ranged", "heavy_weapons", "6d6", mag=2, row="grenade_launcher",
                           explosive=True, patterns=[r"grenade\s*launcher", r"\bcowboy\b"]),
    "rocket_launcher": _t("Rocket Launcher", "ranged", "heavy_weapons", "8d6", mag=1, row="rocket_launcher",
                          explosive=True, patterns=[r"rocket|missile"]),
    "grenade": _t("Grenade", "thrown", "athletics", "6d6", row="grenade_launcher", explosive=True,
                  patterns=[r"grenade|frag\b|\bpineapple"]),
    # ranged (p.171)
    "very_heavy_pistol": _t("Very Heavy Pistol", "ranged", "handgun", "4d6", mag=8, row="pistol",
                            patterns=[r"very\s*heavy\s*pistol|\bvh\s*pistol"]),
    "heavy_smg": _t("Heavy SMG", "ranged", "handgun", "3d6", mag=40, row="smg", autofire=3,
                    patterns=[r"heavy\s*(smg|sub-?machine)"]),
    "heavy_pistol": _t("Heavy Pistol", "ranged", "handgun", "3d6", mag=8, rof=2, row="pistol",
                       patterns=[r"heavy\s*pistol|\bh\s*pistol"]),
    "smg": _t("SMG", "ranged", "handgun", "2d6", mag=30, row="smg", autofire=3,
              patterns=[r"\bsmg\b|sub-?machine"]),
    "medium_pistol": _t("Medium Pistol", "ranged", "handgun", "2d6", mag=12, rof=2, row="pistol",
                        patterns=[r"pistol|handgun|revolver|\bair\s*pistol"]),
    "assault_rifle": _t("Assault Rifle", "ranged", "shoulder_arms", "5d6", mag=25, row="assault_rifle", autofire=4,
                        patterns=[r"assault|\bar\b|\bcarbine"]),
    "sniper_rifle": _t("Sniper Rifle", "ranged", "shoulder_arms", "5d6", mag=4, row="sniper_rifle",
                       patterns=[r"sniper|marksman"]),
    "shotgun": _t("Shotgun (slug)", "ranged", "shoulder_arms", "5d6", mag=4, row="shotgun",
                  patterns=[r"shotgun"]),
    "bow": _t("Bow / Crossbow", "ranged", "archery", "4d6", row="bow", patterns=[r"\bbows?\b|crossbow"]),
    # exotic Shotgun fired with Heavy Weapons (p.348): incendiary shells only, no aimed shots; anyone it
    # damages burns for 4 a turn. (Shotgun shells' spread isn't modelled: one target.)
    "flamethrower": _t("Flamethrower (exotic Shotgun)", "ranged", "heavy_weapons", "3d6", mag=4, row="shotgun",
                       effect={"ignite": 4, "no_aim": True}, patterns=[r"flame\s*thrower"]),
    # melee (p.175)
    "very_heavy_melee": _t("Very Heavy Melee Weapon", "melee", "melee_weapon", "4d6", rof=1,
                           patterns=[r"very\s*heavy\s*melee", r"chainsaw|sledge|naginata|helicopter|cyber\s*snake"]),
    "heavy_melee": _t("Heavy Melee Weapon", "melee", "melee_weapon", "3d6", rof=2,
                      patterns=[r"heavy\s*melee", r"lead\s*pipe|sword|katana|spiked\s*bat|fire\s*axe|\baxe\b|wolvers?"]),
    "medium_melee": _t("Medium Melee Weapon", "melee", "melee_weapon", "2d6", rof=2,
                       patterns=[r"medium\s*melee", r"baseball\s*bat|\bbat\b|crowbar|machete|club|baton|rippers?|big\s*knucks"]),
    "light_melee": _t("Light Melee Weapon", "melee", "melee_weapon", "1d6", rof=2,
                      patterns=[r"light\s*melee", r"knife|tomahawk|bottle|dagger|blade|shiv|scratchers|melee"]),
}
_COMPILED = [(key, [re.compile(p) for p in t["patterns"]]) for key, t in WEAPON_TYPES.items()]


def weapon_type(w: dict) -> str | None:
    """The ``WEAPON_TYPES`` key for a sheet weapon: its explicit ``type``, else from its name."""
    explicit = str(w.get("type") or "")
    if explicit in WEAPON_TYPES:
        return explicit
    low = str(w.get("name") or "").lower()
    if not low.strip():
        return None
    for key, patterns in _COMPILED:
        if any(p.search(low) for p in patterns):
            return key
    return None


def public_rules() -> dict:
    """For ``/api/rules``: the client draws DVs while aiming."""
    types = {k: {kk: v for kk, v in t.items() if kk != "patterns"} for k, t in WEAPON_TYPES.items()}
    return {
        "bands": RANGE_BANDS, "band_labels": BAND_LABELS, "single_shot": SINGLE_SHOT_DV, "autofire": AUTOFIRE_DV,
        "row_names": RANGE_ROW_NAMES, "weapon_types": types, "aimed_penalty": AIMED_PENALTY,
        "throw_max_m": THROW_MAX_M, "melee_reach": MELEE_REACH, "blast_radius": BLAST_RADIUS,
        "metres_per_square": 2,
    }


# ----------------------------------------------------------------------------------------- range


def band_of(metres: int) -> int | None:
    for i, top in enumerate(RANGE_BANDS):
        if metres <= top:
            return i
    return None


def squares_between(a: tuple[int, int], b: tuple[int, int]) -> int:
    """A diagonal step is one square, like a straight one."""
    return max(abs(a[0] - b[0]), abs(a[1] - b[1]))


def range_dv(t: dict, metres: int, autofire: bool = False) -> int | None:
    """The DV to hit at ``metres`` with weapon type ``t``; None when out of range."""
    if t["kind"] == "thrown" and metres > THROW_MAX_M:
        return None
    band = band_of(metres)
    if band is None or not t["row"]:
        return None
    table = AUTOFIRE_DV if autofire else SINGLE_SHOT_DV
    return (table.get(t["row"]) or [None] * 8)[band]


# ------------------------------------------------------------------------------------- probability

def _check_dist() -> dict[int, Fraction]:
    """What 1d10 adds to a Cyberpunk RED check: 10 adds another d10, 1 subtracts one."""
    out: dict[int, Fraction] = {}
    for d in range(1, 11):
        if d == 10:
            for e in range(1, 11):
                out[10 + e] = out.get(10 + e, 0) + Fraction(1, 100)
        elif d == 1:
            for e in range(1, 11):
                out[1 - e] = out.get(1 - e, 0) + Fraction(1, 100)
        else:
            out[d] = out.get(d, 0) + Fraction(1, 10)
    return out


CHECK = _check_dist()


def p_beats(attack_base: int, dv: int | None = None, defend_base: int | None = None) -> float:
    """P(attack > every defence): a fixed DV and/or an opposed check (defender wins ties)."""
    total = Fraction(0)
    for a, pa in CHECK.items():
        att = attack_base + a
        if dv is not None and att <= dv:
            continue
        if defend_base is None:
            total += pa
        else:
            total += pa * sum((pd for d, pd in CHECK.items() if att > defend_base + d), Fraction(0))
    return float(total)


# ----------------------------------------------------------------------------------------- dice

_DICE = re.compile(r"^\s*(\d*)d(\d+)\s*([+-]\s*\d+)?\s*$", re.IGNORECASE)


def parse_damage(expr: str) -> tuple[int, int, int] | None:
    """"3d6" / "2d6+1" -> (count, sides, bonus)."""
    m = _DICE.match(str(expr or ""))
    if not m:
        return None
    return int(m.group(1) or 1), int(m.group(2)), int((m.group(3) or "0").replace(" ", ""))


def roll_damage(expr: str) -> dict:
    count, sides, bonus = parse_damage(expr) or (0, 6, 0)
    rolls = [dice._d(sides) for _ in range(count)]
    return {"expr": expr, "rolls": rolls, "total": sum(rolls) + bonus, "crit": sides == 6 and rolls.count(6) >= 2}


def damage_range(expr: str) -> tuple[int, int] | None:
    p = parse_damage(expr)
    if not p:
        return None
    count, sides, bonus = p
    return count + bonus, count * sides + bonus


# -------------------------------------------------------------------------------------- sheets


def ref_of(c: dict) -> int:
    return _int((c.get("stats") or {}).get("REF"))


def can_dodge(c: dict | None) -> bool:
    """Only someone with REF 8 or higher can dodge ranged attacks (p.173)."""
    return bool(c) and ref_of(c) >= 8


def evasion_base(c: dict) -> int:
    return derived(c)["skill_base"].get("evasion", 0)


def resist_base(c: dict, skill: str) -> int:
    return derived(c)["skill_base"].get(skill, 0)


def ammo_left(w: dict) -> int | None:
    """Rounds in the weapon (None: it doesn't count ammo, e.g. melee or an empty field)."""
    raw = str(w.get("ammo") if w.get("ammo") is not None else "").strip()
    if not raw:
        return None
    m = re.match(r"\d+", raw)
    return int(m.group(0)) if m else None


def armor_sp(c: dict, loc: str) -> int:
    a = (c.get("armor") or {}).get(loc) or {}
    return _int(a.get("sp_current", a.get("sp")))


def apply_hit(c: dict, damage: int, *, loc: str = "body", melee: bool = False, crit: bool = False,
              double: bool = False, ignore_armor: bool = False) -> dict:
    """What a hit does to sheet ``c`` (not applied): HP lost, armour ablated, and how it got there."""
    sp = 0 if ignore_armor else armor_sp(c, loc)
    eff_sp = sp // 2 if melee else sp  # melee ignores half the armour, rounded up
    through = max(0, damage - eff_sp)
    hp_loss = through * (2 if double else 1) + (CRIT_BONUS if crit else 0)
    return {
        "loc": loc, "sp": sp, "effective_sp": eff_sp, "through": through, "hp_loss": hp_loss,
        "ablate": 1 if through > 0 and sp > 0 and not ignore_armor else 0, "crit": crit, "doubled": double,
    }


def rules_summary() -> str:
    return ", ".join(t["name"] for t in WEAPON_TYPES.values())


assert set(RANGE_ROW_NAMES) == set(SINGLE_SHOT_DV)
assert all(t["skill"] in {s["key"] for s in rules.SKILLS} for t in WEAPON_TYPES.values())
