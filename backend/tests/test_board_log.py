import io


def test_board_flow(dm, player, sio):
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    r = dm.post("/api/resources", data={"file": (io.BytesIO(png), "map.png"), "name": "Map"},
                content_type="multipart/form-data")
    assert r.status_code == 201, r.json
    rid = r.json["id"]
    assert dm.get(r.json["url"]).data == png
    el = dm.post("/api/board/elements", json={"resource_id": rid, "x": 10, "y": 20}).json
    assert player.patch(f"/api/board/elements/{el['id']}", json={"x": 1}).status_code == 403
    moved = dm.patch(f"/api/board/elements/{el['id']}", json={"x": 50, "w": 2, "z": "top"}).json
    assert moved["x"] == 50 and moved["w"] == 10
    events = [e["name"] for e in sio.get_received()]
    assert events.count("board:element") == 2

    s = player.post("/api/board/strokes", json={"points": [[0, 0], [5, 5]], "color": "#000000"}).json
    assert s["color"] == "#ff00aa"  # players can't pick colour
    assert player.get("/api/board").json["elements"][0]["resource"]["name"] == "Map"
    assert dm.delete("/api/resources/" + rid).status_code == 200
    assert player.get("/api/board").json["elements"] == []
    assert player.delete(f"/api/board/strokes/{s['id']}").status_code == 200


def test_player_upload_restrictions(player):
    r = player.post("/api/resources", data={"file": (io.BytesIO(b"%PDF-1.4"), "x.pdf")},
                    content_type="multipart/form-data")
    assert r.status_code == 403
    r = player.post("/api/resources", data={"file": (io.BytesIO(b"GIF89a"), "me.gif")},
                    content_type="multipart/form-data")
    assert r.status_code == 201 and r.json["tray"] is False


def test_hidden_rolls(dm, player, sio):
    sio.get_received()
    assert player.post("/api/log/roll", json={"expr": "1d6", "hidden": True}).status_code == 403
    assert dm.post("/api/log/roll", json={"expr": "2d6", "hidden": True}).status_code == 201
    assert player.post("/api/log/roll", json={"expr": "nonsense"}).status_code == 400
    player.post("/api/log/chat", json={"text": "hi choom"})
    pushed = [e["args"][0] for e in sio.get_received() if e["name"] == "log:new"]
    assert pushed[0]["hidden"] and pushed[0]["roll"] is None
    assert pushed[1]["text"] == "hi choom"
    plog, dlog = player.get("/api/log").json, dm.get("/api/log").json
    assert plog[0]["roll"] is None and dlog[0]["roll"]["total"] >= 2


def test_skill_check(player):
    cid = player.post("/api/characters").json["id"]
    player.patch(f"/api/characters/{cid}", json={"changes": [
        {"path": "stats.REF", "value": 8}, {"path": "skills.handgun", "value": 6},
        {"path": "stats.BODY", "value": 6}, {"path": "stats.WILL", "value": 6}, {"path": "hp_current", "value": 40},
    ]})
    r = player.post("/api/log/check", json={"character_id": cid, "skill": "handgun", "modifier": 1}).json
    chk = r["roll"]["check"]
    assert chk["base"] == 15 and r["roll"]["label"].endswith("Handgun")
    assert player.post("/api/log/check", json={"character_id": cid, "multi_skill": {"key": "language", "index": 0}}).status_code == 201
    assert player.post("/api/log/check", json={"character_id": cid, "stat": "BODY"}).status_code == 201


def test_pdf_page_is_shared(dm, player, sio):
    r = dm.post("/api/resources", data={"file": (io.BytesIO(b"%PDF-1.4"), "handout.pdf")},
                content_type="multipart/form-data")
    el = dm.post("/api/board/elements", json={"resource_id": r.json["id"], "x": 0, "y": 0}).json
    sio.get_received()
    assert dm.patch(f"/api/board/elements/{el['id']}", json={"page": 3}).json["page"] == 3
    for bad in (0, -1, "2", 1.5, True):
        assert dm.patch(f"/api/board/elements/{el['id']}", json={"page": bad}).status_code == 400
    assert player.patch(f"/api/board/elements/{el['id']}", json={"page": 1}).status_code == 403
    assert player.get("/api/board").json["elements"][0]["page"] == 3
    pushed = [e["args"][0] for e in sio.get_received() if e["name"] == "board:element"]
    assert pushed and pushed[-1]["page"] == 3


