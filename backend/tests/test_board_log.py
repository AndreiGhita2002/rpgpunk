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
