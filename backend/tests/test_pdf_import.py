import io
from pathlib import Path

import pytest
from pypdf import PdfReader, PdfWriter

REPO = Path(__file__).resolve().parents[2]
EXAMPLES = REPO / "example sheets"
SHEET = next(
    (p for p in (EXAMPLES / "RTG-CPR-CharacterSheet-Fillable.pdf", REPO / "RTG-CPR-CharacterSheet-Fillable.pdf") if p.exists()),
    EXAMPLES / "RTG-CPR-CharacterSheet-Fillable.pdf",
)
pytestmark = pytest.mark.skipif(not SHEET.exists(), reason="official fillable sheet PDF not present")


def _filled_pdf(values: dict, checkboxes: dict | None = None) -> bytes:
    w = PdfWriter(clone_from=PdfReader(str(SHEET)))
    for page in w.pages:
        w.update_page_form_field_values(page, values, auto_regenerate=False)
    for name, on in (checkboxes or {}).items():
        for page in w.pages:
            for a in page.get("/Annots") or []:
                a = a.get_object()
                if a.get("/T") == name:
                    from pypdf.generic import NameObject
                    a[NameObject("/V")] = NameObject("/Yes" if on else "/Off")
                    a[NameObject("/AS")] = NameObject("/Yes" if on else "/Off")
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def test_import_roundtrip(player):
    pdf = _filled_pdf({
        "Handle": "Silverhand", "Role": "Rockerboy", "Role Ability": "Charismatic Impact", "Role Ability Rank": "4",
        "INT": "7", "REF": "8", "BODY": "8", "WILL": "6", "EMP MAX": "6", "LUCK MAX": "5",
        "Handgun": "6", "LVLPilor Air Vehicle x2 REF": "2", "Concentration Level": "3",
        "Language 2": "Japanese", "LVL": "4", "Science 1": "Chemistry", "LVL_5": "1",
        "WEAPONRow1": "Malorian Arms 3516", "DMGRow1": "5d6", "SPBody": "11",
        "Gear 1": "Guitar", "Who 1": "Arasaka", "R Eye 1": "Kiroshi", "IC 1": "Grafted muscle",
    }, {"R Eye Box": True})
    cid = player.post("/api/characters").json["id"]
    r = player.post(f"/api/characters/{cid}/import-pdf",
                    data={"file": (io.BytesIO(pdf), "sheet.pdf")}, content_type="multipart/form-data")
    assert r.status_code == 200, r.json
    # stats left blank on the PDF are flagged for the player to fill in
    assert r.json["flat"] is False
    assert set(r.json["uncertain"]) == {"stats.DEX", "stats.TECH", "stats.COOL", "stats.MOVE"}
    c = r.json["sheet"]
    assert c["handle"] == "Silverhand" and c["role"] == "Rockerboy" and c["role_ability_rank"] == 4
    assert c["stats"]["REF"] == 8 and c["stats"]["EMP"] == 6 and c["stats"]["LUCK"] == 5
    assert c["skills"]["handgun"] == 6 and c["skills"]["pilot_air_vehicle"] == 2 and c["skills"]["concentration"] == 3
    assert c["multi_skills"]["language"][1] == {"name": "Japanese", "level": 4}
    assert c["multi_skills"]["language"][0]["name"] == "Streetslang"
    assert c["multi_skills"]["science"][0] == {"name": "Chemistry", "level": 1}
    assert c["weapons"][0]["name"] == "Malorian Arms 3516" and c["armor"]["body"]["sp"] == 11
    assert c["gear"][0]["name"] == "Guitar"
    assert {"tag": "ENEMY", "name": "Arasaka"}.items() <= next(p for p in c["people"] if p["tag"] == "ENEMY").items()
    assert isinstance(c["lifepath"], list) and c["lifepath"][0]["prompt"] == "Cultural Origins"
    assert c["cyberware"]["right_eye"]["installed"] is True and c["cyberware"]["right_eye"]["slots"][0]["name"] == "Kiroshi"
    assert c["cyberware"]["left_eye"]["installed"] is False
    assert c["cyberware"]["internal"]["slots"][0]["name"] == "Grafted muscle"
    # derived fields initialised from stats
    assert c["hp_current"] == c["derived"]["hp_max"] == 45 and c["humanity"]["max"] == 60
    # whole import is one undoable edit
    r = player.post(f"/api/characters/{cid}/undo").json
    assert r["handle"] == "" and r["stats"]["REF"] == 0


