from rpgpunk.auth import create_user


def test_login_flow(app, store):
    user, token = create_user(store)
    assert len(token) == 16 and token == token.upper()
    c = app.test_client()
    assert c.get("/api/me").status_code == 401
    assert c.post("/api/auth/login", json={"token": "nope"}).status_code == 401
    me = c.post("/api/auth/login", json={"token": token}).json
    assert me["needs_profile"] and me["needs_character"]
    assert c.patch("/api/me", json={"color": "red"}).status_code == 400
    me = c.patch("/api/me", json={"name": "Johnny", "color": "#AA00FF"}).json
    assert me["name"] == "Johnny" and me["color"] == "#aa00ff" and not me["needs_profile"]
    assert "token_hash" not in me


def test_reissue_invalidates_old_token_and_sessions(app, store, dm):
    r = dm.post("/api/users", json={"name": "Panam"})
    assert r.status_code == 201
    uid, old = r.json["user"]["id"], r.json["token"]
    p = app.test_client()
    p.post("/api/auth/login", json={"token": old})
    assert p.get("/api/me").status_code == 200
    new = dm.post(f"/api/users/{uid}/reissue").json["token"]
    assert new != old
    assert p.get("/api/me").status_code == 401  # old session kicked
    assert app.test_client().post("/api/auth/login", json={"token": old}).status_code == 401
    me = app.test_client().post("/api/auth/login", json={"token": new}).json
    assert me["id"] == uid  # id unchanged by reissue


def test_players_cant_admin(player):
    assert player.post("/api/users", json={}).status_code == 403


def test_token_format_case_and_dashes_ignored(app, store, dm):
    r = dm.post("/api/users", json={"name": "Panam"}).json
    tok = r["token"]
    assert len(tok) == 19 and tok.count("-") == 3 and tok == tok.upper()
    assert r["user"]["token_last4"] == tok[-4:]
    for typed in (tok, tok.replace("-", ""), tok.lower(), " " + tok.replace("-", " ") + " "):
        assert app.test_client().post("/api/auth/login", json={"token": typed}).status_code == 200


def test_legacy_mixed_case_tokens_still_work(app, store):
    import hashlib

    legacy = "AbCdEfGhJkMnPqRs"
    user = store.users.insert({"token_hash": hashlib.sha256(legacy.encode()).hexdigest(), "token_version": 1, "name": "Old", "is_dm": False})
    c = app.test_client()
    assert c.post("/api/auth/login", json={"token": legacy}).json["id"] == user["id"]
    assert c.post("/api/auth/login", json={"token": "AbCd-EfGh-JkMn-PqRs"}).status_code == 200


def test_login_rate_limit(app, store):
    _, token = create_user(store, name="X")
    c = app.test_client()
    for _ in range(10):
        assert c.post("/api/auth/login", json={"token": "WRONGWRONGWRONG1"}).status_code == 401
    assert c.post("/api/auth/login", json={"token": token}).status_code == 429


def test_reissue_kicks_live_socket_and_tracks_presence(app, store, dm):
    from rpgpunk.realtime import socketio

    r = dm.post("/api/users", json={"name": "Judy"}).json
    uid = r["user"]["id"]
    p = app.test_client()
    p.post("/api/auth/login", json={"token": r["token"]})
    sock = socketio.test_client(app, flask_test_client=p)
    assert sock.is_connected()
    crew = {u["id"]: u for u in dm.get("/api/users").json}
    assert crew[uid]["online"] and crew[uid]["last_seen_at"]
    dm.post(f"/api/users/{uid}/reissue")
    assert not sock.is_connected()
    assert not {u["id"]: u for u in dm.get("/api/users").json}[uid]["online"]


def test_players_dont_see_token_info(player):
    users = player.get("/api/users").json
    assert users and all("token_last4" not in u and "last_seen_at" not in u for u in users)


def test_skip_character_uses_player_name(player):
    player.post("/api/characters", json={})
    assert player.post("/api/me/finish-character", json={}).status_code == 400
    me = player.post("/api/me/finish-character", json={"skip": True}).json
    assert not me["needs_character"]
    assert player.get(f"/api/characters/{me['character_id']}").json["handle"] == "V"


def test_dm_renames_players(dm, player):
    pid = player.get("/api/me").json["id"]
    assert dm.patch(f"/api/users/{pid}", json={"name": "  Panam  "}).json["name"] == "Panam"
    assert player.get("/api/me").json["name"] == "Panam"
    assert dm.patch(f"/api/users/{pid}", json={"name": "   "}).status_code == 400
    assert player.patch(f"/api/users/{pid}", json={"name": "Me"}).status_code == 403


def test_dm_recolours_players(dm, player):
    pid = player.get("/api/me").json["id"]
    assert dm.patch(f"/api/users/{pid}", json={"color": "#00F0FF"}).json["color"] == "#00f0ff"
    assert player.get("/api/me").json["color"] == "#00f0ff"
    assert dm.patch(f"/api/users/{pid}", json={"color": "cyan"}).status_code == 400
    assert player.patch(f"/api/users/{pid}", json={"color": "#000000"}).status_code == 403


def test_losing_a_sheet_sends_a_player_back_to_character_creation(dm, player, make_player):
    pid = player.get("/api/me").json["id"]
    npc = dm.post("/api/characters", json={"kind": "npc", "handle": "Vik"}).json
    dm.patch(f"/api/users/{pid}", json={"character_id": npc["id"]})
    assert player.get("/api/me").json["needs_character"] is False  # a handed-over sheet is finished
    dm.patch(f"/api/users/{pid}", json={"character_id": None})
    assert player.get("/api/me").json["needs_character"] is True
    # their fresh draft doesn't count as done
    player.post("/api/characters", json={})
    assert player.get("/api/me").json["needs_character"] is True

    # nor does the sheet being given to someone else leave them "done" with nothing
    dm.patch(f"/api/users/{pid}", json={"character_id": npc["id"]})
    other = make_player(name="Rook")
    oid = other.get("/api/me").json["id"]
    dm.patch(f"/api/users/{oid}", json={"character_id": npc["id"]})
    assert player.get("/api/me").json["needs_character"] is True
    assert other.get("/api/me").json["needs_character"] is False
