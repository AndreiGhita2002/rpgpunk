import { useState } from 'react'
import { api } from '../api'
import type { BoardElement, CharacterSummary, Me, Resource, Stroke, TokenPreset, User } from '../types'
import { RESOURCE_MIME, TOKEN_MIME, type Tool } from './Board'
import GridMapView from '../map/GridMapView'
import TokenDialog from './TokenDialog'
import NpcBox from './npc/NpcBox'
import { THREAT_NAMES } from './npc/NpcCard'

interface Props {
  me: Me
  users: User[]
  characters: CharacterSummary[]
  tool: Tool | null
  setTool: (t: Tool | null) => void
  selected: BoardElement | null
  drawColor: string
  setDrawColor: (c: string) => void
  drawWidth: number
  setDrawWidth: (w: number) => void
  resources: Resource[]
  elements: BoardElement[]
  strokes: Stroke[]
  /** DM: reusable tokens for the TOKENS tray */
  tokenPresets: TokenPreset[]
  /** bumps when NPC templates change (the NPC Box refetches) */
  templatesVersion: number
  onOpenSheet: (characterId: string) => void
  /** open a grid map in the map maker */
  onEditMap: (resourceId: string) => void
}

const WIDTHS = [2, 4, 8, 16]
const INKS = ['#ffd319', '#ff2a6d', '#00f0ff', '#05ffa1', '#e6e1f0']
// NPCS: the NPCs we track (sheets with HP, like PCS); TOKENS: plain tokens for everyone not worth tracking
const TABS = ['MAPS', 'PCS', 'NPCS', 'TOKENS', 'MEDIA', 'DOCS'] as const
type Tab = (typeof TABS)[number]
type UploadTab = 'MAPS' | 'MEDIA' | 'DOCS'
const ACCEPT: Record<UploadTab, string> = {
  MAPS: 'image/png,image/jpeg,image/webp,image/gif',
  MEDIA: 'image/*,video/mp4,video/webm,audio/mpeg,audio/ogg',
  DOCS: 'application/pdf,text/plain,text/markdown',
}
const isUploadTab = (t: Tab): t is UploadTab => t in ACCEPT
const MAX_UPLOAD = 25 * 1024 * 1024
const TRAY_KEY = 'rpgpunk.trayOpen'

function tabOf(r: Resource, characters: CharacterSummary[]): Tab {
  if (r.type === 'sheet') return characters.find((c) => c.id === r.character_id)?.kind === 'pc' ? 'PCS' : 'NPCS'
  if (r.map) return 'MAPS'
  if (r.type === 'pdf' || r.type === 'text') return 'DOCS'
  return 'MEDIA'
}
const KIND: Record<string, [string, string]> = {
  image: ['IMG', 'var(--pink)'], gif: ['GIF', 'var(--pink)'], video: ['VID', 'var(--pink)'], audio: ['AUD', 'var(--pink)'],
  pdf: ['PDF', 'var(--green)'], text: ['TXT', 'var(--green)'],
}

const DM_TOOLS: [Tool, string, string, string][] = [
  ['draw', '✎', 'D', 'Draw'], ['erase', '◌', 'E', 'Eraser: rub out drawings'], ['ruler', '⟷', 'M', 'Ruler: drag tile to tile'], ['grab', '✥', 'G', 'Grab / move'], ['resize', '⤡', 'R', 'Resize (shift keeps the shape)'],
  ['rotate', '⟳', 'T', 'Rotate (shift snaps 15°)'], ['delete', '⌫', 'X', 'Delete from board'],
]

/** Bottom-centre dock (DMView / NetrunnerSheet artboards): tools for everyone, the asset tray for the DM. */
export default function Dock(p: Props) {
  return p.me.is_dm ? <DmDock {...p} /> : <PlayerDock {...p} />
}

function ToolButton({ t, glyph, keyName, label, tool, setTool }: { t: Tool; glyph: string; keyName: string; label: string; tool: Tool | null; setTool: (t: Tool | null) => void }) {
  return (
    <button className={`dock-tool ${tool === t ? 'active' : ''}`} aria-pressed={tool === t} aria-label={label} title={`${label} (${keyName})`}
      onClick={() => setTool(tool === t ? null : t)}>
      <span className="dock-glyph">{glyph}</span><span className="dock-key">{keyName}</span>
    </button>
  )
}