def _png(dm, name="Img", **form):
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    r = dm.post("/api/resources", data={"file": (io.BytesIO(png), f"{name}.png"), "name": name, **form},
                content_type="multipart/form-data")
    assert r.status_code == 201, r.json
    return r.json


def test_hidden_elements_reach_the_dm_only(app, dm, player, sio):
    dm_sio = socketio_client(app, dm)
    rid = _png(dm)["id"]
    sio.get_received()
    el = dm.post("/api/board/elements", json={"resource_id": rid, "x": 0, "y": 0, "hidden": True}).json
    assert el["hidden"] is True
    assert player.get("/api/board").json["elements"] == []
    assert [e["id"] for e in dm.get("/api/board").json["elements"]] == [el["id"]]
    assert not [e for e in sio.get_received() if e["name"] == "board:element"]
    assert [e for e in dm_sio.get_received() if e["name"] == "board:element"]

    # un-hiding reaches players like a new element; hiding again takes it away
    dm.patch(f"/api/board/elements/{el['id']}", json={"hidden": False})
    got = [e["args"][0] for e in sio.get_received() if e["name"] == "board:element"]
    assert got and got[0]["id"] == el["id"] and got[0]["hidden"] is False
    dm.patch(f"/api/board/elements/{el['id']}", json={"hidden": True})
    assert [e["args"][0] for e in sio.get_received() if e["name"] == "board:element:deleted"] == [{"id": el["id"]}]

    # live drag previews of hidden elements stay with the DM too
    dm_sio.emit("board:preview", {"id": el["id"], "x": 5, "y": 6})
    assert not [e for e in sio.get_received() if e["name"] == "board:preview"]
    dm.patch(f"/api/board/elements/{el['id']}", json={"hidden": False})
    sio.get_received()
    dm_sio.emit("board:preview", {"id": el["id"], "x": 5, "y": 6, "w": True})
    got = [e["args"][0] for e in sio.get_received() if e["name"] == "board:preview"]
    assert got == [{"id": el["id"], "x": 5.0, "y": 6.0}]
    # players can't send previews
    sio.emit("board:preview", {"id": el["id"], "x": 99})
    assert not [e for e in dm_sio.get_received() if e["name"] == "board:preview"]


def test_hidden_sheet_stays_private(dm, player, make_player):
    other = make_player("Rook", "#87d7ff")
    c = dm.post("/api/characters", json={"kind": "npc", "handle": "Tyger"}).json
    el = dm.post("/api/board/elements", json={"resource_id": c["resource_id"], "x": 0, "y": 0, "hidden": True}).json
    assert other.get(f"/api/characters/{c['id']}").status_code == 403
    dm.patch(f"/api/board/elements/{el['id']}", json={"hidden": False})
    assert other.get(f"/api/characters/{c['id']}").status_code == 200


def test_tokens_and_stacking(dm, player, store):
    pid = store.users.find_one(name="V")["id"]
    a = dm.post("/api/board/elements", json={"token": {"kind": "pc", "user_id": pid}, "x": 1, "y": 2}).json
    assert a["token"] == {"kind": "pc", "label": "", "user_id": pid, "handle": "", "portrait": None, "hp": None,
                          "move": None, "sheet_kind": None, "owner_id": None}
    assert a["w"] == 32 and a["resource"] is None  # one board grid cell
    b = dm.post("/api/board/elements", json={"token": {"kind": "enemy", "label": "ganger"}, "x": 0, "y": 0}).json
    c = dm.post("/api/board/elements", json={"token": {"kind": "enemy"}, "x": 0, "y": 0}).json
    assert dm.post("/api/board/elements", json={"token": {"kind": "dragon"}}).status_code == 400
    dm_id = store.users.find_one(name="DM")["id"]
    assert dm.post("/api/board/elements", json={"token": {"kind": "pc", "user_id": dm_id}}).status_code == 400
    assert player.post("/api/board/elements", json={"token": {"kind": "enemy"}}).status_code == 403

    def order():
        return [e["id"] for e in sorted(dm.get("/api/board").json["elements"], key=lambda e: e["z"])]

    assert order() == [a["id"], b["id"], c["id"]]
    dm.patch(f"/api/board/elements/{a['id']}", json={"z": "up"})
    assert order() == [b["id"], a["id"], c["id"]]
    dm.patch(f"/api/board/elements/{c['id']}", json={"z": "down"})
    dm.patch(f"/api/board/elements/{c['id']}", json={"z": "down"})
    dm.patch(f"/api/board/elements/{c['id']}", json={"z": "down"})  # already at the bottom
    assert order() == [c["id"], b["id"], a["id"]]
    assert sorted(e["z"] for e in dm.get("/api/board").json["elements"]) == [1, 2, 3]

    # deleting the player takes their token with them
    assert dm.delete(f"/api/users/{pid}").status_code == 200
    assert a["id"] not in order()


