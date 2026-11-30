from __future__ import annotations

from flask import Blueprint, jsonify

bp = Blueprint("misc", __name__)


@bp.get("/health")
def health():
    return jsonify(ok=True)
