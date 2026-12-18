"""Talk to a running RPGpunk server as the DM, from the command line.

Settings come from the environment, or from ``.remote.env`` in the repo root (git-ignored, KEY=VALUE lines):

  RPGPUNK_REMOTE_URL   e.g. https://rpgpunk.example.ts.net
  RPGPUNK_DM_TOKEN     a DM access token

  uv run rpgpunk remote dm/db/characters        GET /api/dm/db/characters, pretty-printed
  uv run rpgpunk remote board                   any GET under /api works (as the DM sees it)
  uv run rpgpunk remote npcs '{"template_id": "book:bodyguard"}'          a body means POST
  uv run rpgpunk remote -X PATCH npcs/<id>/owner '{"owner_id": null}'    other methods with -X
  uv run rpgpunk remote -X DELETE npc-templates/<id>
  uv run rpgpunk remote resources -F file=@alley.png -F name=Alley        multipart upload
  uv run rpgpunk remote -n -X PATCH board/settings @rules.json            -n: show it, send nothing
                                                (a body is JSON, @file or - for stdin)
  uv run rpgpunk pull                           mirror db.json + uploads into data-remote/
  RPGPUNK_DATA_DIR=../data-remote uv run rpgpunk serve --port 5051   ...and run it locally
"""

from __future__ import annotations

import http.cookiejar
import json
import mimetypes
import os
import shutil
import sys
import tempfile
import urllib.error
import urllib.request
import uuid
import zipfile
from pathlib import Path

from .auth import hash_token

REPO_ROOT = Path(__file__).resolve().parents[3]
CONFIG_FILE = REPO_ROOT / ".remote.env"
DEFAULT_PULL_DIR = REPO_ROOT / "data-remote"


def _setting(name: str) -> str:
    if os.environ.get(name):
        return os.environ[name].strip()
    if CONFIG_FILE.exists():
        for line in CONFIG_FILE.read_text().splitlines():
            key, sep, value = line.partition("=")
            if sep and key.strip() == name:
                return value.strip().strip("'\"")
    raise SystemExit(f"set {name} (environment or {CONFIG_FILE.name})")


class Client:
    def __init__(self, url: str | None = None, token: str | None = None):
        self.base = (url or _setting("RPGPUNK_REMOTE_URL")).rstrip("/")
        self.token = token or _setting("RPGPUNK_DM_TOKEN")
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.me: dict | None = None

    def url(self, path: str) -> str:
        return f"{self.base}/api/{path.lstrip('/')}"

    def _open(self, path: str, data=None, method: str | None = None, *, raw: bytes | None = None,
              content_type: str = "application/json"):
        """``data`` is sent as JSON; ``raw`` as is (with ``content_type``)."""
        if raw is None and data is not None:
            raw = json.dumps(data).encode()
        req = urllib.request.Request(
            self.url(path), data=raw, method=method,
            headers={"Content-Type": content_type, "User-Agent": "rpgpunk-cli"},
        )
        try:
            return self.opener.open(req, timeout=120)
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            try:
                detail = json.loads(detail).get("error", detail)
            except ValueError:
                pass
            raise SystemExit(f"{req.get_method()} {req.full_url}: {e.code} {detail}") from None
        except urllib.error.URLError as e:
            raise SystemExit(f"{req.full_url}: {e.reason}") from None

    def login(self) -> dict:
        with self._open("auth/login", {"token": self.token}) as r:
            self.me = json.load(r)
        if not self.me.get("is_dm"):
            raise SystemExit("that token isn't the DM's")
        return self.me

    def get(self, path: str):
        return self.request("GET", path)

    def request(self, method: str, path: str, data=None, files: list[tuple[str, str]] | None = None):
        """Any method on /api/<path> as the DM: ``data`` goes as JSON, or with ``files`` as form fields."""
        if self.me is None:
            self.login()
        if files:
            raw, ctype = multipart(data or {}, files)
            return self._open(path, method=method, raw=raw, content_type=ctype)
        return self._open(path, data, method=method)


