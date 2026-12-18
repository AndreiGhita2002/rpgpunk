import itertools

import pytest

from rpgpunk import combat, dice
from rpgpunk.realtime import socketio

LIVE_WEAPONS = {  # every weapon on the campaign's sheets (2026-12-18)
    "Light Melee Weapon": "light_melee", "SMG": "smg", "Assault Rifle": "assault_rifle", "Heavy Pistol": "heavy_pistol",
    "Shrieker": "shrieker", "Combat Knife": "light_melee", "Smoke grenade": "smoke", "Flashbang": "flashbang",
    "Heavy Melee Weapon": "heavy_melee", "Medium Pistol": "medium_pistol",
}


@pytest.mark.parametrize("name,key", LIVE_WEAPONS.items())
def test_live_weapons_resolve(name, key):
    assert combat.weapon_type({"name": name}) == key


def test_book_types_resolve_and_explicit_type_wins():
    for name, key in {"Very Heavy Pistol": "very_heavy_pistol", "Heavy SMG": "heavy_smg", "Sniper Rifle": "sniper_rifle",
                      "Shotgun": "shotgun", "Crossbow": "bow", "Grenade Launcher": "grenade_launcher",
                      "Rocket Launcher": "rocket_launcher", "Grenade": "grenade", "Teargas grenade": "teargas",
                      "Baseball Bat": "medium_melee", "Chainsaw": "very_heavy_melee"}.items():
        assert combat.weapon_type({"name": name}) == key, name
    assert combat.weapon_type({"name": "Mr. Pointy", "type": "sniper_rifle"}) == "sniper_rifle"
    assert combat.weapon_type({"name": "Mr. Pointy"}) is None


def test_range_tables():
    pistol, ar = combat.WEAPON_TYPES["heavy_pistol"], combat.WEAPON_TYPES["assault_rifle"]
    assert [combat.range_dv(pistol, m) for m in (0, 6, 7, 12, 13, 25, 26, 50, 100, 200, 201)] == [13, 13, 15, 15, 20, 20, 25, 25, 30, 30, None]
    assert combat.range_dv(ar, 30) == 13 and combat.range_dv(ar, 14, autofire=True) == 17 and combat.range_dv(ar, 120, autofire=True) is None
    assert combat.range_dv(combat.WEAPON_TYPES["grenade"], 24) == 15 and combat.range_dv(combat.WEAPON_TYPES["grenade"], 26) is None


def test_odds():
    assert combat.p_beats(14, 15) == pytest.approx(0.9)  # needs 2+ on the d10
    assert combat.p_beats(0, 30) == pytest.approx(0)
    assert 0 < combat.p_beats(10, 15, 12) < combat.p_beats(10, 15)  # a dodge only makes it harder
    assert combat.p_beats(10, None, 10) == pytest.approx(combat.p_beats(10, None, 10))


@pytest.fixture
def rig():
    """Feed dice._d: each test says what the dice come up."""
    seq = []
    orig = dice._d

    def fake(sides):
        return seq.pop(0) if seq else orig(sides)

    dice._d = fake
    yield seq
    dice._d = orig


def _sheet(client, cid, changes):
    r = client.patch(f"/api/characters/{cid}", json={"changes": changes})
    assert r.status_code == 200, r.json


def _setup(dm, player, store):
    """V (player) with a Heavy Pistol and a knife at (0, 0); a Ganger NPC token 10 squares east."""
    me = player.get("/api/me").json
    c = player.post("/api/characters", json={"handle": "Nyx"}).json
    _sheet(player, c["id"], [
        {"path": "stats.REF", "value": 8}, {"path": "stats.DEX", "value": 6}, {"path": "stats.BODY", "value": 6},
        {"path": "stats.WILL", "value": 6}, {"path": "skills.handgun", "value": 6}, {"path": "skills.melee_weapon", "value": 4},
        {"path": "skills.athletics", "value": 2},
        {"path": "weapons.0", "value": {"name": "Heavy Pistol", "dmg": "3d6", "ammo": "8", "mag": "8", "rof": "2", "skill": "handgun", "notes": ""}},
        {"path": "weapons.1", "value": {"name": "Combat Knife", "dmg": "1d6", "ammo": "", "mag": "", "rof": "2", "skill": "melee_weapon", "notes": ""}},
        {"path": "weapons.2", "value": {"name": "Grenade", "dmg": "6d6", "ammo": "2", "mag": "", "rof": "1", "skill": "athletics", "notes": ""}},
    ])
    player.post("/api/me/finish-character", json={})
    (pc_tok,) = [e for e in dm.get("/api/board").json["elements"] if (e.get("token") or {}).get("user_id") == me["id"]]
    dm.patch(f"/api/board/elements/{pc_tok['id']}", json={"x": 0, "y": 0})
    npc = dm.post("/api/characters", json={"kind": "npc", "handle": "Ganger"}).json
    _sheet(dm, npc["id"], [
        {"path": "stats.BODY", "value": 6}, {"path": "stats.WILL", "value": 4}, {"path": "stats.REF", "value": 5},
        {"path": "stats.DEX", "value": 5}, {"path": "skills.evasion", "value": 2}, {"path": "hp_current", "value": 35},
        {"path": "armor.body", "value": {"name": "Kevlar", "sp": 7, "sp_current": 7, "penalty": 0}},
    ])
    tok = dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": npc["id"]}, "x": 320, "y": 0}).json
    return c, pc_tok, npc, tok