def test_pc_token_is_automatic_and_player_movable(app, dm, player, make_player, store):
    from rpgpunk.realtime import socketio

    pid = store.users.find_one(name="V")["id"]
    player.post("/api/characters", json={"handle": "Nyx"})
    assert dm.get("/api/board").json["elements"] == []  # not while still in creation
    assert player.post("/api/me/finish-character", json={}).status_code == 200
    (tok,) = dm.get("/api/board").json["elements"]
    assert tok["token"]["user_id"] == pid and tok["token"]["handle"] == "Nyx"
    hp = tok["token"]["hp"]
    assert hp["max"] > 0 and hp["current"] == hp["max"] and 0 < hp["seriously_wounded"] < hp["max"]

    # the owner can move it, nothing else
    assert player.patch(f"/api/board/elements/{tok['id']}", json={"x": 300, "y": 400}).json["x"] == 300
    assert player.patch(f"/api/board/elements/{tok['id']}", json={"w": 300}).status_code == 403
    assert player.patch(f"/api/board/elements/{tok['id']}", json={"hidden": True}).status_code == 403
    other = make_player("Rook", "#87d7ff")
    assert other.patch(f"/api/board/elements/{tok['id']}", json={"x": 0}).status_code == 403
    enemy = dm.post("/api/board/elements", json={"token": {"kind": "enemy"}, "x": 0, "y": 0}).json
    assert player.patch(f"/api/board/elements/{enemy['id']}", json={"x": 1}).status_code == 403

    # live drag: x/y only, relayed to everyone else
    p_sio = socketio.test_client(app, flask_test_client=player)
    o_sio = socketio.test_client(app, flask_test_client=other)
    o_sio.get_received()
    p_sio.emit("board:preview", {"id": tok["id"], "x": 5, "y": 6, "w": 999})
    got = [e["args"][0] for e in o_sio.get_received() if e["name"] == "board:preview"]
    assert got == [{"id": tok["id"], "x": 5.0, "y": 6.0}]
    p_sio.emit("board:preview", {"id": enemy["id"], "x": 5})
    assert not [e for e in o_sio.get_received() if e["name"] == "board:preview"]

    # it shows the character's portrait, and follows changes to it
    cid = store.users.get(pid)["character_id"]
    sio_events = socketio.test_client(app, flask_test_client=dm)
    sio_events.get_received()
    url = _png(dm, "face")["url"]
    assert dm.patch(f"/api/characters/{cid}", json={"changes": [{"path": "image", "value": url}]}).status_code == 200
    got = [e["args"][0] for e in sio_events.get_received() if e["name"] == "board:element"]
    assert got and got[-1]["token"]["portrait"] == url

    # damage shows on the token's health bar straight away
    dm_sio2 = socketio.test_client(app, flask_test_client=dm)
    dm_sio2.get_received()
    player.patch(f"/api/characters/{cid}", json={"path": "hp_current", "value": 3})
    got = [e["args"][0] for e in dm_sio2.get_received() if e["name"] == "board:element"]
    assert got and got[-1]["token"]["hp"]["current"] == 3

    # MOVE (less the armour penalty) for the movement range, following the sheet live
    player.patch(f"/api/characters/{cid}", json={"path": "stats.MOVE", "value": 6})
    assert dm.get("/api/board").json["elements"][0]["token"]["move"] == 6
    player.patch(f"/api/characters/{cid}", json={"path": "armor.body", "value": {"name": "Metalgear", "sp": 18, "penalty": 4}})
    got = [e["args"][0] for e in dm_sio2.get_received() if e["name"] == "board:element"]
    assert got and got[-1]["token"]["move"] == 2
    player.patch(f"/api/characters/{cid}", json={"path": "armor.body.penalty", "value": 9})
    assert player.get("/api/board").json["elements"][0]["token"]["move"] == 0  # never negative

    # a token the DM removes isn't brought back
    dm.delete(f"/api/board/elements/{tok['id']}")
    player.post("/api/me/finish-character", json={})
    assert [e["id"] for e in dm.get("/api/board").json["elements"]] == [enemy["id"]]

    # the DM can place it again; placing it once more moves it rather than adding a second one
    r = dm.post("/api/board/elements", json={"token": {"kind": "pc", "user_id": pid}, "x": 10, "y": 20})
    assert r.status_code == 201
    r2 = dm.post("/api/board/elements", json={"token": {"kind": "pc", "user_id": pid}, "x": 70, "y": 80})
    assert r2.status_code == 200 and r2.json["id"] == r.json["id"] and (r2.json["x"], r2.json["y"]) == (70, 80)
    assert len([e for e in dm.get("/api/board").json["elements"] if e.get("token", {}).get("kind") == "pc"]) == 1


