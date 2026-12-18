"""Command line: ``uv run rpgpunk <command>``.

  serve                       run the server (Flask + Socket.IO)
  create-user [--dm] [--name] print a fresh access token for a new user
  reissue <user-id|name>      issue a new token (old one stops working)
  users                       list users
  remote [-X M] <api-path> [body] [-F k=v|k=@file] [-n]
                              call /api/<api-path> on the live server as the DM (see remote.py):
                              GET, or POST with a JSON body (text, @file or -), or any method with -X
  pull [--out DIR]            mirror the live server's db.json + uploads into data-remote/
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from . import create_app, get_store
from .auth import create_user, format_token, reissue_token
from .realtime import socketio


def _find_user(store, ref: str) -> dict | None:
    return store.users.get(ref) or store.users.find_one(name=ref)


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="rpgpunk")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("serve")
    s.add_argument("--host", default=os.environ.get("RPGPUNK_HOST", "127.0.0.1"))
    s.add_argument("--port", type=int, default=int(os.environ.get("RPGPUNK_PORT", "5050")))
    s.add_argument("--debug", action="store_true")

    c = sub.add_parser("create-user")
    c.add_argument("--dm", action="store_true")
    c.add_argument("--name", default="")

    r = sub.add_parser("reissue")
    r.add_argument("user")

    sub.add_parser("users")

    rm = sub.add_parser("remote", help="call the live server's API as the DM")
    rm.add_argument("path", help="under /api, e.g. dm/db/characters or board")
    rm.add_argument("body", nargs="?", help="JSON body: text, @file or - for stdin (makes it a POST)")
    rm.add_argument("-X", "--method", help="GET, POST, PATCH, PUT or DELETE")
    rm.add_argument("-F", "--form", action="append", default=[], metavar="NAME=VALUE|NAME=@FILE",
                    help="multipart form field or file (repeatable)")
    rm.add_argument("-n", "--dry-run", action="store_true", help="print the request, send nothing")

    pl = sub.add_parser("pull")
    pl.add_argument("--out", type=Path, default=None)

    args = p.parse_args(argv)

    # These talk to another server, so they don't open (or create) a local data dir.
    if args.cmd in ("remote", "pull"):
        from . import remote

        if args.cmd == "remote":
            remote.cmd_remote(args.path, args.body, args.method, args.form, args.dry_run)
        else:
            remote.cmd_pull(args.out or remote.DEFAULT_PULL_DIR)
        return

    app = create_app()

    if args.cmd == "serve":
        socketio.run(app, host=args.host, port=args.port, debug=args.debug, allow_unsafe_werkzeug=True)
        return

    with app.app_context():
        store = get_store()
        if args.cmd == "create-user":
            user, token = create_user(store, name=args.name, is_dm=args.dm)
            print(f"{'DM' if args.dm else 'player'} {user['id']}  token: {format_token(token)}")
        elif args.cmd == "reissue":
            user = _find_user(store, args.user)
            if not user:
                raise SystemExit(f"no user {args.user!r}")
            print(f"{user['name'] or user['id']}  new token: {format_token(reissue_token(store, user['id']))}")
        elif args.cmd == "users":
            for u in store.users.all():
                print(f"{u['id']}  {'DM ' if u.get('is_dm') else '   '} {u.get('name') or '(no name)'}  {u.get('color')}")
        store.close()


if __name__ == "__main__":
    main()
