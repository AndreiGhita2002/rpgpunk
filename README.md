# RPGpunk

A small virtual tabletop for our Cyberpunk RED campaign. Design notes: [plan.md](plan.md).

Flask + Flask-SocketIO backend with a TinyDB (JSON-file, NoSQL) store, React + TypeScript (Vite) frontend.

## Running it

```bash
make dm            # prints a DM access token (also: make player)
make backend       # API on :5050
make frontend      # UI on http://localhost:5173
```

Production-ish: `make serve` builds the frontend and serves everything from Flask on :5050.
Data lives in `data/` (override with `RPGPUNK_DATA_DIR`): `db.json`, `uploads/`, `secret_key`.

Other CLI commands: `uv run rpgpunk users`, `uv run rpgpunk reissue <name-or-id>`.
The DM can also add players and reissue tokens from **CREW & TOKENS** in the top bar.

Tests: `make test`. The PDF import tests use `example sheets/` (the blank `RTG-CPR-CharacterSheet-Fillable.pdf`
plus filled examples; git-ignored) and are skipped when it's missing.

## How it fits together

- **Writes go over REST, pushes over Socket.IO.** The client never mutates state over the socket; every
  endpoint broadcasts what changed (`board:element`, `log:new`, `character:updated`, …). On (re)connect the
  client refetches everything, so missed events don't matter.
- **Auth**: 16-char access tokens shown as `XXXX-XXXX-XXXX-XXXX` (case and dashes ignored), stored hashed
  with only the last 4 kept for display. Users have their own ids; reissuing a token bumps a `token_version`
  that kills old sessions and drops their sockets. Wrong tokens are rate-limited (10/min per IP).
- **Character sheets** are free-form JSON (`backend/src/rpgpunk/characters.py:blank_sheet`) modelled on the
  official 3-page sheet. Edits are `{path: "stats.REF", value: 8}` dot-paths; each PATCH is recorded in
  `sheet_edits` with old values, so any edit can be undone (undoing an undo = redo). Derived stats
  (HP, Seriously Wounded, Death Save, current EMP, skill bases, humanity loss) are computed server-side.
  `lifepath` is a list of `{prompt, answer}` (custom prompts allowed), `people` a list of
  `{tag: FRIEND|ENEMY|ROMANCE, name, note}`. `dm_notes` is stripped from everything a player receives.
  Older sheets are migrated on startup (`characters.migrate_sheet`, `schema: 2`).
- **Rules data** (`rules.py`: stats, skills, roles, cyberware slots) is served at `/api/rules`; the sheet UI is
  rendered from it.
- **PDF import** (`pdf_import.py`) maps the RTG fillable sheet's (messy) field names onto our schema.
  The whole import is one undoable edit.
- **Every character is also a resource** (`type: "sheet"`) so the DM can drag it onto the board. Players can
  view (not edit) another character's sheet only while it's on the board.
- **Dice** are rolled server-side. `/api/log/roll` takes standard notation (`2d6+1`); `/api/log/check` does a
  Cyberpunk check from a sheet (1d10 + STAT + skill, crit on 10/1, −2 when Seriously Wounded). DM rolls can be
  hidden: players see "made a hidden roll".

## Frontend structure (for styling)

The look is the "Netrunner HUD" (concept B of the design canvas):

- `src/theme/tokens.css` — colour and font variables (`--bg`, `--magenta`, `--cyan`, …). `--accent` is magenta
  for players and yellow for the DM (`.is-dm`).
- `src/theme/hud.css` — the look, applied to the class hooks below.
- `src/theme/primitives.tsx` — `DoubleFrame`, `SectionRule`, `SegBar`, `Pips`, `SlantButton`, `Wordmark`.
- `src/styles.css` — structural only (layout, sizes).

Everything has a class to hook into:

| area | root class |
|---|---|
| main layout | `.screen-main > .topbar, .main-area, .dock` |
| left drawer (sheet) | `.drawer-left.sheet-drawer` → `.sheet-chips`, `.sheet-panel.sheet-editing` → `.sp-head`, `.sp-vitals`, `.sp-tabs`, `.sp-body.sp-tab-{stats,cyber,gear,bio,notes}`, `.sp-editlog` / `.sp-footer` |
| right drawer (log) | `.drawer-right.log-drawer` → `.log-entry.log-{chat,roll}`, `.log-hidden`, `.roll-crit.crit-{success,failure}` |
| board | `.board.board-tool-{none,draw,grab,resize,rotate,delete}` (+ `.board-editing` while the DM has an element tool) → `.board-world`, `.board-element-{image,gif,pdf,sheet,…}`, `.resize-handle-{nw,ne,sw,se}`, `.element-controls`, `.board-strokes` |
| dock | `.dock` → `.dock-tools .tool.active`, `.dock-tray .tray-item-{type}` |
| sheet inputs | `.field.field-{text,number,textarea}`, `.stepper`, `.flagged` (uncertain import values), `.skill-row`, `.weapon-card`, `.person-tag.tag-{friend,enemy,romance}` |
| onboarding | `.screen-onboard` → `.onboard-panel`, `.token-input`, `.token-cells`, `.swatch`, `.choice-card`, `.connected-bar` |
| dialogs | `.crew-dialog` (`.crew-row`, `.crew-token`), `.profile-dialog` |

Every sheet input also carries `data-path="stats.REF"` etc.