def test_assigning_a_sheet_keeps_the_old_one(app, dm, player, make_player, store):
    from rpgpunk.realtime import socketio

    pid = store.users.find_one(name="V")["id"]
    player.post("/api/characters", json={"handle": "Nyx"})
    # drafts are listed for the DM (marked) and in the tray, but can't be placed yet
    (draft,) = dm.get("/api/characters").json
    assert draft["draft"] is True
    assert draft["resource_id"] in [r["id"] for r in dm.get("/api/resources").json]
    assert dm.post("/api/board/elements", json={"resource_id": draft["resource_id"], "x": 0, "y": 0}).status_code == 409
    other = make_player("Rook", "#87d7ff")
    assert other.get("/api/characters").json == []  # still private from other players
    rook_id = store.users.find_one(name="Rook")["id"]
    assert dm.patch(f"/api/users/{rook_id}", json={"character_id": draft["id"]}).status_code == 409

    player.post("/api/me/finish-character", json={})
    old = draft["id"]
    new = dm.post("/api/characters", json={"owner_id": pid, "handle": "Ghost"}).json
    dm_sio = socketio.test_client(app, flask_test_client=dm)
    dm_sio.get_received()
    assert dm.patch(f"/api/users/{pid}", json={"character_id": old}).status_code == 200
    got = [e["args"][0] for e in dm_sio.get_received() if e["name"] == "board:element"]
    assert got and got[-1]["token"]["handle"] == "Nyx"
    dm.patch(f"/api/users/{pid}", json={"character_id": new["id"]})
    (tok,) = [e for e in dm.get("/api/board").json["elements"] if e.get("token")]
    assert tok["token"]["handle"] == "Ghost"
    # both sheets are still there and still in the tray
    ids = {c["id"] for c in dm.get("/api/characters").json}
    assert {old, new["id"]} <= ids
    tray = {r["character_id"] for r in dm.get("/api/resources").json if r["type"] == "sheet"}
    assert {old, new["id"]} <= tray

    # handing V's current sheet to Rook takes it off V (back to character creation); nothing is deleted
    other.post("/api/characters", json={"handle": "Rook"})
    other.post("/api/me/finish-character", json={})
    assert dm.patch(f"/api/users/{rook_id}", json={"character_id": new["id"]}).status_code == 200
    assert store.users.get(pid)["character_id"] is None
    assert player.get("/api/me").json["needs_character"] is True
    assert other.get("/api/me").json["character_id"] == new["id"]
    toks = {e["token"]["user_id"]: e["token"]["handle"] for e in dm.get("/api/board").json["elements"] if e.get("token")}
    assert toks == {pid: "", rook_id: "Ghost"}
    assert {old, new["id"]} <= {c["id"] for c in dm.get("/api/characters").json}


