"""Import the official R. Talsorian fillable character sheet (RTG-CPR-CharacterSheet-Fillable.pdf).

Field names in that PDF are inconsistent (e.g. ``LVLPilor Air Vehicle x2 REF``, custom skill
levels named ``LVL``, ``LVL_2`` ...), so the mapping is spelled out by hand. Skill totals and the
STAT copies in each skill row are ignored: we recompute them from stats + levels.
"""

from __future__ import annotations

import io
from typing import Any

from pypdf import PdfReader

from . import characters, rules

SKILL_FIELDS = {
    "concentration": "Concentration Level",
    "conceal_reveal_object": "Conceal/Reveal LVL",
    "lip_reading": "LVLLip Reading INT",
    "perception": "LVLPerception INT",
    "tracking": "LVLTracking INT",
    "athletics": "LVLAthletics DEX",
    "contortionist": "LVLContortionist DEX",
    "dance": "LVLDance DEX",
    "endurance": "LVLEndurance WILL",
    "resist_torture_drugs": "LVLResist TortureDrugs WILL",
    "stealth": "LVLStealth DEX",
    "drive_land_vehicle": "LVLDrive Land Vehicle REF",
    "pilot_air_vehicle": "LVLPilor Air Vehicle x2 REF",
    "pilot_sea_vehicle": "LVLPilot Sea Vehicle REF",
    "riding": "LVLRiding REF",
    "accounting": "LVLAccounting INT",
    "animal_handling": "LVLAnimal Handling INT",
    "bureaucracy": "LVLBureaucracy INT",
    "business": "LVLBusiness INT",
    "composition": "LVLComposition INT",
    "criminology": "LVLCriminology INT",
    "cryptography": "LVLCryptography INT",
    "deduction": "LVLDeduction INT",
    "education": "LVLEducation INT",
    "gamble": "Gamble",
    "library_search": "LVLLibrary Search INT",
    "tactics": "LVLTactics INT",
    "wilderness_survival": "LVLWilderness Survival INT",
    "brawling": "LVLBrawling DEX",
    "evasion": "LVLEvasion DEX",
    "martial_arts": "LVLMartial Arts x2 DEX",
    "melee_weapon": "LVLMelee Weapon DEX",
    "acting": "LVLActing COOL",
    "archery": "LVLArchery REF",
    "autofire": "LVLAutofire x2 REF",
    "handgun": "Handgun",
    "heavy_weapons": "LVLHeavy Weapons x2 REF",
    "shoulder_arms": "LVLShoulder Arms REF",
    "bribery": "LVLBribery COOL",
    "conversation": "LVLConversation EMP",
    "human_perception": "LVLHuman Perception EMP",
    "interrogation": "LVLInterrogation COOL",
    "persuasion": "LVLPersuasion COOL",
    "personal_grooming": "LVLPersonal Grooming COOL",
    "streetwise": "LVLStreetwise COOL",
    "trading": "LVLTrading COOL",
    "wardrobe_style": "LVLWardrobe Style COOL",
    "air_vehicle_tech": "LVLAir Vehicle Tech TECH",
    "basic_tech": "LVLBasic Tech TECH",
    "cybertech": "LVLCybertech TECH",
    "demolitions": "LVLDemolitions x2 TECH",
    "electronics_security_tech": "LVLElectronicsSecurity Tech x2 TECH",
    "first_aid": "LVLFirst Aid TECH",
    "forgery": "LVLForgery TECH",
    "land_vehicle_tech": "LVLLand Vehicle Tech TECH",
    "paint_draw_sculpt": "LVLPaintDrawSculpt TECH",
    "paramedic": "LVLParamedic x2 TECH",
    "photography_film": "LVLPhotographyFilm TECH",
    "pick_lock": "LVLPick Lock TECH",
    "pick_pocket": "LVLPick Pocket TECH",
    "sea_vehicle_tech": "LVLSea Vehicle Tech TECH",
    "weaponstech": "Weaponstech",
}

# multi-skill key -> [(name field or fixed name, level field)]
MULTI_SKILL_FIELDS = {
    "language": [("=Streetslang", "LVLStreetslang"), ("Language 2", "LVL"), ("Language 3", "LVL_2")],
    "local_expert": [("=Your Home", "LVLYour Home"), ("Local Expert 2", "LVL_3"), ("Local Expert 3", "LVL_4")],
    "science": [("Science 1", "LVL_5"), ("Science 2", "LVL_6")],
    "play_instrument": [("Instrument 1", "LVL_7"), ("Instrument 2", "LVL_8")],
}

