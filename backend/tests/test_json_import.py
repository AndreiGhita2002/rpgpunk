def _new(client) -> str:
    return client.post("/api/characters").json["id"]


def test_json_import_replaces_given_sections(make_player):
    p = make_player()
    cid = _new(p)
    p.patch(f"/api/characters/{cid}", json={"changes": [{"path": "notes", "value": "keep me"}]})
    r = p.post(f"/api/characters/{cid}/import-json", json={
        "handle": "Roam", "role": "Fixer", "role_ability_rank": 4,
        "stats": {"INT": 8, "REF": 6, "DEX": 8, "TECH": 5, "COOL": 3, "WILL": 7, "LUCK": 6, "MOVE": 7, "BODY": 5, "EMP": 5},
        "skills": {"handgun": 2, "trading": 6},
        "weapons": [{"name": "Heavy Pistol", "dmg": "3", "rof": "2"}],
        "lifepath": [{"prompt": "Personality", "answer": "Stable, Serious, Showoff"},
                     {"prompt": "Languages", "answer": "German, Street Slang"}],
        "people": [{"tag": "ENEMY", "name": "Rival Fixers", "note": "trying to steal your clients"}],
        "image": "https://example.com/tracker.png",  # ignored: portraits are uploads
    })
    assert r.status_code == 200, r.json
    c = r.json
    assert c["handle"] == "Roam" and c["role_ability_rank"] == 4 and c["stats"]["DEX"] == 8
    # nested objects are filled from the blank sheet, rows get their missing fields
    assert c["skills"]["trading"] == 6 and c["skills"]["stealth"] == 0
    assert c["weapons"][0]["dmg"] == "3d6" and c["weapons"][0]["skill"] == "handgun" and c["weapons"][0]["notes"] == ""
    assert [l["prompt"] for l in c["lifepath"]] == ["Personality", "Languages"]
    assert c["people"][0]["tag"] == "ENEMY"
    assert c["notes"] == "keep me" and c["image"] is None
    # current HP / Humanity / Luck start full
    assert c["hp_current"] == c["derived"]["hp_max"] and c["humanity"]["current"] == 50 and c["luck_current"] == 6
    # one undoable edit
    c = p.post(f"/api/characters/{cid}/undo").json
    assert c["handle"] == "" and c["notes"] == "keep me" and c["stats"]["DEX"] == 0


def test_json_import_accepts_pdf_import_shape(make_player):
    p = make_player()
    cid = _new(p)
    r = p.post(f"/api/characters/{cid}/import-json", json={"sheet": {"handle": "Stern", "id": "nope", "owner_id": "x"}})
    assert r.status_code == 200, r.json
    assert r.json["handle"] == "Stern" and r.json["id"] == cid and r.json["owner_id"] != "x"


def test_json_import_rejects_bad_json(make_player):
    p = make_player()
    cid = _new(p)
    url = f"/api/characters/{cid}/import-json"
    for doc, msg in (
        ({"handel": "typo"}, "unknown keys handel"),
        ({"stats": {"INT": "eight"}}, "stats.INT"),
        ({"skills": {"hacking": 3}}, "unknown keys hacking"),
        ({"gear": {"name": "x"}}, "gear: expected a list"),
    ):
        r = p.post(url, json=doc)
        assert r.status_code == 400 and msg in r.json["error"], (doc, r.json)
    assert p.post(url, data="not json", content_type="application/json").status_code == 400
    assert p.get(f"/api/characters/{cid}").json["handle"] == ""


def test_json_import_permissions(dm, make_player):
    owner, other = make_player("A"), make_player("B")
    cid = _new(owner)
    assert other.post(f"/api/characters/{cid}/import-json", json={"handle": "x"}).status_code in (403, 404)
    assert owner.post(f"/api/characters/{cid}/import-json", json={"dm_notes": "x"}).status_code == 403
    assert dm.post(f"/api/characters/{cid}/import-json", json={"dm_notes": "secret"}).status_code == 200