def test_any_sheet_can_be_a_token(app, dm, player, store):
    from rpgpunk.realtime import socketio

    npc = dm.post("/api/characters", json={"kind": "npc", "handle": "Ganger"}).json
    dm.patch(f"/api/characters/{npc['id']}", json={"changes": [{"path": "stats.BODY", "value": 6}, {"path": "stats.WILL", "value": 4}]})
    a = dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": npc["id"]}, "x": 0, "y": 0})
    b = dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": npc["id"]}, "x": 64, "y": 0})
    assert a.status_code == b.status_code == 201 and a.json["id"] != b.json["id"]  # one sheet, several tokens
    t = a.json["token"]
    assert t["kind"] == "sheet" and t["handle"] == "Ganger" and t["sheet_kind"] == "npc" and t["hp"]["max"] > 0
    # players see the token, not an NPC's HP, and can't move it
    (pt, _) = [e["token"] for e in player.get("/api/board").json["elements"]]
    assert pt["handle"] == "Ganger" and pt["hp"] is None and pt["move"] is None
    assert player.patch(f"/api/board/elements/{a.json['id']}", json={"x": 5}).status_code == 403
    assert dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": "nope"}}).status_code == 400

    # damage reaches the DM's tokens live; players get the stripped version
    p_sio = socketio.test_client(app, flask_test_client=player)
    d_sio = socketio.test_client(app, flask_test_client=dm)
    p_sio.get_received(), d_sio.get_received()
    dm.patch(f"/api/characters/{npc['id']}", json={"path": "hp_current", "value": 7})
    dm_got = [e["args"][0] for e in d_sio.get_received() if e["name"] == "board:element"]
    pl_got = [e["args"][0] for e in p_sio.get_received() if e["name"] == "board:element"]
    assert {e["token"]["hp"]["current"] for e in dm_got} == {7} and len(dm_got) == 2
    assert [e["token"]["hp"] for e in pl_got] == [None, None]

    # a player's current sheet makes their own (one) token; their other sheets make tokens they can move
    pid = store.users.find_one(name="V")["id"]
    player.post("/api/characters", json={"handle": "Nyx"})
    player.post("/api/me/finish-character", json={})
    cid = store.users.get(pid)["character_id"]
    r = dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": cid}, "x": 200, "y": 200}).json
    assert r["token"]["kind"] == "pc" and r["token"]["user_id"] == pid
    assert len([e for e in dm.get("/api/board").json["elements"] if e["token"].get("user_id") == pid]) == 1
    spare = dm.post("/api/characters", json={"kind": "npc", "handle": "Nyx (old)"}).json
    store.characters.update(spare["id"], {"kind": "pc", "owner_id": pid})
    s = dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": spare["id"]}, "x": 300, "y": 300}).json
    assert s["token"]["kind"] == "sheet"
    assert player.patch(f"/api/board/elements/{s['id']}", json={"x": 320, "y": 300}).status_code == 200

    # deleting the sheet takes its tokens with it
    dm.delete(f"/api/characters/{npc['id']}")
    assert {a.json["id"], b.json["id"]} & {e["id"] for e in dm.get("/api/board").json["elements"]} == set()


def test_clear_mine(dm, player, make_player):
    other = make_player("Rook", "#87d7ff")
    mine = player.post("/api/board/strokes", json={"points": [[0, 0], [1, 1]]}).json
    theirs = other.post("/api/board/strokes", json={"points": [[0, 0], [1, 1]]}).json
    assert player.delete("/api/board/strokes").status_code == 403
    assert player.delete("/api/board/strokes?mine=1").json["deleted"] == 1
    ids = [s["id"] for s in dm.get("/api/board").json["strokes"]]
    assert mine["id"] not in ids and theirs["id"] in ids
    assert dm.delete("/api/board/strokes").status_code == 200
    assert dm.get("/api/board").json["strokes"] == []


def test_map_flag(dm):
    r = _png(dm, "Market", map="true")
    assert r["map"] is True
    assert dm.patch(f"/api/resources/{r['id']}", json={"map": False}).json["map"] is False


def socketio_client(app, client):
    from rpgpunk.realtime import socketio
    return socketio.test_client(app, flask_test_client=client)


