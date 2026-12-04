"""Import the official R. Talsorian character sheet (RTG-CPR-CharacterSheet-Fillable.pdf).

Two kinds of upload work:

- **Fillable** copies: the AcroForm field values are read directly.
- **Flattened** copies (printed / "saved as PDF", so the values are plain text): every text
  fragment is placed into the form field whose box it falls in, using the blank sheet's field
  rectangles (``sheet_layout.json``, built by ``scripts/build_sheet_layout.py``). The print may be
  rotated, scaled and shifted, so we first search for the transform that lands the most fragments
  inside field boxes.

Field names in that PDF are inconsistent (e.g. ``LVLPilor Air Vehicle x2 REF``, custom skill
levels named ``LVL``, ``LVL_2`` ...), so the mapping is spelled out by hand. Skill totals and the
STAT copies in each skill row aren't stored (we recompute them) but they are used as a check:
when they disagree with what we read, that value is reported as *uncertain*.

``import_pdf`` returns the sheet plus the list of uncertain sheet paths, which the client outlines
for the player to check.
"""

from __future__ import annotations

import io
import json
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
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


@dataclass
class FormValues:
    """Field values read from either kind of PDF."""

    fields: dict[str, str]
    flat: bool = False
    # field names whose text is a guess (copies disagreed, words re-split, ...)
    shaky: set[str] = field(default_factory=set)
    # skill level field name -> the BASE total printed in that skill's row
    totals: dict[str, str] = field(default_factory=dict)


@dataclass
class ImportResult:
    sheet: dict
    uncertain: list[str]
    flat: bool
    values_read: int


LAYOUT = json.loads(Path(__file__).with_name("sheet_layout.json").read_text())
_NAME_COUNT = Counter(f["name"] for f in LAYOUT["fields"])


def _total_widgets() -> dict[str, int]:
    """Skill level field -> index (into LAYOUT fields) of the Total box on the same row."""
    out = {}
    widgets = LAYOUT["fields"]
    for lvl in SKILL_FIELDS.values():
        lw = next((w for w in widgets if w["name"] == lvl), None)
        if not lw:
            continue
        cy = (lw["rect"][1] + lw["rect"][3]) / 2
        best = None
        for i, w in enumerate(widgets):
            if w["page"] != lw["page"] or not w["name"].endswith(" Total"):
                continue
            x0, y0, x1, y1 = w["rect"]
            if y0 - 2 <= cy <= y1 + 2 and x0 >= lw["rect"][2] - 1:
                if best is None or x0 < widgets[best]["rect"][0]:
                    best = i
        if best is not None:
            out[lvl] = best
    return out


SKILL_TOTALS = _total_widgets()
_CLEAN_INT = re.compile(r"\s*[-+]?\d+\s*")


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


def _open(data: bytes) -> PdfReader:
    try:
        return PdfReader(io.BytesIO(data))
    except Exception as e:  # pypdf raises a zoo of exception types on bad input
        raise PdfImportError(f"could not read PDF: {e}") from e


def read_fields(reader: PdfReader) -> dict[str, str]:
    """AcroForm values (empty dict for a flattened PDF)."""
    try:
        fields = reader.get_fields() or {}
    except Exception as e:
        raise PdfImportError(f"could not read PDF: {e}") from e
    out = {}
    for name, f in fields.items():
        v = f.get("/V")
        if v is None or str(v).strip() in ("", "/Off", "Off"):
            continue
        out[name] = str(v)
        # some copies of the sheet have doubled spaces in field names ("LVLWardrobe  Style COOL")
        out.setdefault(" ".join(name.split()), str(v))
    return out


def fillable_values(fields: dict[str, str]) -> FormValues:
    # The form's own skill totals are often stale (its calculation script never ran), so they're
    # no use as a check here; typed values are reliable anyway.
    return FormValues(fields)


# ---- flattened PDFs

_CELL = 20.0


