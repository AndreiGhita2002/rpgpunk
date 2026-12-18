"""DM-only raw data access, for debugging the live server from another machine.

The game endpoints filter and reshape what they return; these give the stored documents as they
are (minus users' ``token_hash``). The ``rpgpunk remote`` / ``rpgpunk pull`` commands use them.

  GET /api/dm/db                          every collection: {"exported_at", "collections": {name: [docs]}}
  GET /api/dm/db?only=characters,log      just those collections
  GET /api/dm/db/<collection>             one collection (a list)
  GET /api/dm/db/<collection>/<id>        one document
  GET /api/dm/backup.zip                  db.json (same shape as on disk) + uploads/, never secret_key
"""

from __future__ import annotations

import json
import time
import zipfile
from pathlib import Path

from flask import Blueprint, Response, abort, current_app, jsonify, request, stream_with_context

from .. import get_store
from ..auth import dm_required
from ..store import Store

bp = Blueprint("dm", __name__)

# Never leaves the server, even to the DM.
_SECRET_FIELDS = {"users": ("token_hash",)}
_CHUNK = 1 << 16


def _clean(name: str, doc: dict) -> dict:
    for field in _SECRET_FIELDS.get(name, ()):
        doc.pop(field, None)
    return doc


def _collections(store: Store, names: list[str]) -> dict[str, list[dict]]:
    # One lock for the whole read so the dump is a consistent snapshot.
    with store.lock:
        return {n: [_clean(n, d) for d in getattr(store, n).all()] for n in names}


def _names(only: str | None) -> list[str]:
    if not only:
        return list(Store.COLLECTIONS)
    names = [n.strip() for n in only.split(",") if n.strip()]
    unknown = [n for n in names if n not in Store.COLLECTIONS]
    if unknown:
        abort(404, f"no collection {', '.join(unknown)}; have {', '.join(Store.COLLECTIONS)}")
    return names


@bp.get("/dm/db")
@dm_required
def dump_db():
    return jsonify(exported_at=time.time(), collections=_collections(get_store(), _names(request.args.get("only"))))


@bp.get("/dm/db/<collection>")
@dm_required
def dump_collection(collection: str):
    return jsonify(_collections(get_store(), _names(collection))[collection])


@bp.get("/dm/db/<collection>/<doc_id>")
@dm_required
def dump_doc(collection: str, doc_id: str):
    _names(collection)
    doc = getattr(get_store(), collection).get(doc_id)
    if not doc:
        abort(404, f"no {collection} {doc_id}")
    return jsonify(_clean(collection, doc))


def _tinydb_file(collections: dict[str, list[dict]]) -> bytes:
    # TinyDB's on-disk layout: {table: {"<int doc id>": doc}}. Our own ids live inside the docs.
    tables = {name: {str(i): d for i, d in enumerate(docs, 1)} for name, docs in collections.items()}
    return json.dumps(tables).encode()


class _Sink:
    """A write-only file for ZipFile that hands the bytes back as they're produced."""

    def __init__(self):
        self.chunks: list[bytes] = []

    def write(self, b) -> int:
        self.chunks.append(bytes(b))
        return len(b)

    def flush(self) -> None:
        pass

    def drain(self):
        out, self.chunks = self.chunks, []
        yield from out


@bp.get("/dm/backup.zip")
@dm_required
def backup_zip():
    db = _tinydb_file(_collections(get_store(), list(Store.COLLECTIONS)))
    upload_dir = Path(current_app.config["UPLOAD_DIR"])
    files = sorted(p for p in upload_dir.rglob("*") if p.is_file())

    def generate():
        sink = _Sink()
        # Streamed (unseekable output), so nothing is buffered on the read-only container's disk.
        with zipfile.ZipFile(sink, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("db.json", db)
            yield from sink.drain()
            for p in files:
                with p.open("rb") as src, zf.open(f"uploads/{p.relative_to(upload_dir).as_posix()}", "w", force_zip64=True) as dst:
                    while chunk := src.read(_CHUNK):
                        dst.write(chunk)
                        yield from sink.drain()
                yield from sink.drain()
        yield from sink.drain()

    stamp = time.strftime("%Y%m%d-%H%M%S")
    return Response(
        stream_with_context(generate()),
        mimetype="application/zip",
        headers={"Content-Disposition": f'attachment; filename="rpgpunk-{stamp}.zip"', "Cache-Control": "no-store"},
    )
