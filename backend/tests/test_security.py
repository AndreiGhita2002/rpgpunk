import io

from rpgpunk import create_app


def test_security_headers(app):
    r = app.test_client().get("/api/health")
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert "frame-ancestors 'self'" in r.headers["Content-Security-Policy"]
    assert "Strict-Transport-Security" not in r.headers  # only with secure cookies


def test_uploaded_svg_is_sandboxed(dm):
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    r = dm.post("/api/resources", data={"file": (io.BytesIO(svg), "x.svg")}, content_type="multipart/form-data")
    assert r.status_code == 201, r.json
    f = dm.get(r.json["url"])
    assert f.data == svg
    assert f.headers["Content-Security-Policy"].startswith("sandbox;")


def _login_fails(app, ip_header=None):
    c = app.test_client()
    headers = {"X-Forwarded-For": ip_header} if ip_header else {}
    return [c.post("/api/auth/login", json={"token": "nope"}, headers=headers).status_code for _ in range(11)]


def test_rate_limit_uses_forwarded_ip_only_behind_proxy(tmp_path):
    direct = create_app({"IN_MEMORY_DB": True, "DATA_DIR": str(tmp_path / "a"), "TESTING": True})
    _login_fails(direct, "1.1.1.1")
    # without a trusted proxy the header is ignored: everyone shares the same (test) address
    assert _login_fails(direct, "2.2.2.2")[0] == 429

    proxied = create_app({"IN_MEMORY_DB": True, "DATA_DIR": str(tmp_path / "b"), "TESTING": True,
                          "BEHIND_PROXY": True})
    assert _login_fails(proxied, "1.1.1.1")[-1] == 429
    # a different client (the last X-Forwarded-For hop) is not locked out by someone else's typos
    assert _login_fails(proxied, "2.2.2.2")[0] == 401
    # and a client can't dodge the limit by prepending a fake hop
    assert _login_fails(proxied, "9.9.9.9, 1.1.1.1")[0] == 429


def test_secure_cookies(tmp_path, monkeypatch):
    monkeypatch.setenv("RPGPUNK_SECURE_COOKIES", "1")
    app = create_app({"IN_MEMORY_DB": True, "DATA_DIR": str(tmp_path), "TESTING": True})
    from rpgpunk import get_store
    from rpgpunk.auth import create_user

    with app.app_context():
        _, token = create_user(get_store(), name="DM", is_dm=True)
    r = app.test_client().post("/api/auth/login", json={"token": token}, base_url="https://localhost")
    cookie = r.headers["Set-Cookie"]
    assert "Secure" in cookie and "HttpOnly" in cookie
    assert r.headers["Strict-Transport-Security"].startswith("max-age=")
