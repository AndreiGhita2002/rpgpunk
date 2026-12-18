"""Cyberpunk RED rules data used by the character sheet.

Everything the frontend needs to render a sheet generically (stats, skills, roles, cyberware
slots) lives here and is served from ``GET /api/rules`` so the two sides never drift apart.
Formulas are from the core rulebook, "Required for Everyone: Derived Statistics".
"""

from __future__ import annotations

import math

STATS = ["INT", "REF", "DEX", "TECH", "COOL", "WILL", "LUCK", "MOVE", "BODY", "EMP"]

SKILL_CATEGORIES = [
    "Awareness",
    "Body",
    "Control",
    "Education",
    "Fighting",
    "Performance",
    "Ranged Weapon",
    "Social",
    "Technique",
]

# key, display name, linked STAT, category, x2 cost, basic (bold on the sheet: everyone starts at 2)
_SKILL_ROWS = [
    ("concentration", "Concentration", "WILL", "Awareness", False, True),
    ("conceal_reveal_object", "Conceal/Reveal Object", "INT", "Awareness", False, False),
    ("lip_reading", "Lip Reading", "INT", "Awareness", False, False),
    ("perception", "Perception", "INT", "Awareness", False, True),
    ("tracking", "Tracking", "INT", "Awareness", False, False),
    ("athletics", "Athletics", "DEX", "Body", False, True),
    ("contortionist", "Contortionist", "DEX", "Body", False, False),
    ("dance", "Dance", "DEX", "Body", False, False),
    ("endurance", "Endurance", "WILL", "Body", False, False),
    ("resist_torture_drugs", "Resist Torture/Drugs", "WILL", "Body", False, False),
    ("stealth", "Stealth", "DEX", "Body", False, True),
    ("drive_land_vehicle", "Drive Land Vehicle", "REF", "Control", False, False),
    ("pilot_air_vehicle", "Pilot Air Vehicle", "REF", "Control", True, False),
    ("pilot_sea_vehicle", "Pilot Sea Vehicle", "REF", "Control", False, False),
    ("riding", "Riding", "REF", "Control", False, False),
    ("accounting", "Accounting", "INT", "Education", False, False),
    ("animal_handling", "Animal Handling", "INT", "Education", False, False),
    ("bureaucracy", "Bureaucracy", "INT", "Education", False, False),
    ("business", "Business", "INT", "Education", False, False),
    ("composition", "Composition", "INT", "Education", False, False),
    ("criminology", "Criminology", "INT", "Education", False, False),
    ("cryptography", "Cryptography", "INT", "Education", False, False),
    ("deduction", "Deduction", "INT", "Education", False, False),
    ("education", "Education", "INT", "Education", False, True),
    ("gamble", "Gamble", "INT", "Education", False, False),
    ("library_search", "Library Search", "INT", "Education", False, False),
    ("tactics", "Tactics", "INT", "Education", False, False),
    ("wilderness_survival", "Wilderness Survival", "INT", "Education", False, False),
    ("brawling", "Brawling", "DEX", "Fighting", False, True),
    ("evasion", "Evasion", "DEX", "Fighting", False, True),
    ("martial_arts", "Martial Arts", "DEX", "Fighting", True, False),
    ("melee_weapon", "Melee Weapon", "DEX", "Fighting", False, False),
    ("acting", "Acting", "COOL", "Performance", False, False),
    ("archery", "Archery", "REF", "Ranged Weapon", False, False),
    ("autofire", "Autofire", "REF", "Ranged Weapon", True, False),
    ("handgun", "Handgun", "REF", "Ranged Weapon", False, False),
    ("heavy_weapons", "Heavy Weapons", "REF", "Ranged Weapon", True, False),
    ("shoulder_arms", "Shoulder Arms", "REF", "Ranged Weapon", False, False),
    ("bribery", "Bribery", "COOL", "Social", False, False),
    ("conversation", "Conversation", "EMP", "Social", False, True),
    ("human_perception", "Human Perception", "EMP", "Social", False, True),
    ("interrogation", "Interrogation", "COOL", "Social", False, False),
    ("persuasion", "Persuasion", "COOL", "Social", False, True),
    ("personal_grooming", "Personal Grooming", "COOL", "Social", False, False),
    ("streetwise", "Streetwise", "COOL", "Social", False, False),
    ("trading", "Trading", "COOL", "Social", False, False),
    ("wardrobe_style", "Wardrobe & Style", "COOL", "Social", False, False),
    ("air_vehicle_tech", "Air Vehicle Tech", "TECH", "Technique", False, False),
    ("basic_tech", "Basic Tech", "TECH", "Technique", False, False),
    ("cybertech", "Cybertech", "TECH", "Technique", False, False),
    ("demolitions", "Demolitions", "TECH", "Technique", True, False),
    ("electronics_security_tech", "Electronics/Security Tech", "TECH", "Technique", True, False),
    ("first_aid", "First Aid", "TECH", "Technique", False, True),
    ("forgery", "Forgery", "TECH", "Technique", False, False),
    ("land_vehicle_tech", "Land Vehicle Tech", "TECH", "Technique", False, False),
    ("paint_draw_sculpt", "Paint/Draw/Sculpt", "TECH", "Technique", False, False),
    ("paramedic", "Paramedic", "TECH", "Technique", True, False),
    ("photography_film", "Photography/Film", "TECH", "Technique", False, False),
    ("pick_lock", "Pick Lock", "TECH", "Technique", False, False),
    ("pick_pocket", "Pick Pocket", "TECH", "Technique", False, False),
    ("sea_vehicle_tech", "Sea Vehicle Tech", "TECH", "Technique", False, False),
    ("weaponstech", "Weaponstech", "TECH", "Technique", False, False),
]

