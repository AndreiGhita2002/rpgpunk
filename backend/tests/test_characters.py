def test_create_edit_derived_and_undo(player, dm):
    c = player.post("/api/characters", json={"handle": "V"}).json
    assert player.post("/api/characters").status_code == 409  # one PC each
    cid = c["id"]
    me = player.get("/api/me").json
    assert me["character_id"] == cid and me["needs_character"]  # until "done"

    r = player.patch(f"/api/characters/{cid}", json={"changes": [
        {"path": "stats.BODY", "value": 7},
        {"path": "stats.WILL", "value": 6},
        {"path": "stats.REF", "value": 8},
        {"path": "skills.handgun", "value": 6},
        {"path": "weapons.0.name", "value": "Unity"},
    ]})
    assert r.status_code == 200, r.json
    d = r.json["derived"]
    assert d["hp_max"] == 10 + 5 * 7  # ceil(13/2) = 7
    assert d["seriously_wounded_threshold"] == 23
    assert d["death_save"] == 7
    assert d["skill_base"]["handgun"] == 14
    assert r.json["weapons"][0]["name"] == "Unity"

    player.patch(f"/api/characters/{cid}", json={"path": "stats.REF", "value": 5})
    r = player.post(f"/api/characters/{cid}/undo")
    assert r.json["stats"]["REF"] == 8
    r = player.post(f"/api/characters/{cid}/undo")
    assert r.json["stats"]["REF"] == 0 and r.json["weapons"][0]["name"] == ""
    assert player.post(f"/api/characters/{cid}/undo").status_code == 409

    hist = player.get(f"/api/characters/{cid}/history").json
    assert len(hist) == 4 and sum(1 for h in hist if h["source"] == "undo") == 2
    # redo by undoing the undo
    r = dm.post(f"/api/characters/{cid}/undo", json={"edit_id": hist[0]["id"]})
    assert r.status_code == 200 and r.json["stats"]["REF"] == 8


def test_protected_paths_and_permissions(make_player, dm):
    a, b = make_player("A"), make_player("B")
    cid = a.post("/api/characters").json["id"]
    assert a.patch(f"/api/characters/{cid}", json={"path": "owner_id", "value": "x"}).status_code == 400
    assert a.patch(f"/api/characters/{cid}", json={"path": "weapons.99.name", "value": "x"}).status_code == 400
    assert b.get(f"/api/characters/{cid}").status_code == 403
    assert b.patch(f"/api/characters/{cid}", json={"path": "handle", "value": "x"}).status_code == 403
    # DM edits anything
    assert dm.patch(f"/api/characters/{cid}", json={"path": "handle", "value": "Jackie"}).json["handle"] == "Jackie"
    # once finished and on the board, others can view (not edit)
    assert a.post("/api/me/finish-character").status_code == 200
    rid = dm.get(f"/api/characters/{cid}").json["resource_id"]
    assert dm.post("/api/board/elements", json={"resource_id": rid, "x": 0, "y": 0}).status_code == 201
    r = b.get(f"/api/characters/{cid}")
    assert r.status_code == 200 and r.json["can_edit"] is False


def test_npc(dm, player):
    npc = dm.post("/api/characters", json={"kind": "npc", "handle": "Adam Smasher"}).json
    assert npc["kind"] == "npc" and npc["owner_id"] is None
    tray = dm.get("/api/resources").json
    assert any(r["type"] == "sheet" and r["character_id"] == npc["id"] and r["name"] == "Adam Smasher" for r in tray)
    assert player.get(f"/api/characters/{npc['id']}").status_code == 403
    assert dm.delete(f"/api/characters/{npc['id']}").status_code == 200
    assert not any(r.get("character_id") == npc["id"] for r in dm.get("/api/resources").json)


def test_finish_character(player):
    assert player.post("/api/me/finish-character").status_code == 400
    cid = player.post("/api/characters").json["id"]
    assert player.post("/api/me/finish-character").status_code == 400  # no handle yet
    player.patch(f"/api/characters/{cid}", json={"changes": [
        {"path": "handle", "value": "Nyx"}, {"path": "stats.BODY", "value": 7}, {"path": "stats.WILL", "value": 6},
        {"path": "stats.EMP", "value": 5}, {"path": "stats.LUCK", "value": 4}, {"path": "humanity.max", "value": 48},
    ]})
    me = player.post("/api/me/finish-character").json
    assert not me["needs_character"]
    c = player.get(f"/api/characters/{cid}").json
    assert c["hp_current"] == 45 and c["luck_current"] == 4
    assert c["humanity"] == {"current": 48, "max": 48}  # explicit max kept
    # and it's undoable like any other edit
    assert player.post(f"/api/characters/{cid}/undo").json["hp_current"] == 0


