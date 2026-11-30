"""REST API blueprints. All mutations go through here and are then broadcast over Socket.IO."""

from __future__ import annotations

from flask import abort, request


def body() -> dict:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400, "expected a JSON object body")
    return data