def test_shoot_preview_is_shared_then_hits_and_dm_can_undo(app, dm, player, make_player, store, rig):
    c, pc_tok, npc, tok = _setup(dm, player, store)
    other = make_player("Rook", "#87d7ff")
    watcher = socketio.test_client(app, flask_test_client=other)
    watcher.get_received()

    aim = {"character_id": c["id"], "weapon": 0, "from_element": pc_tok["id"], "target": {"element_id": tok["id"]}}
    p = player.post("/api/combat/aim", json=aim).json
    # 10 squares = 20 m: pistol DV 20; REF 8 + Handgun 6 = 14; the ganger (REF 5) can't dodge
    assert (p["squares"], p["metres"], p["dv"], p["base"]) == (10, 20, 20, 14)
    assert p["chance"] == pytest.approx(combat.p_beats(14, 20)) and p["can_fire"]
    assert p["damage"] == {"expr": "3d6", "min": 3, "max": 18} and p["allowed"] == {"aimed": True, "autofire": False}
    got = [e for e in watcher.get_received() if e["name"] == "combat:aim"]
    assert got and got[-1]["args"][0]["id"] == p["id"]
    assert [x["id"] for x in other.get("/api/combat/pending").json] == [p["id"]]

    aimed = player.post("/api/combat/aim", json={**aim, "aimed": True}).json
    assert aimed["base"] == 6 and aimed["aimed"] and aimed["chance"] < p["chance"]
    assert other.post("/api/combat/confirm").status_code == 409  # only the shooter confirms their own

    rig.extend([9, 6, 6, 3])  # attack d10 9, then 3d6: 6 6 3
    player.post("/api/combat/aim", json=aim)
    msg = player.post("/api/combat/confirm").json
    a = msg["attack"]
    assert msg["type"] == "attack" and a["attack"]["total"] == 23 and a["hit"]  # 14 + 9
    # 3d6 = 6+6+3 = 15, two 6s: critical injury; SP 7 -> 8 through, +5 -> 13 HP
    (t,) = a["targets"]
    assert t["hit"] == {"loc": "body", "sp": 7, "effective_sp": 7, "through": 8, "hp_loss": 13, "ablate": 1, "crit": True, "doubled": False}
    g = dm.get(f"/api/characters/{npc['id']}").json
    assert g["hp_current"] == 22 and g["armor"]["body"]["sp_current"] == 6
    assert player.get(f"/api/characters/{c['id']}").json["weapons"][0]["ammo"] == "7"
    assert other.get("/api/combat/pending").json == []
    assert any(e["name"] == "combat:cleared" for e in watcher.get_received())

    assert player.post(f"/api/combat/{msg['id']}/undo").status_code == 403
    _sheet(dm, npc["id"], [{"path": "hp_current", "value": 20}])  # someone else's damage since: kept
    undone = dm.post(f"/api/combat/{msg['id']}/undo").json
    assert undone["attack"]["cancelled"]
    g = dm.get(f"/api/characters/{npc['id']}").json
    assert g["hp_current"] == 33 and g["armor"]["body"]["sp_current"] == 7
    assert player.get(f"/api/characters/{c['id']}").json["weapons"][0]["ammo"] == "8"
    assert dm.post(f"/api/combat/{msg['id']}/undo").status_code == 409


