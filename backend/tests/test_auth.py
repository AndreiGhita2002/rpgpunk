from rpgpunk.auth import create_user


def test_login_flow(app, store):
    user, token = create_user(store)
    assert len(token) == 16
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
