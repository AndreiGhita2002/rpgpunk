import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api'
import { useSocket } from '../socket'
import type { AttackPreview, BoardElement, BoardSettings, CharacterSummary, LogMessage, Me, Resource, Rules, Stroke, TokenPreset, User } from '../types'
import Board, { type BoardPreview, type SharedRuler, type Tool } from '../components/Board'
import Dock from '../components/Dock'
import SheetDrawer from '../components/SheetDrawer'
import LogDrawer from '../components/LogDrawer'
import SettingsDialog from '../components/SettingsDialog'
import ImportDialog from '../components/ImportDialog'
import { DoubleFrame, Wordmark } from '../theme/primitives'
import { ProfileForm } from './ProfileSetup'
import MapMaker from './MapMaker'
import AttackPopup from '../components/AttackPopup'
import type { Targeting } from '../combat'
import type { Shot } from '../components/ShotLayer'
import { unlockAudio } from '../shots'

const GRID_KEY = 'rpgpunk.boardGrid'

/**
 * Main layout: board in the centre, sheet drawer (left), game log drawer (right), dock (bottom).
 * All shared state lives here and is kept in sync by Socket.IO events.
 */
export default function Main({ me, rules, onMeChange, onLogout }: {
  me: Me
  rules: Rules
  onMeChange: (me: Me) => void
  onLogout: () => void
}) {
  const [users, setUsers] = useState<User[]>([])
  const [characters, setCharacters] = useState<CharacterSummary[]>([])
  const [elements, setElements] = useState<BoardElement[]>([])
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [log, setLog] = useState<LogMessage[]>([])
  const [resources, setResources] = useState<Resource[]>([])
  // per-character change counter; components refetch a sheet when its number bumps
  const [charVersion, setCharVersion] = useState<Record<string, number>>({})
  // any character changed (the NPC list refetches); NPC templates changed (the NPC Box refetches)
  const [npcVersion, setNpcVersion] = useState(0)
  const [templatesVersion, setTemplatesVersion] = useState(0)

  const [tool, setTool] = useState<Tool | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [drawColor, setDrawColor] = useState(me.color)
  const [drawWidth, setDrawWidth] = useState(4)
  const [sheetOpen, setSheetOpen] = useState(true)
  const [logOpen, setLogOpen] = useState(true)
  const [adminOpen, setAdminOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [sheetId, setSheetId] = useState<string | null>(me.character_id)
  const [settings, setSettings] = useState<BoardSettings>({ snap_tokens: true, diagonal_sqrt2: false, cover_penalty: 4, hp_bars: 'owners', weapon_sounds: true })
  const hpBarsRef = useRef<BoardSettings['hp_bars'] | null>(null)
  const [tokenPresets, setTokenPresets] = useState<TokenPreset[]>([])
  // everyone else's rulers, live over the socket
  const [rulers, setRulers] = useState<Record<string, SharedRuler>>({})
  // combat: this viewer picking a target, and everyone's attacks waiting to be confirmed (by user id)
  const [targeting, setTargeting] = useState<Targeting | null>(null)
  const [attacks, setAttacks] = useState<Record<string, AttackPreview>>({})
  // confirmed attacks being played on the board (only ones that arrive live, never the log's history)
  const [shots, setShots] = useState<Shot[]>([])
  const shotsSeen = useRef(new Set<string>())
  const onShotDone = useCallback((id: string) => setShots((ss) => ss.filter((s) => s.id !== id)), [])
  // browsers only let a page make sound after a click or key
  useEffect(() => {
    const unlock = () => unlockAudio()
    window.addEventListener('pointerdown', unlock)
    window.addEventListener('keydown', unlock)
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [])
  // DM: the map maker, full screen (id null = a new map); a map to drop on the board once we're back
  // n: a fresh map maker even when opening the same id again (e.g. new → new)
  const [mapMaker, setMapMaker] = useState<{ id: string | null; n?: number } | null>(null)
  const [pendingPlace, setPendingPlace] = useState<Resource | null>(null)
  // board grid lines: a personal view setting (snapping applies either way)
  const [showGrid, setShowGrid] = useState(() => {
    try { return localStorage.getItem(GRID_KEY) !== '0' } catch { return true }
  })
  useEffect(() => {
    try { localStorage.setItem(GRID_KEY, showGrid ? '1' : '0') } catch { /* ignore */ }
  }, [showGrid])

  const loadCharacters = useCallback(() => api.characters().then(setCharacters), [])
  const loadResources = useCallback(() => {
    if (me.is_dm) api.resources().then(setResources)
  }, [me.is_dm])

  const loadAll = useCallback(() => {
    api.users().then(setUsers)
    loadCharacters()
    loadResources()
    api.board().then((b) => {
      setElements(b.elements)
      setStrokes(b.strokes)
      setSettings(b.settings)
      hpBarsRef.current = b.settings.hp_bars
      setTokenPresets(b.token_presets ?? [])
    })
    api.log().then(setLog)
    api.pendingAttacks().then((ps) => setAttacks(Object.fromEntries(ps.map((p) => [p.user_id, p]))))
  }, [loadCharacters, loadResources])

  const bump = (id: string) => setCharVersion((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }))

  const emit = useSocket(
    {
      'log:new': (m: LogMessage) => {
        setLog((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]))
        if (m.type === 'attack' && m.attack && !m.attack.cancelled && !shotsSeen.current.has(m.id)) {
          shotsSeen.current.add(m.id)
          setShots((ss) => [...ss, { id: m.id, result: m.attack! }])
        }
      },
      'log:updated': (m: LogMessage) => setLog((l) => l.map((x) => (x.id === m.id ? m : x))),
      'combat:aim': (p: AttackPreview) => setAttacks((as) => ({ ...as, [p.user_id]: p })),
      'combat:cleared': ({ user_id }: { user_id: string }) => setAttacks((as) => {
        const next = { ...as }
        delete next[user_id]
        return next
      }),
      'board:element': (el: BoardElement) => {
        setElements((els) => {
          const i = els.findIndex((x) => x.id === el.id)
          return i < 0 ? [...els, el] : els.map((x) => (x.id === el.id ? el : x))
        })
        // a sheet placed on the board becomes visible to players
        if (el.resource?.type === 'sheet') loadCharacters()
      },
      'board:element:deleted': ({ id }: { id: string }) => {
        setElements((els) => els.filter((x) => x.id !== id))
        loadCharacters()
      },
      'board:stroke': (s: Stroke) => setStrokes((ss) => (ss.some((x) => x.id === s.id) ? ss : [...ss, s])),
      'board:stroke:deleted': ({ id }: { id: string }) => setStrokes((ss) => ss.filter((x) => x.id !== id)),
      'board:strokes:deleted': ({ ids }: { ids: string[] }) => setStrokes((ss) => ss.filter((x) => !ids.includes(x.id))),
      // another DM dragging: live geometry, the real update follows on drop
      'board:preview': ({ id, ...geo }: BoardPreview) => setElements((els) => els.map((el) => (el.id === id ? { ...el, ...geo } : el))),
      'board:strokes:cleared': () => setStrokes([]),
      'board:settings': (s: BoardSettings) => {
        setSettings(s)
        // who sees health bars changed: the server sends tokens' HP per viewer, so fetch them again
        if (hpBarsRef.current !== null && hpBarsRef.current !== s.hp_bars) api.board().then((b) => setElements(b.elements))
        hpBarsRef.current = s.hp_bars
      },
      'board:token-presets': setTokenPresets,
      // someone's ruler moved (no cells: they put it away)
      'board:ruler': ({ user_id, a, b }: { user_id: string; a: SharedRuler['a'] | null; b: SharedRuler['b'] | null }) =>
        setRulers((rs) => {
          const next = { ...rs }
          if (a && b) next[user_id] = { a, b }
          else delete next[user_id]
          return next
        }),
      'character:updated': ({ id, summary }: { id: string; summary: CharacterSummary }) => {
        bump(id)
        setNpcVersion((v) => v + 1)
        setCharacters((cs) => cs.map((c) => (c.id === id ? summary : c)))
        setResources((rs) => rs.map((r) => (r.character_id === id ? { ...r, name: summary.handle || '(unnamed)' } : r)))
      },
      'character:created': () => {
        setNpcVersion((v) => v + 1)
        loadCharacters()
        loadResources()
      },
      'npc-templates:changed': () => setTemplatesVersion((v) => v + 1),
      'character:deleted': ({ id }: { id: string }) => {
        setNpcVersion((v) => v + 1)
        setCharacters((cs) => cs.filter((c) => c.id !== id))
        setSheetId((cur) => (cur === id ? null : cur))
      },
      'resources:changed': loadResources,
      'resource:updated': (r: Resource) =>
        setElements((els) => els.map((el) => (el.resource_id === r.id ? { ...el, resource: r } : el))),
      'users:changed': () => {
        api.users().then(setUsers)
        api.me().then((m) => {
          onMeChange(m)
          if (!me.is_dm && m.character_id) setSheetId(m.character_id)
        })
      },
      'users:deleted': () => api.users().then(setUsers),
      presence: ({ user_id, online }: { user_id: string; online: boolean }) =>
        setUsers((us) => us.map((u) => (u.id === user_id ? { ...u, online, last_seen_at: Date.now() / 1000 } : u))),
    },
    () => {
      setRulers({}) // whoever was measuring when we dropped may have stopped since
      loadAll()
    },
    // dropped by the server: if our session is gone (token re-issued), back to the login screen
    () => api.me().catch((e) => e instanceof ApiError && e.status === 401 && onLogout()),
  )

  // Tools can't stay on a DM-only tool if DM rights are removed mid-session.
  const effectiveTool: Tool | null = me.is_dm || tool === 'draw' || tool === 'erase' || tool === 'ruler' || tool === 'delete' ? tool : null

  const openSheet = (id: string) => {
    setSheetId(id)
    setSheetOpen(true)
  }

  if (mapMaker && me.is_dm) {
    return (
      <MapMaker
        key={`${mapMaker.id ?? 'new'}:${mapMaker.n ?? 0}`}
        resourceId={mapMaker.id}
        resources={resources}
        onClose={() => setMapMaker(null)}
        onOpen={(id) => setMapMaker({ id, n: Date.now() })}
        onPlace={(r) => {
          setPendingPlace(r)
          setMapMaker(null)
        }}
      />
    )
  }

  return (
    <div className={`screen screen-main ${me.is_dm ? 'is-dm' : 'is-player'}`}>
      <header className="topbar">
        <div className="topbar-left">
          <Wordmark />
          {me.is_dm ? <span className="dm-badge">DM CONSOLE</span> : <span className="topbar-sub">╡ NIGHT CITY ╞</span>}
        </div>
        <div className="topbar-right">
          <span className="presence">
            {users.filter((u) => u.id !== me.id && u.name).map((u) => (
              <span key={u.id} className={`presence-user ${u.online ? 'online' : 'offline'}`} style={{ color: u.color }}
                title={u.online ? 'online' : 'offline'}>
                {u.online ? '●' : '○'} {u.name}
              </span>
            ))}
          </span>
          <button className="topbar-me" onClick={() => setProfileOpen(true)} style={{ color: me.color }}>◈ {me.name}</button>
          {me.is_dm && (
            <>
              <button className="mapmaker-btn" onClick={() => setMapMaker({ id: null })}>MAP MAKER</button>
              <button className="import-pc-btn" onClick={() => setImportOpen(true)}>IMPORT PC</button>
            </>
          )}
          <button className="crew-btn settings-btn" onClick={() => setAdminOpen(true)}>SETTINGS</button>
          <button className="link-btn" onClick={onLogout}>log out</button>
        </div>
      </header>

      <div className="main-area">
        <SheetDrawer
          me={me}
          rules={rules}
          users={users}
          characters={characters}
          characterId={sheetId}
          setCharacterId={setSheetId}
          version={sheetId ? charVersion[sheetId] ?? 0 : 0}
          npcVersion={npcVersion}
          templatesVersion={templatesVersion}
          hidden={!sheetOpen}
          onAttack={(t) => { setTargeting(t); setSelectedId(null) }}
        />
        <button className="drawer-tab drawer-tab-left" onClick={() => setSheetOpen((o) => !o)} aria-expanded={sheetOpen}
          aria-label={sheetOpen ? 'Collapse character sheet' : 'Open character sheet'}>
          {sheetOpen ? '◂' : '▸'} {me.is_dm ? 'SHEETS' : 'SHEET'}
        </button>
        <div className="board-wrap">
          <Board
            me={me}
            users={users}
            characters={characters}
            elements={elements}
            strokes={strokes}
            tool={effectiveTool}
            setTool={setTool}
            selectedId={selectedId}
            setSelectedId={setSelectedId}
            drawColor={drawColor}
            drawWidth={drawWidth}
            characterVersion={charVersion}
            setElements={setElements}
            onOpenSheet={openSheet}
            emitPreview={(p) => emit('board:preview', p)}
            rulers={rulers}
            emitRuler={(r) => emit('board:ruler', r)}
            showGrid={showGrid}
            snapTokens={settings.snap_tokens}
            diagonalSqrt2={settings.diagonal_sqrt2}
            coverPenalty={settings.cover_penalty}
            pendingPlace={pendingPlace}
            onPlaced={() => setPendingPlace(null)}
            onEditMap={(id) => setMapMaker({ id })}
            combatRules={rules.combat}
            targeting={targeting}
            setTargeting={setTargeting}
            attacks={Object.values(attacks)}
            shots={shots}
            shotSounds={settings.weapon_sounds}
            onShotDone={onShotDone}
          />
          {Object.values(attacks).length > 0 && (
            <div className="attack-popups">
              {Object.values(attacks).map((p) => <AttackPopup key={p.user_id} preview={p} mine={p.user_id === me.id} />)}
            </div>
          )}
          <Dock
            me={me}
            users={users}
            characters={characters}
            tool={effectiveTool}
            setTool={setTool}
            selected={elements.find((e) => e.id === selectedId) ?? null}
            drawColor={drawColor}
            setDrawColor={setDrawColor}
            drawWidth={drawWidth}
            setDrawWidth={setDrawWidth}
            resources={resources}
            elements={elements}
            strokes={strokes}
            tokenPresets={tokenPresets}
            templatesVersion={templatesVersion}
            onOpenSheet={openSheet}
            onEditMap={(id) => setMapMaker({ id })}
          />
        </div>
        <button className="drawer-tab drawer-tab-right" onClick={() => setLogOpen((o) => !o)} aria-expanded={logOpen}
          aria-label={logOpen ? 'Collapse game log' : 'Open game log'}>
          {logOpen ? '▸' : '◂'} LOG
        </button>
        <LogDrawer me={me} messages={log} hidden={!logOpen} onLoadOlder={async () => {
          const older = await api.log(log[0]?.ts)
          setLog((l) => [...older.filter((o) => !l.some((x) => x.id === o.id)), ...l])
          return older.length
        }} />
      </div>

      {importOpen && me.is_dm && (
        <ImportDialog users={users} characters={characters} onClose={() => setImportOpen(false)}
          onDone={(c) => { setSheetId(c.id); setSheetOpen(true) }} />
      )}
      {adminOpen && (
        <SettingsDialog me={me} users={users} characters={characters} settings={settings} setSettings={setSettings}
          showGrid={showGrid} setShowGrid={setShowGrid} onMeChange={onMeChange} onClose={() => setAdminOpen(false)} />
      )}
      {profileOpen && (
        <div className="modal-backdrop" onClick={() => setProfileOpen(false)}>
          <div onClick={(e) => e.stopPropagation()}>
            <DoubleFrame className="profile-dialog" title="▸ WHO ARE YOU"
              right={<button className="frame-close" onClick={() => setProfileOpen(false)} aria-label="Close">✕</button>}>
              <div className="dialog-body">
                <ProfileForm me={me} submitLabel="SAVE ▸" onDone={(m) => { onMeChange(m); setProfileOpen(false) }} />
              </div>
            </DoubleFrame>
          </div>
        </div>
      )}
    </div>
  )
}
