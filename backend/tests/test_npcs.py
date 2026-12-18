import pytest

from rpgpunk import npcs
from rpgpunk.characters import derived
from rpgpunk.combat import weapon_type
from rpgpunk.realtime import socketio
from test_combat import _setup, _sheet, rig  # noqa: F401 (fixture)


@pytest.mark.parametrize("t", npcs.all_book(), ids=lambda t: t["id"])
def test_book_npcs_build_and_their_weapons_resolve(t):
    c = npcs.sheet_from_template(t["sheet"], handle=t["name"], template_id=t["id"])
    d = derived(c)
    book = next(b for b in npcs.BOOK_NPCS if b["name"] == t["name"])
    assert d["hp_max"] == book["hp"] and c["hp_current"] == book["hp"]
    assert d["seriously_wounded_threshold"] == -(-book["hp"] // 2)
    skills, multi = npcs.parse_skills(book["skills"])
    assert c["npc"]["skills"] == list(skills)
    for key, base in skills.items():  # the card shows the book's skill bases
        assert d["skill_base"][key] == base, key
    for w in c["weapons"]:
        if w["name"]:
            assert weapon_type(w), w["name"]
    assert t["threat"] in npcs.THREATS


def test_book_details():
    by = {t["name"]: t["sheet"] for t in npcs.all_book()}
    assert derived({**by["Boosterganger"], "kind": "npc"})["hp_max"] == 20  # not the PC formula's 25
    assert by["Netrunner"]["role_ability"] == "Interface" and by["Netrunner"]["role_ability_rank"] == 4
    assert by["Outrider"]["multi_skills"]["local_expert"][0]["name"] == "Badlands"
    pyro = [w for w in by["Pyro"]["weapons"] if w["name"]]
    assert [weapon_type(w) for w in pyro] == ["flamethrower", "heavy_pistol", "heavy_melee", "incendiary_grenade", "flashbang"]
    assert pyro[3]["ammo"] == "1" and pyro[0]["ammo"] == "4"
    assert [weapon_type(w) for w in by["Cyberpsycho"]["weapons"] if w["name"]] == [
        "grenade_launcher", "heavy_smg", "very_heavy_melee", "heavy_melee"]
    assert by["Security Officer"]["npc"]["threat"] == "lieutenant" and by["Cyberpsycho"]["npc"]["threat"] == "boss"


def test_dm_spawns_npcs_from_the_box(dm, player, store):
    box = dm.get("/api/npc-templates").json
    assert [t["key"] for t in box["threats"]] == npcs.THREATS
    assert len([t for t in box["templates"] if t["source"] == "book"]) == 10
    bg = next(t for t in box["templates"] if t["name"] == "Boosterganger")
    assert bg["hp"] == 20 and bg["sp"] == {"head": 4, "body": 4} and bg["last_used"] is None
    a = dm.post("/api/npcs", json={"template_id": bg["id"]})
    b = dm.post("/api/npcs", json={"template_id": bg["id"]})
    assert a.status_code == b.status_code == 201
    assert (a.json["handle"], b.json["handle"]) == ("Boosterganger", "Boosterganger 2")
    assert a.json["npc"]["type"] == "Boosterganger" and a.json["npc"]["active"] and a.json["derived"]["hp_max"] == 20
    bg = next(t for t in dm.get("/api/npc-templates").json["templates"] if t["name"] == "Boosterganger")
    assert bg["uses"] == 2 and bg["last_used"]
    blank = dm.post("/api/npcs", json={}).json
    assert blank["handle"] == "New NPC" and blank["npc"]["skills"] == []
    assert len(dm.get("/api/npcs").json) == 3
    # in the tray, named after them
    names = {r["name"] for r in dm.get("/api/resources").json if r["type"] == "sheet"}
    assert {"Boosterganger", "Boosterganger 2", "New NPC"} <= names
    # summaries carry the card's at-a-glance bits
    s = next(c for c in dm.get("/api/characters").json if c["id"] == a.json["id"])
    assert s["npc"] == {"type": "Boosterganger", "threat": "mook", "active": True, "initiative": None}
    # players can't use the box, and see none of them
    assert player.get("/api/npc-templates").status_code == 403
    assert player.post("/api/npcs", json={}).status_code == 403
    assert player.get("/api/npcs").json == []
    assert player.get(f"/api/characters/{a.json['id']}").status_code == 403
    assert dm.post("/api/npcs", json={"template_id": "book:nope"}).status_code == 404


def test_saved_templates(dm, store):
    c = dm.post("/api/npcs", json={"template_id": "book:bodyguard"}).json
    _sheet(dm, c["id"], [{"path": "hp_current", "value": 3}, {"path": "npc.type", "value": "Arasaka Bodyguard"},
                         {"path": "npc.threat", "value": "lieutenant"}, {"path": "weapons.1.ammo", "value": "2"}])
    t = dm.post("/api/npc-templates", json={"character_id": c["id"]})
    assert t.status_code == 201 and t.json["source"] == "dm" and t.json["name"] == "Arasaka Bodyguard"
    assert t.json["threat"] == "lieutenant" and t.json["hp"] == 35
    new = dm.post("/api/npcs", json={"template_id": t.json["id"]}).json
    assert new["handle"] == "Arasaka Bodyguard" and new["hp_current"] == 35  # fresh: full HP, full magazine
    assert new["weapons"][1]["ammo"] == "8" and new["npc"]["template_id"] == t.json["id"]
    assert dm.patch(f"/api/npc-templates/{t.json['id']}", json={"name": "Corpo muscle"}).json["name"] == "Corpo muscle"
    assert dm.patch("/api/npc-templates/book:pyro", json={"name": "x"}).status_code == 404  # the book's stay
    assert dm.delete(f"/api/npc-templates/{t.json['id']}").status_code == 200
    assert not [x for x in dm.get("/api/npc-templates").json["templates"] if x["source"] == "dm"]
    assert dm.get(f"/api/characters/{new['id']}").status_code == 200  # NPCs made from it stay


def test_hirelings(app, dm, player, make_player, store, rig):
    c, pc_tok, ganger, ganger_tok = _setup(dm, player, store)
    me = player.get("/api/me").json
    other = make_player("Rook", "#87d7ff")
    bg = dm.post("/api/npcs", json={"template_id": "book:bodyguard"}).json
    tok = dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": bg["id"]}, "x": 32, "y": 0}).json

    def bar(client):
        el = next(e for e in client.get("/api/board").json["elements"] if e["id"] == tok["id"])
        return el["token"]["hp"]

    assert bar(dm)["max"] == 35 and bar(player) is None and bar(other) is None
    assert player.patch(f"/api/characters/{bg['id']}", json={"path": "hp_current", "value": 30}).status_code == 403

    watcher = socketio.test_client(app, flask_test_client=player)
    watcher.get_received()
    assert dm.patch(f"/api/npcs/{bg['id']}/owner", json={"owner_id": "nope"}).status_code == 400
    r = dm.patch(f"/api/npcs/{bg['id']}/owner", json={"owner_id": me["id"]})
    assert r.status_code == 200 and r.json["owner_id"] == me["id"]
    # the owner's copy of the token (with its bar) comes after the players' one
    els = [a["args"][0] for a in watcher.get_received() if a["name"] == "board:element" and a["args"][0]["id"] == tok["id"]]
    assert els and els[-1]["token"]["hp"]["max"] == 35

    assert bar(player)["max"] == 35 and bar(other) is None
    assert [n["id"] for n in player.get("/api/npcs").json] == [bg["id"]]
    assert other.get("/api/npcs").json == []
    # the owner edits it, moves its token and shoots with it; the DM-only bits stay DM-only
    _sheet(player, bg["id"], [{"path": "npc.initiative", "value": 14}, {"path": "hp_current", "value": 30}])
    assert player.patch(f"/api/characters/{bg['id']}", json={"path": "dm_notes", "value": "x"}).status_code == 403
    assert player.patch(f"/api/board/elements/{tok['id']}", json={"x": 160, "y": 0}).status_code == 200
    assert other.patch(f"/api/board/elements/{tok['id']}", json={"x": 96, "y": 0}).status_code == 403
    assert player.patch(f"/api/npcs/{bg['id']}/owner", json={"owner_id": None}).status_code == 403
    aim = player.post("/api/combat/aim", json={"character_id": bg["id"], "weapon": 1, "from_element": tok["id"],
                                               "target": {"element_id": ganger_tok["id"]}})
    assert aim.status_code == 200, aim.json
    assert aim.json["can_fire"] and aim.json["handle"] == "Bodyguard"
    rig.extend([9, 6, 6, 6, 3])  # 10 + 9 = 19 vs DV 15 (5 squares = 10 m); 4d6 = 21 (crit: two 6s)
    hit = player.post("/api/combat/confirm")
    assert hit.status_code == 201, hit.json
    assert hit.json["attack"]["hit"]
    assert dm.get(f"/api/characters/{ganger['id']}").json["hp_current"] < 35
    assert player.get(f"/api/characters/{bg['id']}").json["weapons"][1]["ammo"] == "7"
    assert other.post("/api/combat/aim", json={"character_id": bg["id"], "weapon": 1, "from_element": tok["id"],
                                               "target": {"element_id": ganger_tok["id"]}}).status_code == 403
    # retired: off the list for the DM's quick glance, still theirs
    _sheet(dm, bg["id"], [{"path": "npc.active", "value": False}])
    assert player.get("/api/npcs").json[0]["npc"]["active"] is False
    # taken back
    dm.patch(f"/api/npcs/{bg['id']}/owner", json={"owner_id": None})
    assert player.get("/api/npcs").json == [] and bar(player) is None


def test_hp_bars_setting(app, dm, player, make_player, store):
    """'owners' (default): the DM and each token's player; 'everyone': every bar to every player."""
    c, pc_tok, ganger, ganger_tok = _setup(dm, player, store)
    other = make_player("Rook", "#87d7ff")
    watcher = socketio.test_client(app, flask_test_client=other)

    def hp(client, tok):
        return next(e for e in client.get("/api/board").json["elements"] if e["id"] == tok["id"])["token"]["hp"]

    assert dm.get("/api/board").json["settings"]["hp_bars"] == "owners"
    assert hp(dm, pc_tok) and hp(dm, ganger_tok)
    assert hp(player, pc_tok) and hp(player, ganger_tok) is None  # their own PC only
    assert hp(other, pc_tok) is None and hp(other, ganger_tok) is None
    assert next(e for e in other.get("/api/board").json["elements"] if e["id"] == pc_tok["id"])["token"]["move"] is not None  # PCs' MOVE stays public

    assert player.patch("/api/board/settings", json={"hp_bars": "everyone"}).status_code == 403
    assert dm.patch("/api/board/settings", json={"hp_bars": "nobody"}).status_code == 400
    assert dm.patch("/api/board/settings", json={"hp_bars": "everyone"}).json["hp_bars"] == "everyone"
    assert hp(other, pc_tok)["max"] > 0 and hp(other, ganger_tok)["current"] == 35
    assert next(e for e in other.get("/api/board").json["elements"] if e["id"] == ganger_tok["id"])["token"]["move"] is None

    watcher.get_received()
    _sheet(dm, ganger["id"], [{"path": "hp_current", "value": 20}])
    els = [m["args"][0] for m in watcher.get_received() if m["name"] == "board:element"]
    assert els and els[-1]["token"]["hp"]["current"] == 20  # live updates carry it too

    dm.patch("/api/board/settings", json={"hp_bars": "owners"})
    watcher.get_received()
    _sheet(dm, c["id"], [{"path": "hp_current", "value": 5}])
    els = [m["args"][0] for m in watcher.get_received() if m["name"] == "board:element"]
    assert els and all(e["token"]["hp"] is None for e in els)


def test_weapon_sounds_setting(dm, player):
    assert dm.get("/api/board").json["settings"]["weapon_sounds"] is True
    assert player.patch("/api/board/settings", json={"weapon_sounds": False}).status_code == 403
    assert dm.patch("/api/board/settings", json={"weapon_sounds": False}).json["weapon_sounds"] is False
    assert player.get("/api/board").json["settings"]["weapon_sounds"] is False
    assert dm.patch("/api/board/settings", json={"cover_penalty": 2}).json["weapon_sounds"] is False