def multipart(fields: dict, files: list[tuple[str, str]]) -> tuple[bytes, str]:
    """A multipart/form-data body: ``fields`` as text parts, ``files`` as (field, path) file parts."""
    boundary = uuid.uuid4().hex
    out = bytearray()
    for name, value in fields.items():
        value = value if isinstance(value, str) else json.dumps(value)
        out += f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
    for name, path in files:
        p = Path(path).expanduser()
        if not p.is_file():
            raise SystemExit(f"no such file: {p}")
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        out += (f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{p.name}"\r\n'
                f"Content-Type: {ctype}\r\n\r\n").encode()
        out += p.read_bytes() + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"


def parse_body(body: str | None):
    """The CLI body: JSON text, ``@file`` (JSON in a file) or ``-`` (JSON on stdin)."""
    if body is None:
        return None
    text = sys.stdin.read() if body == "-" else Path(body[1:]).expanduser().read_text() if body.startswith("@") else body
    try:
        return json.loads(text)
    except ValueError as e:
        raise SystemExit(f"the body isn't JSON ({e}): {text[:80]!r}") from None


def parse_form(items: list[str]) -> tuple[dict, list[tuple[str, str]]]:
    """``-F name=value`` / ``-F name=@path`` (a file) into form fields and files."""
    fields, files = {}, []
    for item in items:
        name, sep, value = item.partition("=")
        if not sep or not name:
            raise SystemExit(f"-F wants name=value or name=@path, not {item!r}")
        if value.startswith("@"):
            files.append((name, value[1:]))
        else:
            fields[name] = value
    return fields, files


def cmd_remote(path: str, body: str | None = None, method: str | None = None,
               form: list[str] | None = None, dry_run: bool = False, client: Client | None = None) -> None:
    data = parse_body(body)
    fields, files = parse_form(form or [])
    if fields or files:
        if data is not None:
            raise SystemExit("send a JSON body or -F form fields, not both")
        data = fields
    method = (method or ("POST" if data is not None or files else "GET")).upper()
    if method == "GET" and (data is not None or files):
        raise SystemExit("GET takes no body (leave out -X GET, or the body)")
    client = client or Client()
    if dry_run:
        print(f"{method} {client.url(path)}  (not sent)", file=sys.stderr)
        if files:
            print("form: " + ", ".join([f"{k}={v}" for k, v in fields.items()] + [f"{k}=@{v}" for k, v in files]))
        elif data is not None:
            json.dump(data, sys.stdout, indent=2, ensure_ascii=False)
            sys.stdout.write("\n")
        return
    with client.request(method, path, data, files) as r:
        status, body_out = r.status, r.read()
    if method != "GET":
        print(f"{method} {client.url(path)}: {status}", file=sys.stderr)
    if not body_out:
        return
    try:
        json.dump(json.loads(body_out), sys.stdout, indent=2, ensure_ascii=False)
        sys.stdout.write("\n")
    except ValueError:
        sys.stdout.buffer.write(body_out)


def cmd_pull(out: Path) -> None:
    """Replace ``out``'s db.json and uploads/ with the server's (its secret_key is kept)."""
    client = Client()
    me = client.login()
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        tmp = Path(tmp)
        zip_path = tmp / "backup.zip"
        with client.get("dm/backup.zip") as r, zip_path.open("wb") as f:
            shutil.copyfileobj(r, f)
        with zipfile.ZipFile(zip_path) as zf:
            zf.extractall(tmp / "x")  # extractall drops absolute paths and ".." parts
        db_path = tmp / "x" / "db.json"
        db = json.loads(db_path.read_text())
        # Token hashes never leave the server; give the DM's account the token we just used, so the
        # same token logs in locally. Everyone else needs `rpgpunk reissue` against this data dir.
        for doc in db.get("users", {}).values():
            if doc.get("id") == me["id"]:
                doc["token_hash"] = hash_token(client.token)
        db_path.write_text(json.dumps(db))
        uploads = tmp / "x" / "uploads"
        uploads.mkdir(exist_ok=True)

        shutil.rmtree(out / "uploads", ignore_errors=True)
        uploads.rename(out / "uploads")
        db_path.replace(out / "db.json")
    users = len(db.get("users", {}))
    chars = len(db.get("characters", {}))
    files = sum(1 for p in (out / "uploads").rglob("*") if p.is_file())
    print(f"pulled {client.base} into {out}: {users} users, {chars} characters, {files} uploads")