SCALAR_FIELDS = {
    "handle": "Handle",
    "role": "Role",
    "role_ability": "Role Ability",
    "notes": "Notes",
    "critical_injuries": "Critical Injuries",
    "addictions": "ADDICTIONS",
    "aliases": "Aliases",
    "reputation_events": "Reputation Events",
    "ammunition": "Ammo",
    "cash": "Cash",
    "fashion": "FASHION",
    "housing": "Housing",
    "rent": "Rent",
    "lifestyle": "Lifestyle",
    "role_lifepath": "ROLE SPECIFIC LIFEPATH",
}

INT_FIELDS = {
    "role_ability_rank": "Role Ability Rank",
    "luck_current": "LUCK CURRENT",
    "hp_current": "Current HP",
    "humanity.current": "Current Humanity",
    "humanity.max": "Max Humanity",
    "improvement_points.current": "Current IP",
    "improvement_points.total": "Total IP",
    "reputation": "Reputation",
}

LIFEPATH_PDF = {
    "cultural_origins": "Cultural Origins",
    "personality": "Personality",
    "clothing_style": "Clothing Style",
    "hairstyle": "Hairstyle",
    "value_most": "What Value Most",
    "feelings_about_people": "Feelings About People",
    "most_valued_person": "Who Value Most",
    "most_valued_possession": "Valued Possession",
    "family_background": "Family Background",
    "childhood_environment": "Childhood Env",
    "family_crisis": "Family Crisis",
    "life_goals": "Life Goals",
}

ENEMY_PDF = [
    ("Who 1", "What Caused It", "Throw At You 1", "Happen 1"),
    ("Who 2", "What Caused it 2", "Throw At You 2", "Happen 2"),
    ("Who 3", "What Caused it 3", "Throw At You 3", "Happen 3"),
]

# section -> (checkbox field, [(name field, data field)])
CYBERWARE_PDF = {
    "cyberaudio": ("Audio Box", [(f"Audio {i}", f"A Data {i}") for i in range(1, 4)]),
    "right_eye": ("R Eye Box", [(f"R Eye {i}", f"RE Data {i}") for i in range(1, 4)]),
    "left_eye": ("L Eye Box", [(f"L Eye {i}", f"LE Data {i}") for i in range(1, 4)]),
    "right_arm": ("R Arm Box", [(f"R Arm {i}", f"RArm Data {i}") for i in range(1, 5)]),
    "left_arm": ("L Arm Box", [(f"L Arm {i}", f"LArm Data {i}") for i in range(1, 5)]),
    "neural_link": ("Link Box", [(f"NLink {i}", f"NLink Data {i}") for i in range(1, 6)]),
    "right_leg": ("R Leg Box", [(f"R Leg {i}", f"R Leg Data {i}") for i in range(1, 4)]),
    "left_leg": ("L Leg Box", [(f"L Leg {i}", f"L Leg Data {i}") for i in range(1, 4)]),
    "internal": (None, [(f"IC {i}", f"ICD{i}") for i in range(1, 8)]),
    "external": (None, [("EC 1", "ECD1")] + [(f"EC{i}", f"ECD{i}") for i in range(2, 8)]),
    "fashionware": (None, [(f"FW{i}", f"FWD{i}") for i in range(1, 8)]),
    "borgware": (None, [(f"Borg{i}", f"BorgD{i}") for i in range(1, 8)]),
}


class PdfImportError(ValueError):
    pass


def _as_int(v: Any) -> int:
    if v in (None, ""):
        return 0
    try:
        return int(str(v).strip().split("/")[0].strip() or 0)
    except ValueError:
        try:
            return int(float(str(v).strip()))
        except ValueError:
            return 0