class _PageGrid:
    """Field boxes of one sheet page, bucketed for fast point lookups."""

    def __init__(self, page: int):
        self.cells: dict[tuple[int, int], list[int]] = defaultdict(list)
        for i, w in enumerate(LAYOUT["fields"]):
            if w["page"] != page:
                continue
            x0, y0, x1, y1 = w["rect"]
            for gx in range(int(x0 // _CELL), int(x1 // _CELL) + 1):
                for gy in range(int(y0 // _CELL), int(y1 // _CELL) + 1):
                    self.cells[(gx, gy)].append(i)

    def hit(self, x: float, y: float, pad: float = 1.5) -> int | None:
        for i in self.cells.get((int(x // _CELL), int(y // _CELL)), ()):
            x0, y0, x1, y1 = LAYOUT["fields"][i]["rect"]
            if x0 - pad <= x <= x1 + pad and y0 - pad <= y <= y1 + pad:
                return i
        return None


def _fragments(page) -> list[tuple[float, float, str]]:
    """Text fragments with their origin in page space."""
    out = []

    def visit(text, cm, tm, _font, _size):
        if text and text.strip():
            x = cm[0] * tm[4] + cm[2] * tm[5] + cm[4]
            y = cm[1] * tm[4] + cm[3] * tm[5] + cm[5]
            out.append((x, y, text.strip()))

    try:
        page.extract_text(visitor_text=visit)
    except Exception:  # a broken content stream shouldn't sink the whole import
        pass
    return out


@dataclass
class _Transform:
    """Maps a point on the printed page back onto the blank sheet page (W x H)."""

    rot: int
    scale: float
    tx: float
    ty: float
    W: float
    H: float

    def __call__(self, x: float, y: float) -> tuple[float, float]:
        rx, ry = (x - self.tx) / self.scale, (y - self.ty) / self.scale
        if self.rot == 0:
            return rx, ry
        if self.rot == 90:
            return ry, self.H - rx
        if self.rot == 180:
            return self.W - rx, self.H - ry
        return self.W - ry, rx


def _fit(frags, grid: _PageGrid, W: float, H: float, PW: float, PH: float) -> tuple[int, _Transform]:
    """Find the rotation / scale / offset that puts the most fragments inside field boxes."""

    def score(t: _Transform) -> int:
        return sum(1 for x, y, _ in frags if grid.hit(*t(x, y)) is not None)

    best: tuple[int, _Transform] | None = None
    for rot in (0, 90, 180, 270):
        RW, RH = (W, H) if rot in (0, 180) else (H, W)
        fit = min(PW / RW, PH / RH)
        for k in (0.80, 0.84, 0.88, 0.90, 0.92, 0.94, 0.96, 0.98, 1.0, 1.02):
            sc = fit * k
            cx, cy = (PW - RW * sc) / 2, (PH - RH * sc) / 2
            for dx in range(-40, 41, 8):
                for dy in range(-40, 41, 8):
                    t = _Transform(rot, sc, cx + dx, cy + dy, W, H)
                    n = score(t)
                    if best is None or n > best[0]:
                        best = (n, t)
    assert best is not None
    for _ in range(2):  # refine
        n0, t0 = best
        for ds in (-0.01, -0.005, 0.0, 0.005, 0.01):
            for dx in range(-6, 7):
                for dy in range(-6, 7):
                    t = _Transform(t0.rot, t0.scale + ds, t0.tx + dx, t0.ty + dy, W, H)
                    n = score(t)
                    if n > best[0]:
                        best = (n, t)
    return best


_CAMEL = re.compile(r"(?<=[a-z])(?=[A-Z])")


def flat_values(reader: PdfReader) -> FormValues:
    widgets: dict[int, list[tuple[float, float, str]]] = defaultdict(list)
    shaky_widgets: set[int] = set()
    prev: _Transform | None = None
    total = hits = 0
    for pi, page in enumerate(reader.pages[: len(LAYOUT["pages"])]):
        frags = _fragments(page)
        if not frags:
            continue
        grid = _PageGrid(pi)
        W, H = LAYOUT["pages"][pi]["w"], LAYOUT["pages"][pi]["h"]
        box = [float(v) for v in page.mediabox]
        n, t = _fit(frags, grid, W, H, box[2] - box[0], box[3] - box[1])
        # a nearly empty page can't pin the transform down: reuse the previous page's
        if prev and len(frags) < 25 and prev.W == W and prev.H == H:
            t = prev
            n = sum(1 for x, y, _ in frags if grid.hit(*t(x, y)) is not None)
        prev = t
        total += len(frags)
        hits += n
        for x, y, text in frags:
            bx, by = t(x, y)
            i = grid.hit(bx, by)
            if i is not None:
                widgets[i].append((by, bx, text))
    if not total:
        raise PdfImportError(
            "this PDF has no form fields and no text (a scan or photo?) — fill the sheet in by hand"
        )
    if hits < 20 or hits / total < 0.5:
        raise PdfImportError(
            "couldn't line this PDF up with the official RTG character sheet — is it a different sheet? "
            "Fill it in by hand instead"
        )

    by_name: dict[str, list[str]] = defaultdict(list)
    shaky: set[str] = set()
    widget_text: dict[int, str] = {}
    for i, parts in widgets.items():
        # reading order: top to bottom, then left to right; a new line when the baseline moves
        parts.sort(key=lambda p: (-round(p[0] / 3), p[1]))
        lines: list[list[str]] = []
        last_y = None
        for y, _x, text in parts:
            if last_y is None or abs(y - last_y) > 4:
                lines.append([])
            lines[-1].append(text)
            last_y = y
        x0, y0, x1, y1 = LAYOUT["fields"][i]["rect"]
        # single-line boxes: text that wrapped is still one value
        text = ("\n" if y1 - y0 > 18 else " ").join(" ".join(line) for line in lines)
        # some PDF writers (macOS) drop the spaces between words
        if " " not in text and len(text) > 10 and _CAMEL.search(text):
            text = _CAMEL.sub(" ", text)
            shaky_widgets.add(i)
        widget_text[i] = text
        name = LAYOUT["fields"][i]["name"]
        by_name[name].append(text)
        if i in shaky_widgets:
            shaky.add(name)

    fields = {}
    for name, texts in by_name.items():
        common = Counter(texts).most_common()
        fields[name] = common[0][0]
        if len(common) > 1:  # e.g. the STAT copies in skill rows disagree
            shaky.add(name)
    totals = {lvl: widget_text[i] for lvl, i in SKILL_TOTALS.items() if i in widget_text}
    return FormValues(fields, flat=True, shaky=shaky, totals=totals)


def _checked(v: Any) -> bool:
    return v not in (None, "", "/Off", "Off")


def sheet_from_fields(values: FormValues | dict[str, Any]) -> tuple[dict, list[str]]:
    """Build a full sheet document from PDF values (missing fields -> blank defaults).

    Returns the sheet and the sheet paths whose values are uncertain.
    """
    if not isinstance(values, FormValues):
        values = FormValues({k: str(v) for k, v in values.items()})
    f = values.fields
    sheet = characters.blank_sheet()
    used: set[str] = set()
    uncertain: list[str] = []

    def flag(path: str) -> None:
        if path not in uncertain:
            uncertain.append(path)

    def s(name: str, path: str | None = None) -> str:
        used.add(name)
        v = (f.get(name) or "").strip()
        if v and path and name in values.shaky:
            flag(path)
        return v

    def n(name: str, path: str | None = None) -> int:
        """Lenient number ("8/10" -> 8); anything that isn't a plain integer is uncertain."""
        used.add(name)
        raw = f.get(name)
        if raw not in (None, "") and path and (not _CLEAN_INT.fullmatch(str(raw)) or name in values.shaky):
            flag(path)
        return _as_int(raw)

    for key, name in SCALAR_FIELDS.items():
        sheet[key] = s(name, key)
    for path, name in INT_FIELDS.items():
        characters.set_path(sheet, path, n(name, path))

    for stat in rules.STATS:
        sheet["stats"][stat] = n(stat, f"stats.{stat}")
    # The sheet has separate MAX boxes for LUCK and EMP; the MAX is the real STAT.
    if f.get("LUCK MAX"):
        sheet["stats"]["LUCK"] = n("LUCK MAX", "stats.LUCK")
    if f.get("EMP MAX"):
        sheet["stats"]["EMP"] = n("EMP MAX", "stats.EMP")
    used.update(("LUCK MAX", "EMP MAX"))

    for key, name in SKILL_FIELDS.items():
        lvl = n(name, f"skills.{key}")
        sheet["skills"][key] = lvl
        total = values.totals.get(name)
        if total not in (None, "") and _CLEAN_INT.fullmatch(total) and (lvl or int(total)):
            stat = rules.SKILLS_BY_KEY[key]["stat"]
            if int(total) != sheet["stats"][stat] + lvl:
                flag(f"skills.{key}")
    for key, rows in MULTI_SKILL_FIELDS.items():
        entries = []
        for i, (name_field, lvl_field) in enumerate(rows):
            nm = name_field[1:] if name_field.startswith("=") else s(name_field)
            entries.append({"name": nm, "level": n(lvl_field, f"multi_skills.{key}.{i}.level")})
        sheet["multi_skills"][key] = entries

    for loc, sp_f, pen_f, name_f in (
        ("head", "SPHead", "PENALTYHead", "Head Armor"),
        ("body", "SPBody", "PENALTYBody", "Body Armor"),
        ("shield", "SPShield", "PENALTYShield", "Shield"),
    ):
        sheet["armor"][loc] = {
            "name": s(name_f, f"armor.{loc}.sp"),
            "sp": n(sp_f, f"armor.{loc}.sp"),
            "penalty": n(pen_f),
        }

    for i in range(rules.WEAPON_ROWS):
        k = i + 1
        p = f"weapons.{i}.name"
        sheet["weapons"][i] = {
            "name": s(f"WEAPONRow{k}", p),
            "dmg": s(f"DMGRow{k}", p),
            "ammo": s(f"AMMORow{k}", p),
            "rof": s(f"ROFRow{k}", p),
            "notes": s(f"NOTESRow{k}", p),
            "mag": "",
            "skill": "",
        }

    # "Death Save" on the PDF is the final value; store the difference from BODY as a penalty.
    if f.get("Death Save"):
        sheet["death_save_penalty"] = max(0, sheet["stats"]["BODY"] - n("Death Save"))
    used.add("Death Save")

    # The paper sheet's layout (fixed lifepath boxes, friend / love affair / enemy rows) is the
    # pre-v2 schema; build that and let migrate_sheet turn it into prompt lists and tagged people.
    sheet["schema"] = 1
    keys = [k for k, _ in rules.LIFEPATH_FIELDS]
    sheet["lifepath"] = {key: s(name, f"lifepath.{keys.index(key)}.answer") for key, name in LIFEPATH_PDF.items()}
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
            used.add(box)
        sec["slots"] = [
            {"name": s(a, f"cyberware.{key}.slots.{i}.name"), "data": s(b, f"cyberware.{key}.slots.{i}.name"), "hl": 0}
            for i, (a, b) in enumerate(slots)
        ]

    characters.migrate_sheet(sheet)

    for person in sheet["people"]:
        person["name"] = " ".join(person["name"].split())

    if values.flat:
        # Free text on a printed sheet often runs past its box into the next one: have a human
        # look at all of it. Short identity fields and numbers have their own checks.
        for key in SCALAR_FIELDS:
            if sheet[key] and key not in ("handle", "role", "role_ability"):
                flag(key)
        for i, row in enumerate(sheet["lifepath"]):
            if row["answer"]:
                flag(f"lifepath.{i}.answer")
        for i, person in enumerate(sheet["people"]):
            flag(f"people.{i}.name")
        for i, g in enumerate(sheet["gear"]):
            if g["name"] or g["notes"]:
                flag(f"gear.{i}.name")

    # Anything else someone typed into a text box we don't map (custom prompts, notes in odd
    # places) becomes a lifepath row so it isn't lost. Numbers there are just the sheet's totals.
    for name, raw in f.items():
        v = str(raw).strip()
        if name in used or " ".join(name.split()) in used or not v or _CLEAN_INT.fullmatch(v):
            continue
        if name.endswith("Total") or name in rules.STATS or name in IGNORED_TEXT:
            continue
        if any(name == " ".join(u.split()) for u in used):
            continue
        sheet["lifepath"].append({"prompt": name, "answer": v})
        flag(f"lifepath.{len(sheet['lifepath']) - 1}.answer")

    sheet = characters.initialise_derived_fields(sheet)

    # Sanity checks that catch misreads in either kind of PDF.
    st = sheet["stats"]
    hp_max = rules.hit_points(st["BODY"], st["WILL"])
    for k in rules.STATS:
        if not 0 < st[k] <= 10:
            flag(f"stats.{k}")
    if sheet["hp_current"] > hp_max:
        flag("hp_current")
    hum = sheet["humanity"]
    if st["EMP"] and (hum["max"] > st["EMP"] * 10 or (hum["max"] and hum["max"] < st["EMP"] * 10 - 40)):
        flag("humanity.max")
    if hum["current"] > max(hum["max"], st["EMP"] * 10):
        flag("humanity.current")
    if sheet["luck_current"] > st["LUCK"]:
        flag("luck_current")
    for key, lvl in sheet["skills"].items():
        if lvl > 10:
            flag(f"skills.{key}")
    return sheet, uncertain


# Text boxes that hold things we deliberately don't store (derived values, copies, labels).
IGNORED_TEXT = {"Death Save", "Seriously Wounded", "Max HP", "HP Max", "Name", "Player"}


def import_pdf(data: bytes) -> ImportResult:
    reader = _open(data)
    fields = read_fields(reader)
    values = fillable_values(fields) if fields else flat_values(reader)
    sheet, uncertain = sheet_from_fields(values)
    return ImportResult(sheet, uncertain, values.flat, len(values.fields))