function StrokeTools({ p }: { p: Props }) {
  const mine = p.strokes.filter((s) => s.user_id === p.me.id)
  return (
    <>
      <div className="dock-widths" role="group" aria-label="Pen width">
        {WIDTHS.map((w) => (
          <button key={w} className={`dock-wbtn ${p.drawWidth === w ? 'on' : ''}`} aria-pressed={p.drawWidth === w} aria-label={`Pen width ${w}`}
            title={`pen width ${w}`} onClick={() => p.setDrawWidth(w)}>
            <span style={{ height: Math.min(w, 12), background: p.me.is_dm ? p.drawColor : p.me.color }} />
          </button>
        ))}
      </div>
      <button className="dock-text" disabled={!mine.length} title="undo your last stroke"
        onClick={() => api.deleteStroke(mine[mine.length - 1].id)}>⟲ undo</button>
      <button className="dock-text" disabled={!mine.length} onClick={() => api.clearMyStrokes()}>⌫ clear mine</button>
      {p.me.is_dm && (
        <button className="dock-text danger" disabled={!p.strokes.length}
          onClick={() => confirm("Clear everyone's drawings?") && api.clearStrokes()}>clear all</button>
      )}
    </>
  )
}

function PlayerDock(p: Props) {
  return (
    <nav className="dock dock-player" aria-label="Board tools" style={{ '--own': p.me.color } as React.CSSProperties}>
      <ToolButton t="draw" glyph="✎" keyName="D" label="Draw" tool={p.tool} setTool={p.setTool} />
      <ToolButton t="ruler" glyph="⟷" keyName="M" label="Ruler: drag tile to tile" tool={p.tool} setTool={p.setTool} />
      <ToolButton t="erase" glyph="◌" keyName="E" label="Eraser: rub out your drawings" tool={p.tool} setTool={p.setTool} />
      <span className="dock-swatch-own" style={{ background: p.me.color }} title="your ink is your colour" />
      <StrokeTools p={p} />
    </nav>
  )
}