def test_player_character_is_a_draft_until_finished(player, dm, make_player, sio):
    other = make_player("Other")
    sio.get_received()
    cid = player.post("/api/characters").json["id"]
    rid = player.get(f"/api/characters/{cid}").json["resource_id"]

    # other players can't see it while it's being created; the DM sees it marked as a draft
    assert all(c["id"] != cid for c in other.get("/api/characters").json)
    assert [c["draft"] for c in dm.get("/api/characters").json if c["id"] == cid] == [True]
    assert any(r.get("character_id") == cid for r in dm.get("/api/resources").json)
    assert dm.post("/api/board/elements", json={"resource_id": rid, "x": 0, "y": 0}).status_code == 409
    assert any(c["id"] == cid for c in player.get("/api/characters").json)  # the owner can

    # no handle -> can't finish, still hidden
    assert player.post("/api/me/finish-character").status_code == 400
    assert all(c["id"] != cid for c in other.get("/api/characters").json)
    # can't publish it by editing the flag directly
    assert player.patch(f"/api/characters/{cid}", json={"path": "draft", "value": False}).status_code == 400

    player.patch(f"/api/characters/{cid}", json={"path": "handle", "value": "Nyx"})
    assert player.post("/api/me/finish-character").status_code == 200
    assert any(c["id"] == cid for c in dm.get("/api/characters").json)
    assert any(r.get("character_id") == cid and r["name"] == "Nyx" for r in dm.get("/api/resources").json)
    assert dm.post("/api/board/elements", json={"resource_id": rid, "x": 0, "y": 0}).status_code == 201
    assert other.get(f"/api/characters/{cid}").status_code == 200  # on the board now

    created = [e for e in sio.get_received() if e["name"] == "character:created"]
    assert len(created) == 1 and created[0]["args"][0]["handle"] == "Nyx"  # only announced on publish


def test_migrate_v1_sheet():
    from rpgpunk.characters import migrate_sheet

    old = {
        "lifepath": {"cultural_origins": "Night City", "personality": "", "custom_thing": "yes"},
        "friends": ["Dex", ""], "love_affairs": ["", "Judy"],
        "enemies": [{"who": "Halcyon", "cause": "burned ICE", "throw_at_you": "", "whats_gonna_happen": "trace"},
                    {"who": "", "cause": "", "throw_at_you": "", "whats_gonna_happen": ""}],
        "armor": {"body": {"name": "Kevlar", "sp": 7, "penalty": 0}},
        "gear": [{"name": "Agent", "notes": ""}],
        "weapons": [{"name": "Pistol", "dmg": "2d6", "ammo": "", "rof": "2", "notes": ""}],
        "cyberware": {"internal": {"slots": [{"name": "Grafted muscle", "data": ""}]}},
    }
    assert migrate_sheet(old) and not migrate_sheet(old)
    assert old["lifepath"][0] == {"prompt": "Cultural Origins", "answer": "Night City"}
    assert {"prompt": "custom_thing", "answer": "yes"} in old["lifepath"]
    assert old["people"] == [
        {"tag": "FRIEND", "name": "Dex", "note": ""},
        {"tag": "ROMANCE", "name": "Judy", "note": ""},
        {"tag": "ENEMY", "name": "Halcyon", "note": "cause: burned ICE · what's gonna happen: trace"},
    ]
    assert "friends" not in old and "enemies" not in old
    assert old["armor"]["body"]["sp_current"] == 7 and old["gear"][0]["qty"] == ""
    assert old["weapons"][0]["mag"] == "" and old["cyberware"]["internal"]["slots"][0]["hl"] == 0
    assert old["dm_notes"] == "" and old["leads"] == [] and old["deck"] == {"slots": 0, "programs": []}
    assert old["weapons"][0]["skill"] == "handgun"


def test_migrate_v2_weapons_get_skill_and_dice():
    from rpgpunk.characters import migrate_sheet

    sheet = {"schema": 2, "weapons": [
        {"name": "Light Melee Weapon", "dmg": "1", "skill": ""},
        {"name": "SMG", "dmg": " 2 ", "skill": ""},
        {"name": "Malorian Arms 3516", "dmg": "4d6", "notes": "Very Heavy Pistol", "skill": ""},
        {"name": "Grenade Launcher", "dmg": "6d6", "skill": ""},
        {"name": "Assault Rifle", "dmg": "5d6", "skill": "autofire"},  # a chosen skill stays
        {"name": "Cyberdeck", "dmg": "", "skill": ""},
    ]}
    assert migrate_sheet(sheet) and sheet["schema"] == 3
    got = [(w["skill"], w["dmg"]) for w in sheet["weapons"]]
    assert got == [("melee_weapon", "1d6"), ("handgun", "2d6"), ("handgun", "4d6"),
                   ("heavy_weapons", "6d6"), ("autofire", "5d6"), ("", "")]


def test_dm_notes_hidden_from_players(app, store, dm, make_player):
    p = make_player()
    cid = p.post("/api/characters", json={}).json["id"]
    p.patch(f"/api/characters/{cid}", json={"path": "handle", "value": "Kira"})
    p.post("/api/me/finish-character", json={})
    assert dm.patch(f"/api/characters/{cid}", json={"path": "dm_notes", "value": "Halcyon traced her"}).status_code == 200
    assert dm.get(f"/api/characters/{cid}").json["dm_notes"] == "Halcyon traced her"
    sheet = p.get(f"/api/characters/{cid}").json
    assert "dm_notes" not in sheet
    assert all("dm_notes" not in str(e) for e in p.get(f"/api/characters/{cid}/history").json)
    assert p.patch(f"/api/characters/{cid}", json={"path": "dm_notes", "value": "x"}).status_code == 403
    # a player's plain "undo last" skips the DM's note edit
    r = p.post(f"/api/characters/{cid}/undo")
    assert r.status_code == 200 and "dm_notes" not in r.json
    assert dm.get(f"/api/characters/{cid}").json["dm_notes"] == "Halcyon traced her"
    # derived humanity loss
    dm.patch(f"/api/characters/{cid}", json={"changes": [
        {"path": "cyberware.internal.slots.0.name", "value": "Grafted muscle"},
        {"path": "cyberware.internal.slots.0.hl", "value": 7}]})
    assert dm.get(f"/api/characters/{cid}").json["derived"]["humanity_loss"] == 7
