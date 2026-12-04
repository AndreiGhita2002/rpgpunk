import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { useSocket } from '../socket'
import type { BoardElement, CharacterSummary, LogMessage, Me, Resource, Rules, Stroke, User } from '../types'
import Board, { type Tool } from '../components/Board'
import Dock from '../components/Dock'
import SheetDrawer from '../components/SheetDrawer'
import LogDrawer from '../components/LogDrawer'
import AdminPanel from '../components/AdminPanel'
import { ProfileForm } from './ProfileSetup'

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

  const [tool, setTool] = useState<Tool | null>(null)
  const [drawColor, setDrawColor] = useState(me.color)
  const [drawWidth, setDrawWidth] = useState(3)
  const [sheetOpen, setSheetOpen] = useState(true)
  const [logOpen, setLogOpen] = useState(true)
  const [adminOpen, setAdminOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [sheetId, setSheetId] = useState<string | null>(me.character_id)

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
    })
    api.log().then(setLog)
  }, [loadCharacters, loadResources])

  const bump = (id: string) => setCharVersion((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }))

  useSocket(
    {
      'log:new': (m: LogMessage) => setLog((l) => (l.some((x) => x.id === m.id) ? l : [...l, m])),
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
      'board:strokes:cleared': () => setStrokes([]),
      'character:updated': ({ id, summary }: { id: string; summary: CharacterSummary }) => {
        bump(id)
        setCharacters((cs) => cs.map((c) => (c.id === id ? summary : c)))
        setResources((rs) => rs.map((r) => (r.character_id === id ? { ...r, name: summary.handle || '(unnamed)' } : r)))
      },
      'character:created': () => {
        loadCharacters()
        loadResources()
      },
      'character:deleted': ({ id }: { id: string }) => {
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
    },
    loadAll,
  )

  // Tools can't stay on a DM-only tool if DM rights are removed mid-session.
  const effectiveTool: Tool | null = me.is_dm || tool === 'draw' || tool === 'delete' ? tool : null

  // Esc puts the tool down (unless you're typing somewhere).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof Element && e.target.closest('input, textarea, select')
      if (e.key === 'Escape' && !typing) setTool(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const openSheet = (id: string) => {
    setSheetId(id)
    setSheetOpen(true)
  }

  return (
    <div className={`screen screen-main ${me.is_dm ? 'is-dm' : 'is-player'}`}>
      <header className="topbar">
        <span className="topbar-title">RPGpunk</span>
        <button onClick={() => setSheetOpen((o) => !o)}>{sheetOpen ? '◀ sheet' : '▶ sheet'}</button>
        <span className="topbar-users">
          {users.map((u) => (
            <span key={u.id} className="topbar-user" style={{ color: u.color }}>{u.is_dm ? '★' : ''}{u.name}</span>
          ))}
        </span>
        <button onClick={() => setProfileOpen(true)} style={{ color: me.color }}>{me.name}</button>
        <button onClick={onLogout}>log out</button>
        <button onClick={() => setLogOpen((o) => !o)}>{logOpen ? 'log ▶' : 'log ◀'}</button>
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
          hidden={!sheetOpen}
        />
        <Board
          me={me}
          elements={elements}
          strokes={strokes}
          tool={effectiveTool}
          drawColor={drawColor}
          drawWidth={drawWidth}
          characterVersion={charVersion}
          setElements={setElements}
          onOpenSheet={openSheet}
        />
        <LogDrawer me={me} messages={log} hidden={!logOpen} />
      </div>

      <Dock
        me={me}
        tool={effectiveTool}
        setTool={setTool}
        drawColor={drawColor}
        setDrawColor={setDrawColor}
        drawWidth={drawWidth}
        setDrawWidth={setDrawWidth}
        resources={resources}
        strokes={strokes}
        onOpenAdmin={() => setAdminOpen(true)}
        onOpenSheet={openSheet}
      />

      {adminOpen && me.is_dm && (
        <AdminPanel me={me} users={users} characters={characters} onClose={() => setAdminOpen(false)} />
      )}
      {profileOpen && (
        <div className="modal-backdrop" onClick={() => setProfileOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <ProfileForm me={me} submitLabel="save" onDone={(m) => { onMeChange(m); setProfileOpen(false) }} />
          </div>
        </div>
      )}
    </div>
  )
}
