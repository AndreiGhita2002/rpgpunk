import io
import json
import zipfile
from pathlib import Path

from rpgpunk.store import Store


def test_dm_db_dump(dm, player, store):
    dm.post("/api/log/chat", json={"text": "hello"})
    full = dm.get("/api/dm/db").json
    assert set(full["collections"]) == set(Store.COLLECTIONS)
    users = full["collections"]["users"]
    assert len(users) == 2 and all("token_hash" not in u for u in users)
    assert all("token_last4" in u for u in users)

    only = dm.get("/api/dm/db?only=log,users").json["collections"]
    assert set(only) == {"log", "users"}
    assert dm.get("/api/dm/db?only=log,nope").status_code == 404

    logs = dm.get("/api/dm/db/log").json
    assert isinstance(logs, list) and logs
    assert dm.get(f"/api/dm/db/log/{logs[0]['id']}").json == logs[0]
    uid = users[0]["id"]
    assert "token_hash" not in dm.get(f"/api/dm/db/users/{uid}").json
    assert dm.get("/api/dm/db/log/missing").status_code == 404
    assert dm.get("/api/dm/db/nope").status_code == 404


def test_dm_endpoints_are_dm_only(app, player):
    for path in ("/api/dm/db", "/api/dm/db/users", "/api/dm/backup.zip"):
        assert player.get(path).status_code == 403
        assert app.test_client().get(path).status_code == 401


def test_backup_zip(app, dm, store):
    (Path(app.config["UPLOAD_DIR"]) / "map.png").write_bytes(b"\x89PNG" + b"x" * 200_000)
    (Path(app.config["DATA_DIR"]) / "secret_key").write_text("s3cret")
    r = dm.get("/api/dm/backup.zip")
    assert r.status_code == 200 and r.mimetype == "application/zip"
    zf = zipfile.ZipFile(io.BytesIO(r.data))
    assert sorted(zf.namelist()) == ["db.json", "uploads/map.png"]
    assert zf.read("uploads/map.png") == b"\x89PNG" + b"x" * 200_000
    db = json.loads(zf.read("db.json"))
    assert set(db) == set(Store.COLLECTIONS)
    users = list(db["users"].values())
    assert users and all("token_hash" not in u for u in users)

    # It loads as a data dir.
    d = Path(app.config["DATA_DIR"]) / "restored"
    d.mkdir()
    (d / "db.json").write_bytes(zf.read("db.json"))
    restored = Store(str(d / "db.json"))
    assert {u["id"] for u in restored.users.all()} == {u["id"] for u in store.users.all()}
    restored.close()
