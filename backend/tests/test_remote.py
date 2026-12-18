"""`rpgpunk remote` against a real local server (in a thread), as the DM."""

import io
import json
import threading

import pytest
from werkzeug.serving import make_server

from rpgpunk import remote
from rpgpunk.auth import create_user


@pytest.fixture
def client(app, store):
    _, token = create_user(store, name="DM", is_dm=True)
    srv = make_server("127.0.0.1", 0, app, threaded=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield remote.Client(f"http://127.0.0.1:{srv.server_port}", token)
    srv.shutdown()


def run(capsys, client, *args, **kw):
    remote.cmd_remote(*args, client=client, **kw)
    out = capsys.readouterr()
    return (json.loads(out.out) if out.out.strip() else None), out.err


def test_methods_and_bodies(capsys, client, monkeypatch):
    npc, err = run(capsys, client, "npcs", '{"template_id": "book:bodyguard"}')
    assert "POST" in err and ": 201" in err and npc["handle"] == "Bodyguard"

    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"character_id": npc["id"], "name": "Bouncer"})))
    saved, _ = run(capsys, client, "npc-templates", "-")  # body read from stdin
    tpl = saved["id"]

    renamed, err = run(capsys, client, f"npc-templates/{tpl}", '{"name": "Doorman"}', "patch")
    assert "PATCH" in err

    listed, err = run(capsys, client, "npcs")
    assert err == "" and [n["handle"] for n in listed] == ["Bodyguard"]

    _, err = run(capsys, client, f"npc-templates/{tpl}", None, "DELETE")
    assert "DELETE" in err


def test_body_from_file_and_upload(capsys, client, tmp_path):
    (tmp_path / "rules.json").write_text('{"cover_penalty": 2}')
    out, _ = run(capsys, client, "board/settings", f"@{tmp_path / 'rules.json'}", "PATCH")
    assert out["cover_penalty"] == 2

    (tmp_path / "alley.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"x" * 64)
    res, err = run(capsys, client, "resources", form=["file=@" + str(tmp_path / "alley.png"), "name=Alley"])
    assert ": 201" in err and res["name"] == "Alley" and res["type"] == "image"


def test_dry_run_sends_nothing(capsys, client):
    out, err = run(capsys, client, "npcs", '{"template_id": "book:pyro"}', dry_run=True)
    assert "not sent" in err and out == {"template_id": "book:pyro"}
    assert client.me is None  # didn't even log in
    listed, _ = run(capsys, client, "npcs")
    assert listed == []


def test_bad_input(client):
    for kw in ({"body": "nope"}, {"body": "{}", "method": "GET"}, {"form": ["oops"]},
               {"body": "{}", "form": ["a=b"]}):
        with pytest.raises(SystemExit):
            remote.cmd_remote("npcs", client=client, **kw)
    with pytest.raises(SystemExit, match="404"):
        remote.cmd_remote("npcs/missing/owner", '{"owner_id": null}', "PATCH", client=client)