def test_rejects_non_form_pdf(player):
    cid = player.post("/api/characters").json["id"]
    w = PdfWriter(); w.add_blank_page(100, 100); buf = io.BytesIO(); w.write(buf)
    r = player.post(f"/api/characters/{cid}/import-pdf",
                    data={"file": (io.BytesIO(buf.getvalue()), "x.pdf")}, content_type="multipart/form-data")
    assert r.status_code == 400


JARED = EXAMPLES / "Jared Jamie.pdf"
GIN = EXAMPLES / "Gin Jenson (3).pdf"


@pytest.mark.skipif(not JARED.exists(), reason="example sheet not present")
def test_example_sheet_imports(player):
    cid = player.post("/api/characters").json["id"]
    r = player.post(f"/api/characters/{cid}/import-pdf",
                    data={"file": (io.BytesIO(JARED.read_bytes()), "jared.pdf")}, content_type="multipart/form-data")
    assert r.status_code == 200, r.json
    c = r.json["sheet"]
    assert r.json["uncertain"] == [] and c["review"] == []
    assert c["handle"].startswith("Jared") and c["role"] == "Media"
    assert c["stats"]["WILL"] == 9 and c["stats"]["EMP"] == 6
    assert any(l["answer"] == "High Fashion" for l in c["lifepath"])
    assert [p["tag"] for p in c["people"]] == ["ROMANCE", "ROMANCE"]


JACKALOPE = EXAMPLES / "Jackalope V1.pdf"


@pytest.mark.skipif(not GIN.exists(), reason="example sheet not present")
def test_flattened_sheet_is_read_from_its_text(player):
    """Gin was printed to PDF (no form fields, rotated onto Letter paper)."""
    cid = player.post("/api/characters").json["id"]
    r = player.post(f"/api/characters/{cid}/import-pdf",
                    data={"file": (io.BytesIO(GIN.read_bytes()), "gin.pdf")}, content_type="multipart/form-data")
    assert r.status_code == 200, r.json
    assert r.json["flat"] is True
    c = r.json["sheet"]
    assert c["handle"] == "Rat" and c["role"] == "Tech" and c["role_ability_rank"] == 4
    assert c["stats"] == {"INT": 8, "REF": 7, "DEX": 5, "TECH": 8, "COOL": 5, "WILL": 5, "LUCK": 6, "MOVE": 7, "BODY": 6, "EMP": 5}
    assert c["skills"]["stealth"] == 6 and c["skills"]["handgun"] == 5 and c["skills"]["cybertech"] == 5
    assert c["weapons"][0]["name"] == "Light Melee Weapon" and c["armor"]["body"]["sp"] == 11
    assert [x["name"] for x in c["cyberware"]["neural_link"]["slots"] if x["name"]] == ["Memory Chip", "Neuroport"]
    # free text and implausible numbers are flagged for review, and kept on the sheet until checked
    unc = r.json["uncertain"]
    assert "humanity.max" in unc and any(u.startswith("lifepath.") for u in unc)
    assert c["review"] == unc
    # editing a flagged value clears its flag; "looks right" clears the rest
    c = player.patch(f"/api/characters/{cid}", json={"changes": [{"path": "humanity.max", "value": 50}]}).json
    assert "humanity.max" not in c["review"] and c["review"]
    assert player.delete(f"/api/characters/{cid}/review").json["review"] == []


@pytest.mark.skipif(not JACKALOPE.exists(), reason="example sheet not present")
def test_flattened_quartz_sheet(player):
    """Jackalope was flattened by macOS (page /Rotate 270, spaces dropped between words)."""
    cid = player.post("/api/characters").json["id"]
    r = player.post(f"/api/characters/{cid}/import-pdf",
                    data={"file": (io.BytesIO(JACKALOPE.read_bytes()), "j.pdf")}, content_type="multipart/form-data")
    assert r.status_code == 200, r.json
    c = r.json["sheet"]
    assert c["handle"] == "Jackalope" and c["role"] == "Medtech"
    assert c["stats"]["BODY"] == 8 and c["stats"]["EMP"] == 8 and c["skills"]["paramedic"] == 6
    assert c["weapons"][0]["name"] == "Heavy Melee Weapon"  # re-split, so flagged
    assert "weapons.0.name" in r.json["uncertain"]
    assert [p["name"] for p in c["people"]] == ["Andrae Chenault", "Jorden"]
    # undoing the import drops its review flags too
    assert player.post(f"/api/characters/{cid}/undo").json["review"] == []
