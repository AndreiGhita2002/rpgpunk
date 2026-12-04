"""Hardening for running on the internet: proxy headers and security response headers.

Settings (env vars, read in ``create_app``; all off by default so dev and tests are unchanged):

  RPGPUNK_BEHIND_PROXY=1     trust one hop of X-Forwarded-For/-Proto/-Host (Cloudflare Tunnel, Caddy, ...)
                             so ``request.remote_addr`` is the player's IP (the login rate limit keys on it)
  RPGPUNK_SECURE_COOKIES=1   session cookie only over HTTPS, plus HSTS
  RPGPUNK_PUBLIC_URL=https://rpg.example.com   the only origin allowed to open a Socket.IO connection
"""

from __future__ import annotations

from flask import Flask, request
from werkzeug.middleware.proxy_fix import ProxyFix

# The built frontend: our own scripts and styles, Google Fonts, uploads shown as img/video/iframe.
# 'wasm-unsafe-eval' lets pdf.js use its WebAssembly decoders; it does not allow eval().
APP_CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "frame-src 'self'",
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
])

# Uploaded files are served from our own origin. An SVG opened directly (not via <img>) is a document
# that can run script with the viewer's session, so uploads get a sandbox: no script, no same-origin.
FILE_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'"


def env_flag(value: str | None) -> bool:
    return (value or "").strip().lower() in {"1", "true", "yes", "on"}


def init_security(app: Flask) -> None:
    """Call after ``socketio.init_app`` so ProxyFix also wraps the Socket.IO middleware."""
    if app.config.get("BEHIND_PROXY"):
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)  # type: ignore[method-assign]

    @app.after_request
    def _security_headers(resp):
        h = resp.headers
        h.setdefault("X-Content-Type-Options", "nosniff")
        h.setdefault("Referrer-Policy", "same-origin")
        h.setdefault("X-Frame-Options", "SAMEORIGIN")
        h.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
        if request.path.startswith("/api/files/"):
            h["Content-Security-Policy"] = FILE_CSP
        else:
            h.setdefault("Content-Security-Policy", APP_CSP)
        if app.config.get("SESSION_COOKIE_SECURE"):
            h.setdefault("Strict-Transport-Security", "max-age=31536000")
        return resp