def test_token_presets_and_custom_enemy_tokens(dm, player, sio):
    # enemy tokens can carry any unicode icon and a colour; junk is dropped
    t = dm.post("/api/board/elements", json={"token": {"kind": "enemy", "label": "drone", "icon": " 🛸 ", "color": "#00F0FF"},
                                             "x": 0, "y": 0}).json["token"]
    assert t == {"kind": "enemy", "label": "drone", "icon": "🛸", "color": "#00f0ff"}
    t = dm.post("/api/board/elements", json={"token": {"kind": "enemy", "icon": "", "color": "red"}, "x": 0, "y": 0}).json["token"]
    assert t == {"kind": "enemy", "label": ""}

    # presets: DM only; players never see them
    assert player.post("/api/board/token-presets", json={"icon": "🐀", "color": "#05ffa1"}).status_code == 403
    assert player.get("/api/board/token-presets").status_code == 403
    assert "token_presets" not in player.get("/api/board").json
    assert dm.post("/api/board/token-presets", json={"color": "#05ffa1"}).status_code == 400
    assert dm.post("/api/board/token-presets", json={"icon": "🐀"}).status_code == 400
    sio.get_received()
    family = "👨‍👩‍👧‍👦"
    p = dm.post("/api/board/token-presets", json={"label": "rat", "icon": family, "color": "#05ffa1"})
    assert p.status_code == 201
    p = p.json
    assert p["icon"] == family and p["label"] == "rat"
    assert not [e for e in sio.get_received() if e["name"] == "board:token-presets"]  # sio is the player's
    assert dm.get("/api/board").json["token_presets"] == [p]

    edited = dm.patch(f"/api/board/token-presets/{p['id']}", json={"icon": "🐀", "color": "nope"}).json
    assert edited == {**p, "icon": "🐀"}
    assert dm.patch("/api/board/token-presets/nope", json={}).status_code == 404
    assert dm.delete(f"/api/board/token-presets/{p['id']}").status_code == 200
    assert dm.get("/api/board/token-presets").json == []


def test_rulers_are_relayed_not_stored(app, dm, player, sio):
    from rpgpunk.realtime import socketio

    dm_sio = socketio.test_client(app, flask_test_client=dm)
    pid = player.get("/api/me").json["id"]
    dm_sio.get_received()
    rulers = lambda: [e["args"][0] for e in dm_sio.get_received() if e["name"] == "board:ruler"]  # noqa: E731

    sio.emit("board:ruler", {"a": [1, 2], "b": [5, 4]})
    assert rulers() == [{"user_id": pid, "a": [1, 2], "b": [5, 4]}]
    assert not [e for e in sio.get_received() if e["name"] == "board:ruler"]  # not echoed back
    # junk (or putting it away) clears it
    for junk in (None, {"a": [1, 2]}, {"a": [1, True], "b": [0, 0]}, {"a": [1, 2.5], "b": [0, 0]}, {"a": [1, 99999], "b": [0, 0]}):
        sio.emit("board:ruler", junk)
        assert rulers() == [{"user_id": pid, "a": None, "b": None}]
    # a ruler goes away with its owner's socket
    sio.emit("board:ruler", {"a": [0, 0], "b": [3, 3]})
    rulers()
    sio.disconnect()
    assert {"user_id": pid, "a": None, "b": None} in rulers()


def test_clear_log_archives(dm, player, sio, store):
    dm.post("/api/log/roll", json={"expr": "1d6", "hidden": True})
    player.post("/api/log/chat", json={"text": "first session"})
    sio.get_received()
    assert player.post("/api/log/clear").status_code == 403
    r = dm.post("/api/log/clear")
    assert r.status_code == 200 and r.json["count"] == 2 and "messages" not in r.json
    assert [e["name"] for e in sio.get_received()] == ["log:cleared", "log:new"]
    for client in (dm, player):
        (line,) = client.get("/api/log").json
        assert line["type"] == "system" and line["text"] == "log cleared by DM"
    (archive,) = store.log_archives.all()
    assert [m["text"] for m in archive["messages"]][1] == "first session"
    assert archive["messages"][0]["roll"] is not None  # kept whole, hidden roll included
    player.post("/api/log/chat", json={"text": "second session"})
    assert [m["text"] for m in player.get("/api/log").json] == ["log cleared by DM", "second session"]
    assert len(store.log_archives.all()) == 1
