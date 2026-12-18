"""Talk to a running RPGpunk server as the DM, from the command line.

Settings come from the environment, or from ``.remote.env`` in the repo root (git-ignored, KEY=VALUE lines):

  RPGPUNK_REMOTE_URL   e.g. https://rpgpunk.example.ts.net
  RPGPUNK_DM_TOKEN     a DM access token

  uv run rpgpunk remote dm/db/characters        GET /api/dm/db/characters, pretty-printed
  uv run rpgpunk remote board                   any GET under /api works (as the DM sees it)
  uv run rpgpunk pull                           mirror db.json + uploads into data-remote/
  RPGPUNK_DATA_DIR=../data-remote uv run rpgpunk serve --port 5051   ...and run it locally
"""

from __future__ import annotations

import http.cookiejar
import json
import os
import shutil
import sys
import tempfile
import urllib.error
import urllib.request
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

    def _open(self, path: str, data: dict | None = None):
        req = urllib.request.Request(
            f"{self.base}/api/{path.lstrip('/')}",
            data=json.dumps(data).encode() if data is not None else None,
            headers={"Content-Type": "application/json", "User-Agent": "rpgpunk-cli"},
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
        if self.me is None:
            self.login()
        return self._open(path)


def cmd_remote(path: str) -> None:
    with Client().get(path) as r:
        body = r.read()
    try:
        json.dump(json.loads(body), sys.stdout, indent=2, ensure_ascii=False)
        sys.stdout.write("\n")
    except ValueError:
        sys.stdout.buffer.write(body)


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