function DmDock(p: Props) {
  const { selected } = p
  const [tab, setTab] = useState<Tab>('MAPS')
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(TRAY_KEY) !== '0' } catch { return true }
  })
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  // the + Token dialog: 'new', or a preset to edit
  const [tokenDialog, setTokenDialog] = useState<TokenPreset | 'new' | null>(null)
  const [npcBox, setNpcBox] = useState(false)

  const toggleTray = () => {
    setOpen((o) => {
      try { localStorage.setItem(TRAY_KEY, o ? '0' : '1') } catch { /* ignore */ }
      return !o
    })
  }

  const upload = async (files: FileList | null) => {
    if (!files) return
    setUploading(true)
    setError('')
    try {
      for (const f of Array.from(files)) {
        if (f.size > MAX_UPLOAD) throw new Error(`${f.name} is over 25 MB`)
        await api.upload(f, { map: tab === 'MAPS' })
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setUploading(false)
    }
  }

  // NPC sheets are listed from the characters (active ones), not as sheet resources
  const items = p.resources.filter((r) => tabOf(r, p.characters) === tab && tab !== 'NPCS')
  const npcs = p.characters.filter((c) => c.kind === 'npc' && c.npc?.active !== false)
    .sort((a, b) => (a.handle || '').localeCompare(b.handle || ''))
  const players = p.users.filter((u) => !u.is_dm && u.name)

  return (
    <nav className="dock dock-dm" aria-label="Board tools and assets">
      <div className="dock-tabs">
        {open && TABS.map((t) => (
          <button key={t} className={`dock-tab ${tab === t ? 'on' : ''}`} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>
        ))}
        {open && isUploadTab(tab) && (
          <label className="dock-upload" title={tab === 'MAPS' ? 'upload images as maps' : 'png, jpg, gif, webp, pdf, video, audio, text — 25 MB max'}>
            {uploading ? 'uploading…' : '⇪ upload'}
            <input type="file" multiple hidden accept={ACCEPT[tab]} onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
          </label>
        )}
        <button className="dock-tray-toggle" aria-expanded={open} onClick={toggleTray} title={open ? 'hide the asset tray' : 'show the asset tray'}>
          {open ? '▾ tray' : '▴ ASSETS'}
        </button>
      </div>
      {open && (
        <div className="dock-assets">
          {error && <span className="dock-error" role="alert">✕ {error}</span>}
          {tab === 'PCS' && players.map((u) => {
            const ch = p.characters.find((c) => c.id === u.character_id)
            const onBoard = p.elements.some((e) => e.token?.kind === 'pc' && e.token.user_id === u.id)
            return (
              <Thumb key={u.id} kind={`■ ${onBoard ? 'ON BOARD' : 'TOKEN'}`} color={u.color} name={ch?.handle && ch.handle !== u.name ? `${ch.handle} · ${u.name}` : u.name}
                image={ch?.image ?? undefined}
                title={`${u.name}'s token: drag onto the board${onBoard ? ' (moves the one already there)' : ''}`}
                onDragStart={(e) => e.dataTransfer.setData(TOKEN_MIME, JSON.stringify({ kind: 'pc', user_id: u.id }))} />
            )
          })}
          {tab === 'PCS' && !players.length && <span className="hint dock-empty">no players yet — add them in SETTINGS</span>}
          {tab === 'NPCS' && npcs.map((c) => {
            const owner = p.users.find((u) => u.id === c.owner_id)
            const onBoard = p.elements.filter((e) => e.token?.kind === 'sheet' && e.token.character_id === c.id).length
            return (
              <Thumb key={c.id} kind={`${c.npc ? THREAT_NAMES[c.npc.threat] : 'NPC'}${onBoard ? ` · ON BOARD${onBoard > 1 ? ` ×${onBoard}` : ''}` : ''}`}
                color={owner?.color ?? 'var(--magenta)'} name={c.handle || '(unnamed)'} image={c.image ?? undefined}
                title={`${c.handle}${c.npc?.type && c.npc.type !== c.handle ? ` (${c.npc.type})` : ''}: drag its token onto the board, double-click to open its card`}
                onDragStart={(e) => e.dataTransfer.setData(TOKEN_MIME, JSON.stringify({ kind: 'sheet', character_id: c.id }))}
                onOpen={() => p.onOpenSheet(c.id)}>
                <button aria-label={`Open ${c.handle}`} title="open its card" onClick={() => p.onOpenSheet(c.id)}>✎</button>
              </Thumb>
            )
          })}
          {tab === 'NPCS' && <button className="thumb thumb-new" onClick={() => setNpcBox(true)} title="the NPC Box: the book's NPCs and your saved ones">+ NPC</button>}
          {tab === 'TOKENS' && (
            <>
              <Thumb kind="☠ ENEMY" color="var(--magenta)" name="token" title="enemy token: drag onto the board"
                onDragStart={(e) => e.dataTransfer.setData(TOKEN_MIME, JSON.stringify({ kind: 'enemy' }))} />
              {p.tokenPresets.map((t) => (
                <Thumb key={t.id} kind="TOKEN" color={t.color} name={t.label || 'token'}
                  preview={<span className="thumb-token-icon" style={{ color: t.color }} aria-hidden="true">{t.icon}</span>}
                  title={`${t.label || 'NPC'} token: drag onto the board, double-click to edit`}
                  onDragStart={(e) => e.dataTransfer.setData(TOKEN_MIME, JSON.stringify({ kind: 'enemy', label: t.label, icon: t.icon, color: t.color }))}
                  onOpen={() => setTokenDialog(t)}>
                  <button aria-label={`Edit token ${t.label || t.icon}`} title="edit token" onClick={() => setTokenDialog(t)}>✎</button>
                  <button className="danger" aria-label={`Delete token ${t.label || t.icon}`} title="delete from the tray (placed ones stay)"
                    onClick={() => confirm(`Delete the ${t.label || t.icon} token from the tray? Ones on the board stay.`) && api.deleteTokenPreset(t.id)}>✕</button>
                </Thumb>
              ))}
            </>
          )}
          {items.map((r) => {
            const ch = r.type === 'sheet' ? p.characters.find((c) => c.id === r.character_id) : undefined
            const owner = ch && p.users.find((u) => u.id === ch.owner_id)
            const [kind, color] = r.map ? ['MAP', 'var(--cyan)'] : r.type === 'sheet'
              ? ch?.kind === 'pc' ? [ch.draft ? 'PC · DRAFT' : 'PC', owner?.color ?? 'var(--pink)'] : ['NPC', 'var(--magenta)']
              : KIND[r.type] ?? [r.type.toUpperCase(), 'var(--muted)']
            return (
              <Thumb key={r.id} kind={r.grid ? `MAP · ${r.grid.cols}×${r.grid.rows}` : kind} color={color} name={r.name} image={r.type === 'image' || r.type === 'gif' ? r.url : undefined}
                preview={r.grid && <GridMapView map={r.grid} className="thumb-map" />}
                title={ch?.draft
                  ? `${r.name}: still being created by ${owner?.name ?? 'its player'} — double-click to open; it can go on the board once they're done`
                  : `${r.name}: drag onto the board${r.type === 'sheet' ? ', double-click to open' : r.type === 'gridmap' ? ', double-click to edit' : ''}`}
                onDragStart={(e) => (ch?.draft ? e.preventDefault() : e.dataTransfer.setData(RESOURCE_MIME, r.id))}
                onOpen={r.type === 'sheet' ? () => p.onOpenSheet(r.character_id!) : r.type === 'gridmap' ? () => p.onEditMap(r.id) : undefined}>
                {r.type === 'sheet' ? (
                  <button aria-label={`Open ${r.name}`} title="open sheet" onClick={() => p.onOpenSheet(r.character_id!)}>✎</button>
                ) : r.type === 'gridmap' ? (
                  <>
                    <button aria-label={`Edit map ${r.name}`} title="edit map" onClick={() => p.onEditMap(r.id)}>✎</button>
                    <button className="danger" aria-label={`Delete ${r.name}`} title="delete from the tray (and the board)"
                      onClick={() => confirm(`Delete ${r.name} from the tray and the board?`) && api.deleteResource(r.id)}>✕</button>
                  </>
                ) : (
                  <>
                    <button aria-label={`Rename ${r.name}`} title="rename" onClick={() => { const n = prompt('Rename', r.name); if (n) api.renameResource(r.id, n) }}>✎</button>
                    {(r.type === 'image' || r.type === 'gif') && (
                      <button aria-label={r.map ? `Move ${r.name} to media` : `Use ${r.name} as a map`} title={r.map ? 'move to MEDIA (no map frame)' : 'use as a map (cyan frame)'}
                        onClick={() => api.setResourceMap(r.id, !r.map)}>{r.map ? '◧' : '▦'}</button>
                    )}
                    <button className="danger" aria-label={`Delete ${r.name}`} title="delete from the tray (and the board)"
                      onClick={() => confirm(`Delete ${r.name} from the tray and the board?`) && api.deleteResource(r.id)}>✕</button>
                  </>
                )}
              </Thumb>
            )
          })}
          {tab === 'TOKENS' && <button className="thumb thumb-new thumb-new-token" onClick={() => setTokenDialog('new')}
            title="a reusable token: pick its icon and colour">+ Token</button>}
          {!items.length && isUploadTab(tab) && (
            <span className="hint dock-empty">
              {tab === 'MAPS' ? 'no maps yet — build one in MAP MAKER, or ⇪ upload an image to use as a map' : tab === 'DOCS' ? 'no documents yet — ⇪ upload a PDF' : 'no media yet — ⇪ upload images, gifs, video or audio'}
            </span>
          )}
        </div>
      )}
      <div className="dock-row">
        {DM_TOOLS.map(([t, glyph, key, label]) => (
          <ToolButton key={t} t={t} glyph={glyph} keyName={key} label={label} tool={p.tool} setTool={p.setTool} />
        ))}
        <button className="dock-tool" disabled={!selected} aria-label="Bring forward" title="Bring forward (]) — select something first"
          onClick={(e) => selected && api.updateElement(selected.id, { z: e.shiftKey ? 'top' : 'up' })}>
          <span className="dock-glyph">⇡</span><span className="dock-key">]</span>
        </button>
        <button className="dock-tool" disabled={!selected} aria-label="Send back" title="Send back ([) — select something first"
          onClick={(e) => selected && api.updateElement(selected.id, { z: e.shiftKey ? 'bottom' : 'down' })}>
          <span className="dock-glyph">⇣</span><span className="dock-key">[</span>
        </button>
        <div className="dock-inks">
          {INKS.map((c) => (
            <button key={c} className={`ink ${p.drawColor.toLowerCase() === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Ink ${c}`}
              aria-pressed={p.drawColor.toLowerCase() === c} onClick={() => { p.setDrawColor(c); p.setTool('draw') }} />
          ))}
          <label className={`ink ink-custom ${INKS.includes(p.drawColor.toLowerCase()) ? '' : 'on'}`} title="any colour"
            style={INKS.includes(p.drawColor.toLowerCase()) ? undefined : { background: p.drawColor }}>
            <span className="sr-only">Custom ink colour</span>
            <input type="color" value={p.drawColor} onChange={(e) => { p.setDrawColor(e.target.value); p.setTool('draw') }} />
          </label>
          <span className="dock-ink-hex">{p.drawColor}</span>
        </div>
        <StrokeTools p={p} />
      </div>
      {tokenDialog && <TokenDialog preset={tokenDialog === 'new' ? undefined : tokenDialog} onClose={() => setTokenDialog(null)} />}
      {npcBox && <NpcBox version={p.templatesVersion} onClose={() => setNpcBox(false)} onSpawned={(s) => { setNpcBox(false); p.onOpenSheet(s.id) }} />}
    </nav>
  )
}

function Thumb({ kind, color, name, image, preview, title, onDragStart, onOpen, children }: {
  kind: string
  color: string
  name: string
  image?: string
  preview?: React.ReactNode
  title: string
  onDragStart: (e: React.DragEvent) => void
  onOpen?: () => void
  children?: React.ReactNode
}) {
  return (
    <div className="thumb" draggable title={title}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'copy'; onDragStart(e) }}
      onDoubleClick={onOpen}>
      {image && <img className="thumb-img" src={image} alt="" draggable={false} />}
      {preview}
      <span className="thumb-kind" style={{ color }}>{kind}</span>
      <span className="thumb-name">{name}</span>
      {children && <span className="thumb-actions">{children}</span>}
    </div>
  )
}
