"""Tiny document store.

A thin wrapper around TinyDB (a JSON-file NoSQL store). Every document has a string ``id``
(uuid4 hex) that we own, independent of TinyDB's internal integer ids, so swapping this module
for MongoDB later only means reimplementing ``Collection``.

TinyDB is not thread-safe and Flask-SocketIO runs request handlers on threads, so every
operation goes through one process-wide lock. Fine for a table of friends.
"""

from __future__ import annotations

import copy
import threading
import uuid
from typing import Any, Callable, Iterable

from tinydb import Query, TinyDB
from tinydb.storages import JSONStorage, MemoryStorage
from tinydb.middlewares import CachingMiddleware


def new_id() -> str:
    return uuid.uuid4().hex


class Collection:
    def __init__(self, store: "Store", name: str):
        self._store = store
        self._table = store._db.table(name)
        self.name = name

    # All reads return deep copies so callers can mutate freely without touching the cache.
    def insert(self, doc: dict) -> dict:
        doc = copy.deepcopy(doc)
        doc.setdefault("id", new_id())
        with self._store.lock:
            self._table.insert(doc)
            self._store._flush()
        return copy.deepcopy(doc)

    def get(self, doc_id: str) -> dict | None:
        with self._store.lock:
            doc = self._table.get(Query().id == doc_id)
        return copy.deepcopy(dict(doc)) if doc is not None else None

    def find(self, predicate: Callable[[dict], bool] | None = None, **equals: Any) -> list[dict]:
        def match(d: dict) -> bool:
            if any(d.get(k) != v for k, v in equals.items()):
                return False
            return predicate(d) if predicate else True

        with self._store.lock:
            docs = [dict(d) for d in self._table.all() if match(d)]
        return copy.deepcopy(docs)

    def find_one(self, **equals: Any) -> dict | None:
        found = self.find(**equals)
        return found[0] if found else None

    def all(self) -> list[dict]:
        return self.find()

    def replace(self, doc: dict) -> dict:
        doc = copy.deepcopy(doc)
        with self._store.lock:
            q = Query().id == doc["id"]
            if not self._table.contains(q):
                raise KeyError(doc["id"])
            # TinyDB's update merges keys; remove first so deleted keys really go away.
            self._table.remove(q)
            self._table.insert(doc)
            self._store._flush()
        return copy.deepcopy(doc)

    def update(self, doc_id: str, fields: dict) -> dict | None:
        with self._store.lock:
            q = Query().id == doc_id
            if not self._table.contains(q):
                return None
            self._table.update(copy.deepcopy(fields), q)
            self._store._flush()
            return copy.deepcopy(dict(self._table.get(q)))

    def delete(self, doc_id: str) -> bool:
        with self._store.lock:
            removed = self._table.remove(Query().id == doc_id)
            self._store._flush()
        return bool(removed)

    def delete_where(self, predicate: Callable[[dict], bool]) -> int:
        with self._store.lock:
            ids = [d.doc_id for d in self._table.all() if predicate(d)]
            self._table.remove(doc_ids=ids)
            self._store._flush()
        return len(ids)

    def insert_many(self, docs: Iterable[dict]) -> None:
        docs = [copy.deepcopy(d) for d in docs]
        for d in docs:
            d.setdefault("id", new_id())
        with self._store.lock:
            self._table.insert_multiple(docs)
            self._store._flush()


class Store:
    COLLECTIONS = ("users", "characters", "sheet_edits", "resources", "board_elements", "strokes", "log", "settings",
                   "npc_templates", "map_kinds", "log_archives")

    def __init__(self, path: str | None):
        """``path=None`` gives an in-memory store (used by tests)."""
        self.lock = threading.RLock()
        if path is None:
            self._db = TinyDB(storage=MemoryStorage)
            self._caching = None
        else:
            # CachingMiddleware keeps the DB in memory; we flush after every write so a crash
            # never loses more than the write in flight.
            self._db = TinyDB(path, storage=CachingMiddleware(JSONStorage), indent=None)
            self._caching = self._db.storage
        for name in self.COLLECTIONS:
            setattr(self, name, Collection(self, name))

    def _flush(self) -> None:
        if self._caching is not None:
            self._caching.flush()

    def close(self) -> None:
        with self.lock:
            self._db.close()

    # typed attributes for editors
    users: Collection
    characters: Collection
    sheet_edits: Collection
    resources: Collection
    board_elements: Collection
    strokes: Collection
    log: Collection
    settings: Collection
    npc_templates: Collection  # NPC templates the DM saved (the book's live in npcs.py)
    map_kinds: Collection  # the map maker's own floor / prop types (api/maps.py)
    log_archives: Collection  # game logs the DM cleared with /clear, one document each (api/log.py)
