# RPGpunk — notes for Claude

- **Committing:** Claude may commit finished, tested work here without asking (Iulia, 2026-12-01).
  Still ask before pushing, merging, rewriting history or switching branches, and never add
  Co-Authored-By / Claude trailers.
- Overview, architecture and run commands: [README.md](README.md). Design notes: [plan.md](plan.md).
- Tests: `make test` (backend pytest + frontend type-check). Iulia often has `make backend` running on
  :5050 — use another port (e.g. `uv run rpgpunk serve --port 5051` with a scratch `RPGPUNK_DATA_DIR`) for
  checks instead of killing theirs.
- Iulia styles the frontend in parallel: keep `frontend/src/styles.css` structural and give new UI stable
  class names.