def test_misses_still_spend_ammo_and_limits(app, dm, player, store, rig):
    c, pc_tok, npc, tok = _setup(dm, player, store)
    aim = {"character_id": c["id"], "weapon": 0, "from_element": pc_tok["id"], "target": {"element_id": tok["id"]}}
    rig.extend([2])  # 16 vs DV 20
    player.post("/api/combat/aim", json=aim)
    a = player.post("/api/combat/confirm").json["attack"]
    assert not a["hit"] and a["targets"][0].get("hit") is None
    assert player.get(f"/api/characters/{c['id']}").json["weapons"][0]["ammo"] == "7"

    _sheet(player, c["id"], [{"path": "weapons.0.ammo", "value": "0"}])
    p = player.post("/api/combat/aim", json=aim).json
    assert not p["can_fire"] and "reload" in p["reason"] and p["chance"] == 0
    assert player.post("/api/combat/confirm").status_code == 409

    # melee: next square only
    p = player.post("/api/combat/aim", json={**aim, "weapon": 1}).json
    assert not p["can_fire"] and "reach" in p["reason"]
    dm.patch(f"/api/board/elements/{tok['id']}", json={"x": 32, "y": 32})  # diagonal neighbour
    p = player.post("/api/combat/aim", json={**aim, "weapon": 1}).json
    assert p["can_fire"] and p["defence"].startswith("their DEX + Evasion")
    rig.extend([5, 3, 6])  # attack 6+4+5 = 15; ganger's evasion 5+2+3 = 10; knife 1d6 = 6
    a = player.post("/api/combat/confirm").json["attack"]
    # melee ignores half of SP 7 (rounded up): 3 left, 6 - 3 = 3 through
    assert a["hit"] and a["targets"][0]["hit"]["effective_sp"] == 3 and a["targets"][0]["hit"]["hp_loss"] == 3

    # not your character, not your token
    assert dm.post("/api/combat/aim", json={**aim, "character_id": npc["id"]}).status_code == 400
    assert player.post("/api/combat/aim", json={**aim, "character_id": npc["id"], "from_element": tok["id"]}).status_code == 403


def test_grenade_hits_the_area(app, dm, player, store, rig):
    c, pc_tok, npc, tok = _setup(dm, player, store)
    # a second NPC 2 squares from the first (inside the 5 x 5), a third 3 squares away (outside)
    near = dm.post("/api/characters", json={"kind": "npc", "handle": "Near"}).json
    far = dm.post("/api/characters", json={"kind": "npc", "handle": "Far"}).json
    for n in (near, far):
        _sheet(dm, n["id"], [{"path": "hp_current", "value": 30}])
    dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": near["id"]}, "x": 320, "y": 64})
    dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": far["id"]}, "x": 416, "y": 0})
    aim = {"character_id": c["id"], "weapon": 2, "from_element": pc_tok["id"], "target": {"element_id": tok["id"]}}
    p = player.post("/api/combat/aim", json=aim).json
    # 20 m: grenade launcher row DV 15; DEX 6 + Athletics 2 = 8
    assert p["kind"] == "thrown" and p["dv"] == 15 and p["base"] == 8 and p["area"] == {"c0": 8, "r0": -2, "c1": 12, "r1": 2}
    assert p["allowed"] == {"aimed": False, "autofire": False}
    rig.extend([9] + [1, 2, 3, 4, 5, 2])  # 17 vs 15: hit; 6d6 = 17
    a = player.post("/api/combat/confirm").json["attack"]
    assert a["hit"] and a["damage"]["total"] == 17
    assert sorted(t["name"] for t in a["targets"]) == ["Ganger", "Near"]
    assert dm.get(f"/api/characters/{near['id']}").json["hp_current"] == 13  # no armour
    assert dm.get(f"/api/characters/{npc['id']}").json["hp_current"] == 25  # 17 - SP 7
    assert dm.get(f"/api/characters/{far['id']}").json["hp_current"] == 30
    assert player.get(f"/api/characters/{c['id']}").json["weapons"][2]["ammo"] == "1"

    # too far to throw
    dm.patch(f"/api/board/elements/{tok['id']}", json={"x": 32 * 13, "y": 0})
    p = player.post("/api/combat/aim", json=aim).json
    assert not p["can_fire"] and "25 m" in p["reason"]


def test_derived_weapon_types_and_rules(dm, player, store):
    c, *_ = _setup(dm, player, store)
    sheet = player.get(f"/api/characters/{c['id']}").json
    assert sheet["derived"]["weapon_types"][:3] == ["heavy_pistol", "light_melee", "grenade"]
    r = player.get("/api/rules").json["combat"]
    assert r["single_shot"]["pistol"][0] == 13 and "patterns" not in r["weapon_types"]["smg"]
