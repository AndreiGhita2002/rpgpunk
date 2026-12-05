# syntax=docker/dockerfile:1
# Production image: built frontend + Flask/Socket.IO under gunicorn, running as a non-root user.
# The `test` stage runs the backend tests (the frontend build type-checks); a failing test fails the build,
# so deploy.sh never ships a broken commit.

ARG PYTHON_IMAGE=python:3.12-slim
ARG NODE_IMAGE=node:24-slim

# ---- frontend: npm ci + vite build (tsc -b runs first) ----
FROM ${NODE_IMAGE} AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- backend: locked runtime deps in /app/backend/.venv ----
FROM ${PYTHON_IMAGE} AS backend
COPY --from=ghcr.io/astral-sh/uv:0.9.5 /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock backend/.python-version ./
RUN uv sync --frozen --no-dev --no-install-project
COPY backend/ ./
# the app runs as uid 10001: make the code world-readable whatever modes the checkout had
RUN chmod -R a+rX /app/backend && uv sync --frozen --no-dev

# ---- test: dev deps + pytest (not shipped) ----
FROM backend AS test
RUN uv sync --frozen
RUN uv run --frozen pytest -q && touch /tests-passed

# ---- runtime ----
FROM ${PYTHON_IMAGE} AS runtime
RUN groupadd --system --gid 10001 rpgpunk \
 && useradd --system --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin rpgpunk \
 && mkdir /data && chown 10001:10001 /data
WORKDIR /app
COPY --from=backend /app/backend /app/backend
COPY --from=frontend /app/frontend/dist /app/frontend/dist
# forces the test stage to run (BuildKit skips stages nothing depends on)
COPY --from=test /tests-passed /app/.tests-passed

ENV PATH=/app/backend/.venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    RPGPUNK_DATA_DIR=/data \
    RPGPUNK_FRONTEND_DIST=/app/frontend/dist

USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2)"]

# One worker on purpose: Socket.IO rooms/presence and the TinyDB file live in this one process.
# Threads serve concurrent requests and hold the websockets.
CMD ["gunicorn", "--bind", "0.0.0.0:8000", "--workers", "1", "--threads", "64", \
     "--worker-tmp-dir", "/dev/shm", "--graceful-timeout", "10", "--no-control-socket", \
     "--access-logfile", "-", "rpgpunk:create_app()"]
