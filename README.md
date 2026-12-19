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
Deploying on the Mac mini (Docker + auto-update from `main`): [DEPLOY.md](DEPLOY.md).
Data lives in `data/` (override with `RPGPUNK_DATA_DIR`): `db.json`, `uploads/`, `secret_key`.

Other CLI commands: `uv run rpgpunk users`, `uv run rpgpunk reissue <name-or-id>`.

**Debugging against the live server** (DM only, see `backend/src/rpgpunk/remote.py`): put `RPGPUNK_REMOTE_URL` and
`RPGPUNK_DM_TOKEN` in a git-ignored `.remote.env`, then `uv run rpgpunk remote dm/db/characters` (any GET under
`/api`; `dm/db[/<collection>[/<id>]]` is the raw store, minus token hashes). Writes go through the same command, as
the DM: a JSON body makes it a POST (`remote npcs '{"template_id": "book:bodyguard"}'`; the body can also be
`@file.json` or `-` for stdin), `-X PATCH|PUT|DELETE` picks another method, `-F file=@map.png -F name=Alley` sends
a multipart upload, and `-n` prints the request without sending it. Or `make pull` to mirror db.json +
uploads into `data-remote/` and `make remote-backend` to run it on :5051 (the DM token works there too).
**SETTINGS** in the top bar (everyone) is one page: CLIENT OPTIONS (your handle and colour, and this browser's board grid)
and, for the DM, DM OPTIONS: the table's rules (`PATCH /api/board/settings`: `snap_tokens`, `diagonal_sqrt2`, `cover_penalty`, `hp_bars`, `weapon_sounds`) and the crew.
There the DM can also IMPORT PC (a new character from sheet JSON, optionally handed straight to a player), add players and reissue tokens, rename anyone (click
their handle), and hand a player a sheet from the SHEET column, or **+ new ⇪** for one without a finished
sheet: a blank sheet straight into the PDF / JSON import, which becomes theirs once the import succeeds.

Tests: `make test`. The PDF import tests use `example sheets/` (the blank `RTG-CPR-CharacterSheet-Fillable.pdf`
plus filled examples; git-ignored) and are skipped when it's missing.

## How it fits together

- **Writes go over REST, pushes over Socket.IO.** The client never mutates state over the socket; every
  endpoint broadcasts what changed (`board:element`, `log:new`, `character:updated`, …). On (re)connect the
  client refetches everything, so missed events don't matter. The one exception is `board:preview`: the DM's
  element geometry (or a player's own token) while dragging (~20/s), relayed to the other clients and never stored; the drop is a PATCH.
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
  Flattened / printed copies (no form fields) work too: their text is placed into the blank sheet's field
  boxes (`sheet_layout.json`, rebuilt with `backend/scripts/build_sheet_layout.py`) after fitting the
  print's rotation, scale and offset. Values the import isn't sure about (non-numbers like "8/10", stats
  out of range, humanity that doesn't match EMP, skills whose printed BASE disagrees, all free text from
  flattened PDFs, filled boxes we don't map — those become custom lifepath rows) are returned as
  `uncertain` and kept on the sheet as `review`; the sheet outlines them in yellow until edited or
  "✓ LOOKS RIGHT". The whole import is one undoable edit.
- **Character creation**: upload a PDF (then review it) or FILL IN BY HAND, a 7-step wizard
  (`components/sheet/SheetWizard.tsx`: role, stats, skills, cyber, gear, lifepath, review) built from the
  same sheet tabs.
- **Every character is also a resource** (`type: "sheet"`) so the DM can drag it onto the board. Players can
  view (not edit) another character's sheet only while it's on the board (and not hidden).
- **Board**: an 8000×8000 world with pan (drag empty space, space-drag or middle mouse) and zoom (wheel or
  pinch, 25–400%); the view is remembered per browser. Elements show a resource (images with `map: true` get
  the cyan MAP frame) or are tokens (`token: {kind: pc|enemy}`). A PC token is a one-cell square framed in its player's colour
  showing the character's portrait (or initial) over a health bar (green; yellow when seriously wounded;
  magenta at 0 HP), which follows the sheet live; every player gets one automatically when their character is done
  (or the DM assigns one), once — `pc_token_placed` on the user stops a deleted token coming back. The DM's
  dock has a PCS tab (every player's token, whether it's on the board, plus PC sheet cards); a player has one
  token, so placing theirs again moves it. Players can drag their own token (PATCH `x`/`y` only), nothing else. With no tool in hand the DM drags any
  token, and a map by its header.
  While a token with a sheet is dragged, a light-blue area shows its range: MOVE (less the armour penalty, sent as
  `token.move`) squares from where the drag started, going round walls, closed doors and furniture on grid maps
  (`map/terrain.ts`); a diagonal step costs one square, or √2 with the DM's `diagonal_sqrt2`. A guide, never a limit.
- **Walls and cover** (`terrain.py`, mirrored in `map/terrain.ts`): grid map edges on the board stop movement
  (all but open doors) and shots (walls and closed doors). Windows and fences let shots through; low cover and
  solid props (all but stairs, chairs, ladders, bodies, trash and hatches; the DM's own props say) give a shot across them `cover_penalty` (default 4; cover right by the shooter doesn't
  count). Doors open and close with a click on the board, no tool in hand: the DM any door, a player one their
  token can reach this move (one of the six cells beside it, diagonals included, within MOVE squares round walls; `POST /api/board/elements/<map>/doors`,
  stored as `open_doors` on the placed map). Walls also shelter tokens from a blast.
- **Combat** (`combat.py` rules, `api/combat.py`): each weapon row resolves to a book weapon type by its name
  (`derived.weapon_types`; an explicit `type` on the row wins, for custom weapons later). Its sheet card gets
  ⌖ SHOOT / STRIKE / THROW: pick the attacker's token (if the sheet has several), then a target token or square,
  with a ruler showing the range-table DV (thrown: 25 m max; explosives show their red 5 × 5 blast area).
  `POST /api/combat/aim` stores the plan and broadcasts `combat:aim`: everyone sees the popup (odds, damage range,
  aimed shot / autofire options), only the shooter can change it, cancel or confirm (`/confirm` rolls, spends ammo,
  applies damage and armour ablation to sheet tokens, and logs a `type: "attack"` entry). The DM's ⟲ undo on that
  entry (`POST /api/combat/<log_id>/undo`) puts HP, armour and ammo back relative to now. Ranged: REF 8+ targets
  defend with the higher of the DV and a dodge (DEX + Evasion + 1d10). Melee: adjacent only, opposed by Evasion,
  half armour. Grenades and launchers hit everyone in the blast; flashbang / teargas / poison / sleep make each
  target roll Resist Torture/Drugs. Not modelled: shotgun shells, suppressive fire, where a miss lands.
  Each confirmed attack that arrives live (`log:new`, never the log's history) is played on everyone's board
  (`shots.ts` plans it, `components/ShotLayer.tsx` draws it): tracers with trails (autofire: ten rounds, the
  beat-the-DV multiplier of them hitting), shotgun pellets, arrows, lobbed grenades, rockets, flame; a miss flies
  past the target (an explosive lands a square or two off); blasts; and floating numbers over each target (HP lost,
  the rolled damage for a token with no sheet, ARMOUR, MISS, DODGED, RESISTED). Sounds are trimmed recordings in
  `frontend/public/sounds/` (credits in its CREDITS.md) pitched per weapon type, plus synthesised noise for bows,
  flame, rockets and swings; the volume is a per-browser CLIENT OPTIONS slider (`rpgpunk.sfxVolume`), and the DM's `weapon_sounds` setting mutes them for the whole table.
  Any sheet can become a token (`token: {kind: "sheet", character_id}`) from the ⇲ button on the sheet:
  same square, magenta for NPCs (double border; a hireling's dashed, in its owner's colour), several per
  sheet allowed. Who gets a token's HP (its health bar) is the DM's `hp_bars` setting: "owners" (default: the DM and
  the token's own player, i.e. a PC's player or a hireling's owner) or "everyone". A sheet
  that is a player's current character makes their PC token instead.
  Selecting a PC token gives the DM a sheet picker: it sets the player's `character_id` (as SETTINGS
  does), and the old sheet stays. A sheet is one player's character at a time: giving it to someone else
  (after a confirm) sends its previous player back to character creation. Sheets are only ever deleted from the sheet drawer's explicit delete; the
  DM sees every PC sheet under PCS, including characters still in creation (marked DRAFT, not placeable).
  `hidden` elements go to the DM only; un-hiding one reaches players as if just placed. `z: "up"|"down"`
  moves one place and renumbers the stack. Keys (board or dock focused, never while typing): D draw,
  E eraser (everyone: rubs out the bits of drawings it passes over, your own or, for the DM, anyone's;
  `POST /api/board/strokes/<id>/pieces` replaces a stroke with what's left), M ruler (everyone; drag tile to tile for squares and metres, a diagonal step is one square or √2; everyone
  sees it live in your colour, relayed over the socket as ``board:ruler`` and never stored), G grab, R resize (Shift keeps the shape), T rotate, X delete tool / delete selection, ] [ forward/back
  (Shift: to front/back), H hide, Esc deselect then drop the tool.
- **NPCs** (`npcs.py` rules and book data, `api/npcs.py`, `components/npc/`): an NPC is a character with
  `kind: "npc"` and an `npc` block (type, threat `mook|lieutenant|miniboss|boss`, `template_id`, `active`,
  `initiative`, `hp_max` from its stat block, the `skills` its card shows, and `other`: the base for every
  skill it doesn't list), so tokens, health bars, attacks and undo work as for PCs. The sheet drawer's
  NPC LIST chip shows them as small cards (HP, armour, initiative, one-line weapons with ATK / DMG / ⌖;
  STATS & SKILLS fold away; every stat and skill rolls, Other rolls 1d10 + `other`); ✎ edits a card (its
  owner too); the DM also sets the owner (`PATCH /api/npcs/<id>/owner`: a player's hireling, which they
  can see, edit, move and attack with), retires it (`npc.active`, off the list, not deleted) and saves it
  as a template. `+ NEW NPC` (or + NPC in the NPCS tray tab) opens the NPC Box (`GET /api/npc-templates`):
  the core book's ten Mooks and Grunts (pp.412-416, skill bases stored as STAT + level) and the DM's saved
  templates (`npc_templates`), sorted by threat, last used (`npc_book_usage` in settings for the book's)
  or name; clicking one is `POST /api/npcs {template_id}` ("Boosterganger 2" for the second). Tray tabs:
  NPCS drags tracked NPCs' tokens; TOKENS holds the plain skull / preset tokens for everyone not worth tracking.
- **Grid maps / map maker** (DM only; `api/maps.py`, `screens/MapMaker.tsx`, `map/`): MAP MAKER in the DM top bar opens a
  full-screen editor (a saved map opens from its OPEN picker, ✎ EDIT on the map's tab on the board, or a double-click on
  the map or its MAPS thumbnail); a map is a `gridmap` resource (`map: true`, in the MAPS tab) whose `grid` holds `cols`×`rows`
  cells of 32 px (= 2 m = one board cell): `tiles` / `props` keyed `"c,r"` (a built-in id, or a type from the DM's shared
  library, `map_kinds`: floor / prop types made in TILE mode with ＋ new, `{id: "c-…", layer, label, glyph, fg, bg | solid,
  image?}`, at `GET/POST /api/maps/kinds`, `PUT/DELETE /api/maps/kinds/<id>`; a solid one blocks like a crate, `image` is a
  library picture drawn in the cell. Maps store only the ids and go out with `grid.kinds`, the types they use as they are
  now; changing a type re-sends the placed maps that use it, deleting one clears its cells everywhere. Maps saved by
  the first version, with their own types in `grid.kinds`, are moved into the library on startup (`maps.migrate_map_kinds`,
  after copying db.json to `db.pre-shared-tile-types-<time>.json`); an id already taken by a different look gets a new one), `edges` keyed `"h:c:r"` / `"v:c:r"`
  (top / left line of cell c,r), free `images` (library image ids), `strokes` and `texts` (words on the ground:
  `{text, x, y, size, color, rotation, opacity}`, centred on x,y, quarter-turn rotations; TEXT mode: click and type). Undo is client-side (100 steps);
  SAVE TO ASSETS is `POST /api/maps` then `PUT /api/maps/<id>`, which also resizes placed copies (top-left kept).
  On the board a grid map always snaps to the 32 px grid and can't be stretched or rotated; dragging one shows a
  dashed landing outline. Tokens dropped over a map (server-side, topmost visible map) snap to a cell centre and
  get `on_map: {map_id, c, r}` (`map_id` = the map's element id); they ride along when the map moves and are freed
  when it's deleted, shrunk away or snapping is off (`PATCH /api/board/settings {snap_tokens}`, shared). Tokens are
  32 px now (older ones keep their size). "board grid" in the top bar is a personal view toggle.
- **Dice** are rolled server-side. `/api/log/roll` takes standard notation (`2d6+1`); `/api/log/check` does a
  Cyberpunk check from a sheet (1d10 + STAT + skill, crit on 10/1, −2 when Seriously Wounded). DM rolls can be
  hidden: players see "made a hidden roll".
- **Clearing the log**: the DM types `/clear` in the log input (`POST /api/log/clear`). Nothing is deleted: the
  whole active log moves, as is, into one new `log_archives` document (`cleared_at`, `cleared_by`, `count`,
  `first_ts`/`last_ts`, `messages`) and everyone gets `log:cleared`; the fresh log starts with a `type: "system"`
  line, "log cleared by DM". There's no UI to read archives yet.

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
| main layout | `.screen-main > .topbar, .main-area > .board-wrap > .board, .dock` |
| left drawer (sheet) | `.drawer-left.sheet-drawer` → `.sheet-chips`, `.sheet-panel.sheet-editing` → `.sp-head`, `.sp-vitals`, `.sp-tabs`, `.sp-body.sp-tab-{stats,cyber,gear,bio,notes}`, `.sp-editlog` / `.sp-footer` |
| right drawer (log) | `.drawer-right.log-drawer` → `.log-entry.log-{chat,roll,system}`, `.log-hidden`, `.roll-crit.crit-{success,failure}` |
| board | `.board.board-tool-{none,draw,erase,ruler,grab,resize,rotate,delete}` (+ `.board-editing`, `.board-space`, `.board-panning`) → `.board-world` (`--inv` = 1/zoom), `.board-element-{map,image,gif,pdf,sheet,token-pc,token-enemy}.is-hidden.is-selected > .element-body`, `.hidden-tag`, `.resize-handle-{nw,ne,sw,se}`, `.map-frame > .map-head`, `.sheet-card > .sc-head, .sc-body`, `.board-strokes` (`.eraser-cursor`), `.board-doors > .door-hit.is-open`, `.board-ruler > .ruler > .ruler-cell, .ruler-line, .ruler-end, .ruler-label > .ruler-tiles`; screen-space `.board-toolbar`, `.board-zoom` |
| dock | `.dock.dock-dm` → `.dock-tabs .dock-tab.on`, `.dock-assets .thumb`, `.dock-row .dock-tool.active`, `.dock-inks .ink.on`, `.dock-widths`, `.dock-text`; `.dock.dock-player` (hex capsule, `--own` = your colour) |
| sheet inputs | `.field.field-{text,number,textarea}`, `.stepper`, `.flagged` (uncertain import values; `.sp-review` banner, `.tab-flag`), `.skill-row`, `.weapon-card`, `.person-tag.tag-{friend,enemy,romance}` |
| onboarding | `.screen-onboard` → `.onboard-panel`, `.token-input`, `.token-cells`, `.swatch`, `.choice-card`, `.pdf-summary`, `.wizard` (`.wizard-steps`, `.role-card`, `.wizard-nav`), `.connected-bar` |
| map maker | `.screen-mapmaker` → `.mm-topbar`, `.mm-leave-bar`, `.mm-tools` (`.mm-mode.on`, `.mm-palette`, `.mm-pick.on`, `.mm-kind.on > .mm-kind-edit`, `.mm-kind-new`, `.mm-kind-editor.mm-kind-editor-{floor,prop}` > `.mm-kind-editor-head`, `.mm-kind-glyph`, `.mm-kind-image`, `.mm-kind-solid`, `.mm-kind-shared`, `.mm-kind-actions > .mm-kind-save, .mm-kind-delete`; `.mm-undo`), `.mm-main` (`.mm-canvas.mm-mode-{tile,image,edge,draw,text,erase}` > `.mm-text-edit`, `.mm-sel-box`, `.mm-hover-text`; `.mm-text-selected`, `.mm-text-actions`, `.mm-statusbar`), `.mm-settings` (`.mm-open`, `.mm-dim`, `.mm-anchor-grid`, `.mm-layer.on`, `.mm-save`, `.mm-place`, `.mm-clear`) |
| grid maps | `svg.gridmap` (`.gridmap-ground`, `.gridmap-grid`, `.gridmap-text`, `.gridmap-image-placeholder`), on the board `.board-element-gridmap.is-dragging` + `.gridmap-head(.is-inside) > .gridmap-edit`, `.map-ghost`, `.cell-ghost`, `svg.move-range > .move-range-fill, .move-range-edge`, `.gridmap-door-open`; `.board-grid-on`; top bar `.mapmaker-btn`, `.settings-btn` |
| combat | sheet `.attack-btn.attack-{ranged,melee,thrown}`; board `.board-aiming`, `svg.board-aim` (`.aim-shooter`, `.aim-pick`), `.ruler-attack(.is-bad)`, `.aoe-range(.is-aiming)`, `.aim-banner > .aim-hint`; `.attack-popups > .attack-popup(.is-mine.cannot-fire)` (`--shooter`; `.ap-head`, `.ap-grid > .ap-k`, `.ap-chance > .ap-pct`, `.ap-notes`, `.ap-options label.on`, `.ap-actions > .ap-cancel, .ap-confirm`, `.ap-waiting`); log `.log-attack.attack-{hit,miss}.is-cancelled > .attack-body` (`.attack-target`, `.attack-crit`, `.attack-undo`, `.attack-cancelled`); shots `svg.board-shots > .shot.shot-{ranged,melee,thrown}.is-{hit,miss}` (`.shot-projectile.look-{bullet,pellets,arrow,rocket,lob} > .shot-trail, .shot-head`, `.shot-flame`, `.shot-flash.flash-{muzzle,spark}`, `.shot-blast.blast-{fire,smoke,flash,teargas,poison,sleep}` > `.shot-blast-cloud, .shot-blast-core, .shot-blast-ring`, `.shot-pop.pop-{dmg,crit,miss,dodge,info}`); settings `.settings-sfx` |
| dialogs | `.settings-dialog > .settings-body` (`.settings-section.settings-{client,dm,crew}`, `.settings-import > .import-pc-btn`, `.settings-heading`, `.settings-me > .settings-me-handle`, `.settings-option`, `.settings-number`), crew `.crew-body` (`.crew-row`, `.crew-handle > .crew-name-input`, `.crew-sheet-cell > .crew-sheet, .crew-new-sheet`, `.crew-token`), `.profile-dialog` |

Every sheet input also carries `data-path="stats.REF"` etc.