SKILLS = [
    {"key": k, "name": n, "stat": s, "category": c, "x2": x2, "basic": b}
    for k, n, s, c, x2, b in _SKILL_ROWS
]
SKILLS_BY_KEY = {s["key"]: s for s in SKILLS}

# Skills that take a specialisation and can be taken several times (Language: Streetslang, ...).
# Stored on the sheet as lists of {"name", "level"}.
MULTI_SKILLS = [
    {"key": "language", "name": "Language", "stat": "INT", "category": "Education", "x2": False},
    {"key": "local_expert", "name": "Local Expert", "stat": "INT", "category": "Education", "x2": False},
    {"key": "science", "name": "Science", "stat": "INT", "category": "Education", "x2": False},
    {"key": "play_instrument", "name": "Play Instrument", "stat": "TECH", "category": "Performance", "x2": False},
]
MULTI_SKILLS_BY_KEY = {s["key"]: s for s in MULTI_SKILLS}

ROLES = [
    {"name": "Rockerboy", "ability": "Charismatic Impact"},
    {"name": "Solo", "ability": "Combat Awareness"},
    {"name": "Netrunner", "ability": "Interface"},
    {"name": "Tech", "ability": "Maker"},
    {"name": "Medtech", "ability": "Medicine"},
    {"name": "Media", "ability": "Credibility"},
    {"name": "Exec", "ability": "Teamwork"},
    {"name": "Lawman", "ability": "Backup"},
    {"name": "Fixer", "ability": "Operator"},
    {"name": "Nomad", "ability": "Moto"},
]

# Cyberware page. "foundational" sections have a checkbox for the base piece (e.g. the cybereye
# itself) and option slots; the rest are plain lists. Slot counts match the official sheet.
CYBERWARE_SECTIONS = [
    {"key": "cyberaudio", "name": "Cyberaudio Suite", "foundational": True, "slots": 3},
    {"key": "right_eye", "name": "Right Cybereye", "foundational": True, "slots": 3},
    {"key": "left_eye", "name": "Left Cybereye", "foundational": True, "slots": 3},
    {"key": "right_arm", "name": "Right Cyberarm", "foundational": True, "slots": 4},
    {"key": "left_arm", "name": "Left Cyberarm", "foundational": True, "slots": 4},
    {"key": "neural_link", "name": "Neural Link", "foundational": True, "slots": 5},
    {"key": "right_leg", "name": "Right Cyberleg", "foundational": True, "slots": 3},
    {"key": "left_leg", "name": "Left Cyberleg", "foundational": True, "slots": 3},
    {"key": "internal", "name": "Internal Cyberware", "foundational": False, "slots": 7},
    {"key": "external", "name": "External Cyberware", "foundational": False, "slots": 7},
    {"key": "fashionware", "name": "Fashionware", "foundational": False, "slots": 7},
    {"key": "borgware", "name": "Borgware", "foundational": False, "slots": 7},
]

ARMOR_LOCATIONS = ["head", "body", "shield"]

LIFEPATH_FIELDS = [
    ("cultural_origins", "Cultural Origins"),
    ("personality", "Personality"),
    ("clothing_style", "Clothing Style"),
    ("hairstyle", "Hairstyle"),
    ("value_most", "What Do You Value Most?"),
    ("feelings_about_people", "Feelings About People?"),
    ("most_valued_person", "Most Valued Person"),
    ("most_valued_possession", "Most Valued Possession"),
    ("family_background", "Family Background"),
    ("childhood_environment", "Childhood Environment"),
    ("family_crisis", "Family Crisis"),
    ("life_goals", "Life Goals"),
]

# Tags for the people list on the BIO tab (friends, enemies, love affairs on the paper sheet).
PEOPLE_TAGS = ["FRIEND", "ENEMY", "ROMANCE"]

WEAPON_ROWS = 6
GEAR_ROWS = 18


def book_prompts() -> list[str]:
    """The lifepath prompts printed on the official sheet ("load book prompts")."""
    return [name for _, name in LIFEPATH_FIELDS]


def hit_points(body: int, will: int) -> int:
    """10 + 5 * (BODY and WILL averaged, rounded up)."""
    return 10 + 5 * math.ceil((body + will) / 2)


def seriously_wounded_threshold(max_hp: int) -> int:
    return math.ceil(max_hp / 2)


def humanity_from_emp(emp: int) -> int:
    return emp * 10


def emp_from_humanity(humanity: int) -> int:
    """Current EMP drops by 1 for every full 10 Humanity lost."""
    return max(0, humanity // 10)


def as_public_dict() -> dict:
    return {
        "stats": STATS,
        "skill_categories": SKILL_CATEGORIES,
        "skills": SKILLS,
        "multi_skills": MULTI_SKILLS,
        "roles": ROLES,
        "cyberware_sections": CYBERWARE_SECTIONS,
        "armor_locations": ARMOR_LOCATIONS,
        "lifepath_fields": [{"key": k, "name": n} for k, n in LIFEPATH_FIELDS],
        "book_prompts": book_prompts(),
        "people_tags": PEOPLE_TAGS,
        "rows": {"weapons": WEAPON_ROWS, "gear": GEAR_ROWS},
        "combat": _combat_rules(),
    }


def _combat_rules() -> dict:
    from .combat import public_rules  # combat imports this module

    return public_rules()
