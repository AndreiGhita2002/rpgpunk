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
    c = r.json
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
    c = r.json
    assert c["handle"].startswith("Jared") and c["role"] == "Media"
    assert c["stats"]["WILL"] == 9 and c["stats"]["EMP"] == 6
    assert any(l["answer"] == "High Fashion" for l in c["lifepath"])
    assert [p["tag"] for p in c["people"]] == ["ROMANCE", "ROMANCE"]


@pytest.mark.skipif(not GIN.exists(), reason="example sheet not present")
def test_flattened_example_gets_friendly_error(player):
    cid = player.post("/api/characters").json["id"]
    r = player.post(f"/api/characters/{cid}/import-pdf",
                    data={"file": (io.BytesIO(GIN.read_bytes()), "gin.pdf")}, content_type="multipart/form-data")
    assert r.status_code == 400 and "fill the sheet in by hand" in r.json["error"]