def read_fields(data: bytes) -> dict[str, Any]:
    try:
        reader = PdfReader(io.BytesIO(data))
        fields = reader.get_fields() or {}
    except Exception as e:  # pypdf raises a zoo of exception types on bad input
        raise PdfImportError(f"could not read PDF: {e}") from e
    if not fields:
        raise PdfImportError(
            "this PDF has no fillable fields (it was probably printed or flattened) — "
            "upload the fillable version, or fill the sheet in by hand"
        )
    out = {}
    for name, f in fields.items():
        v = f.get("/V")
        if v is None:
            continue
        out[name] = str(v)
        # some copies of the sheet have doubled spaces in field names ("LVLWardrobe  Style COOL")
        out.setdefault(" ".join(name.split()), str(v))
    return out


def _checked(v: Any) -> bool:
    return v not in (None, "", "/Off", "Off")


def sheet_from_fields(f: dict[str, Any]) -> dict:
    """Build a full sheet document from PDF form values (missing fields -> blank defaults)."""
    sheet = characters.blank_sheet()
    s = lambda name: (f.get(name) or "").strip()  # noqa: E731

    for key, name in SCALAR_FIELDS.items():
        sheet[key] = s(name)
    for path, name in INT_FIELDS.items():
        characters.set_path(sheet, path, _as_int(f.get(name)))

    for stat in rules.STATS:
        sheet["stats"][stat] = _as_int(f.get(stat))
    # The sheet has separate MAX boxes for LUCK and EMP; the MAX is the real STAT.
    if f.get("LUCK MAX"):
        sheet["stats"]["LUCK"] = _as_int(f.get("LUCK MAX"))
    if f.get("EMP MAX"):
        sheet["stats"]["EMP"] = _as_int(f.get("EMP MAX"))

    for key, name in SKILL_FIELDS.items():
        sheet["skills"][key] = _as_int(f.get(name))
    for key, rows in MULTI_SKILL_FIELDS.items():
        entries = []
        for name_field, lvl_field in rows:
            nm = name_field[1:] if name_field.startswith("=") else s(name_field)
            entries.append({"name": nm, "level": _as_int(f.get(lvl_field))})
        sheet["multi_skills"][key] = entries

    for loc, sp_f, pen_f, name_f in (
        ("head", "SPHead", "PENALTYHead", "Head Armor"),
        ("body", "SPBody", "PENALTYBody", "Body Armor"),
        ("shield", "SPShield", "PENALTYShield", "Shield"),
    ):
        sheet["armor"][loc] = {"name": s(name_f), "sp": _as_int(f.get(sp_f)), "penalty": _as_int(f.get(pen_f))}

    for i in range(rules.WEAPON_ROWS):
        n = i + 1
        sheet["weapons"][i] = {
            "name": s(f"WEAPONRow{n}"),
            "dmg": s(f"DMGRow{n}"),
            "ammo": s(f"AMMORow{n}"),
            "rof": s(f"ROFRow{n}"),
            "notes": s(f"NOTESRow{n}"),
            "mag": "",
            "skill": "",
        }

    # "Death Save" on the PDF is the final value; store the difference from BODY as a penalty.
    if f.get("Death Save"):
        sheet["death_save_penalty"] = max(0, sheet["stats"]["BODY"] - _as_int(f.get("Death Save")))

    # The paper sheet's layout (fixed lifepath boxes, friend / love affair / enemy rows) is the
    # pre-v2 schema; build that and let migrate_sheet turn it into prompt lists and tagged people.
    sheet["schema"] = 1
    sheet["lifepath"] = {key: s(name) for key, name in LIFEPATH_PDF.items()}
    sheet["friends"] = [s(f"Friend {i}") for i in range(1, 4)]
    sheet["love_affairs"] = [s(f"Love Affair {i}") for i in range(1, 4)]
    sheet["enemies"] = [
        {"who": s(a), "cause": s(b), "throw_at_you": s(c), "whats_gonna_happen": s(d)} for a, b, c, d in ENEMY_PDF
    ]
    sheet["gear"] = [{"name": s(f"Gear {i}"), "qty": "", "notes": s(f"Gear Notes {i}")} for i in range(1, rules.GEAR_ROWS + 1)]

    for key, (box, slots) in CYBERWARE_PDF.items():
        sec = sheet["cyberware"][key]
        if box:
            sec["installed"] = _checked(f.get(box))
        sec["slots"] = [{"name": s(a), "data": s(b), "hl": 0} for a, b in slots]

    characters.migrate_sheet(sheet)
    return characters.initialise_derived_fields(sheet)


def import_pdf(data: bytes) -> dict:
    return sheet_from_fields(read_fields(data))
