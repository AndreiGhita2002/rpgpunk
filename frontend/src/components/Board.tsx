import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { SegBar } from '../theme/primitives'
// pdf.js is big; only load it once a PDF is actually on the board
const PdfView = lazy(() => import('./PdfView'))
import type { BoardElement, CharacterSummary, Me, Sheet, Stroke, User } from '../types'

export type Tool = 'draw' | 'grab' | 'resize' | 'rotate' | 'delete'

/** The world is WORLD x WORLD px; element coordinates are world coordinates. */
export const WORLD = 8000
export const RESOURCE_MIME = 'application/x-rpgpunk-resource'
/** JSON ``{kind: 'pc' | 'enemy', user_id?}`` */
export const TOKEN_MIME = 'application/x-rpgpunk-token'

const MIN_ZOOM = 0.25
const MAX_ZOOM = 4
const MIN_SIZE = 10
const PREVIEW_MS = 50 // live drag sync, ~20/s
const VIEW_KEY = 'rpgpunk.view'

export interface View { x: number; y: number; zoom: number }

export interface BoardPreview { id: string; x?: number; y?: number; w?: number; h?: number; rotation?: number }

interface Props {
  me: Me
  users: User[]
  characters: CharacterSummary[]
  elements: BoardElement[]
  strokes: Stroke[]
  /** null = no tool: the board is just for looking at (and panning) */
  tool: Tool | null
  setTool: (t: Tool | null) => void
  selectedId: string | null
  setSelectedId: (id: string | null) => void
  drawColor: string
  drawWidth: number
  /** bumps when any character changes, so sheet cards refetch */
  characterVersion: Record<string, number>
  setElements: React.Dispatch<React.SetStateAction<BoardElement[]>>
  onOpenSheet: (characterId: string) => void
  /** live geometry while the DM drags (relayed by the server, never stored) */
  emitPreview: (p: BoardPreview) => void
}

type Corner = 'nw' | 'ne' | 'sw' | 'se'
const CORNERS: Corner[] = ['nw', 'ne', 'sw', 'se']

interface Drag {
  kind: 'move' | 'resize' | 'rotate'
  corner: Corner // which corner is being dragged (resize only)
  id: string
  startX: number
  startY: number
  /** rotate only: pointer angle (deg) around the element centre when the drag started */
  startAngle: number
  orig: { x: number; y: number; w: number; h: number; rotation: number }
  lastSent: number
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const rad = (deg: number) => (deg * Math.PI) / 180
const rot = ([x, y]: [number, number], deg: number): [number, number] => {
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg))
  return [x * c - y * s, x * s + y * c]
}

/**
 * New geometry when dragging ``corner`` by world delta (dx, dy). Works for rotated elements too
 * (CSS rotates around the centre): the delta is taken in the element's own frame and the opposite
 * corner stays put. ``keepAspect`` (Shift) scales both sides by the same factor.
 */
function resized(o: Drag['orig'], corner: Corner, dx: number, dy: number, keepAspect: boolean) {
  const west = corner === 'nw' || corner === 'sw'
  const north = corner === 'nw' || corner === 'ne'
  const [ldx, ldy] = rot([dx, dy], -o.rotation)
  let w = Math.max(MIN_SIZE, west ? o.w - ldx : o.w + ldx)
  let h = Math.max(MIN_SIZE, north ? o.h - ldy : o.h + ldy)
  if (keepAspect) {
    const f = Math.max(w / o.w, h / o.h, MIN_SIZE / Math.min(o.w, o.h))
    w = o.w * f
    h = o.h * f
  }
  // opposite corner, relative to the centre, before and after
  const anchorBefore = rot([(west ? o.w : 0) - o.w / 2, (north ? o.h : 0) - o.h / 2], o.rotation)
  const anchorAfter = rot([(west ? w : 0) - w / 2, (north ? h : 0) - h / 2], o.rotation)
  const cx = o.x + o.w / 2 + anchorBefore[0] - anchorAfter[0]
  const cy = o.y + o.h / 2 + anchorBefore[1] - anchorAfter[1]
  return { x: cx - w / 2, y: cy - h / 2, w, h }
}

/** Axis-aligned bounds of a (possibly rotated) element, in world coordinates. */
function bounds(el: BoardElement) {
  const cx = el.x + el.w / 2, cy = el.y + el.h / 2
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => rot([(sx * el.w) / 2, (sy * el.h) / 2], el.rotation || 0))
  const xs = pts.map((p) => cx + p[0]), ys = pts.map((p) => cy + p[1])
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
}

function loadView(): View {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) || '')
    if ([v.x, v.y, v.zoom].every((n) => typeof n === 'number' && isFinite(n))) return { ...v, zoom: clamp(v.zoom, MIN_ZOOM, MAX_ZOOM) }
  } catch { /* first visit, or storage blocked */ }
  return { x: 0, y: 0, zoom: 1 }
}

const isTyping = (t: EventTarget | null) =>
  t instanceof Element && !!t.closest('input, textarea, select, [contenteditable="true"]')

/** Pointer-downs on these never start a pan (they have their own job). */
const INTERACTIVE = 'button, input, select, textarea, a, video, audio, iframe, .resize-handle, .board-toolbar'

/**
 * The main board: a WORLD x WORLD surface you pan (space-drag, middle mouse, or drag empty space)
 * and zoom (wheel, 25-400%). The DM places, selects, moves, resizes, rotates, layers, hides and
 * deletes elements; everyone draws.
 */
export default function Board(props: Props) {
  const { me, users, characters, elements, strokes, tool, setTool, selectedId, setSelectedId, drawColor, drawWidth, characterVersion, setElements, onOpenSheet, emitPreview } = props
  const viewportRef = useRef<HTMLDivElement>(null)
  const [view, setViewState] = useState<View>(loadView)
  const viewRef = useRef(view)
  const [drawing, setDrawing] = useState<[number, number][] | null>(null)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [panning, setPanning] = useState(false)
  const drag = useRef<Drag | null>(null)
  const pan = useRef<{ startX: number; startY: number; orig: View } | null>(null)
  const isDm = me.is_dm
  const selectTools = isDm && (tool === 'grab' || tool === 'resize' || tool === 'rotate')
  const selected = selectTools ? elements.find((e) => e.id === selectedId) ?? null : null

  const setView = useCallback((v: View) => {
    viewRef.current = v
    setViewState(v)
  }, [])
  useEffect(() => {
    const t = setTimeout(() => {
      try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)) } catch { /* ignore */ }
    }, 300)
    return () => clearTimeout(t)
  }, [view])

  // selection only lives while a selecting tool is in hand
  useEffect(() => {
    if (!selectTools && selectedId) setSelectedId(null)
  }, [selectTools, selectedId, setSelectedId])

  const toWorld = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = viewportRef.current!.getBoundingClientRect()
    const v = viewRef.current
    return [(e.clientX - r.left - v.x) / v.zoom, (e.clientY - r.top - v.y) / v.zoom]
  }

  /** Zoom to ``z`` keeping the viewport point (px, py) fixed. */
  const zoomAt = useCallback((z: number, px: number, py: number) => {
    const v = viewRef.current
    const zoom = clamp(z, MIN_ZOOM, MAX_ZOOM)
    const k = zoom / v.zoom
    setView({ zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k })
  }, [setView])
  const zoomCentre = (z: number) => {
    const r = viewportRef.current!.getBoundingClientRect()
    zoomAt(z, r.width / 2, r.height / 2)
  }

  // wheel zoom needs a non-passive native listener so it can stop the page scrolling
  useEffect(() => {
    const vp = viewportRef.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = vp.getBoundingClientRect()
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      // trackpad pinch arrives as ctrl+wheel with small deltas
      const speed = e.ctrlKey ? 0.01 : 0.0015
      zoomAt(viewRef.current.zoom * Math.exp(-dy * speed), e.clientX - r.left, e.clientY - r.top)
    }
    vp.addEventListener('wheel', onWheel, { passive: false })
    return () => vp.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  // ---- keyboard: only while the board (or the dock, or nothing) has focus, never while typing
  const keyState = useRef({ tool, selected, isDm })
  keyState.current = { tool, selected, isDm }
  useEffect(() => {
    const active = (t: EventTarget | null) => {
      if (isTyping(t)) return false
      const a = document.activeElement
      return !a || a === document.body || !!a.closest('.board, .dock')
    }
    const onDown = (e: KeyboardEvent) => {
      if (!active(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const { tool, selected, isDm } = keyState.current
      const toggle = (t: Tool) => setTool(tool === t ? null : t)
      if (e.code === 'Space') {
        e.preventDefault()
        setSpaceHeld(true)
        return
      }
      if (e.key === 'Escape') {
        if (selected) setSelectedId(null)
        else setTool(null)
        return
      }
      if (e.repeat) return
      const k = e.key.toLowerCase()
      if (k === 'd') toggle('draw')
      else if ((k === 'x' || e.key === 'Delete' || e.key === 'Backspace') && selected) api.deleteElement(selected.id)
      else if (k === 'x') toggle('delete')
      else if (!isDm) return
      else if (k === 'g') toggle('grab')
      else if (k === 'r') toggle('resize')
      else if (k === 't') toggle('rotate')
      else if ((e.code === 'BracketRight' || e.key === ']' || e.key === '}') && selected) api.updateElement(selected.id, { z: e.shiftKey ? 'top' : 'up' })
      else if ((e.code === 'BracketLeft' || e.key === '[' || e.key === '{') && selected) api.updateElement(selected.id, { z: e.shiftKey ? 'bottom' : 'down' })
      else if (k === 'h' && selected) api.updateElement(selected.id, { hidden: !selected.hidden })
      else return
      e.preventDefault()
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false)
    }
    const onBlur = () => setSpaceHeld(false)
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [setTool, setSelectedId])

  // ---- panning: middle mouse, space + drag, or dragging empty space / an element nothing else wants
  const onViewportDown = (e: React.PointerEvent) => {
    const target = e.target as Element
    if (!isTyping(target) && !target.closest(INTERACTIVE)) viewportRef.current!.focus({ preventScroll: true })
    const wantsPan = e.button === 1 || (e.button === 0 && (spaceHeld || !target.closest(INTERACTIVE)))
    if (e.button === 0 && !spaceHeld && selectedId && !target.closest('.board-toolbar')) setSelectedId(null)
    if (!wantsPan) return
    e.preventDefault()
    viewportRef.current!.setPointerCapture(e.pointerId)
    pan.current = { startX: e.clientX, startY: e.clientY, orig: viewRef.current }
    setPanning(true)
  }
  const onViewportMove = (e: React.PointerEvent) => {
    const p = pan.current
    if (!p) return
    setView({ ...p.orig, x: p.orig.x + e.clientX - p.startX, y: p.orig.y + e.clientY - p.startY })
  }
  const onViewportUp = () => {
    pan.current = null
    setPanning(false)
  }

  // ---- drawing (everyone)
  const onDrawDown = (e: React.PointerEvent) => {
    if (tool !== 'draw' || e.button !== 0 || spaceHeld) return
    e.stopPropagation()
    ;(e.target as Element).setPointerCapture(e.pointerId)
    setDrawing([toWorld(e)])
  }
  const onDrawMove = (e: React.PointerEvent) => {
    if (!drawing) return
    const p = toWorld(e)
    const last = drawing[drawing.length - 1]
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 2 / viewRef.current.zoom) setDrawing([...drawing, p])
  }
  const onDrawUp = async () => {
    if (!drawing) return
    const pts = drawing.length === 1 ? [drawing[0], [drawing[0][0] + 0.1, drawing[0][1]] as [number, number]] : drawing
    setDrawing(null)
    await api.addStroke(pts, drawWidth, isDm ? drawColor : undefined)
    // the stroke arrives back over the socket
  }

  // ---- DM: select / move / resize / rotate / delete elements
  // Grab: drag the body to move, a corner of the selection to resize from that corner.
  // Resize: dragging anywhere on the element resizes from the bottom-right corner.
  const startDrag = (e: React.PointerEvent, el: BoardElement, kind: Drag['kind'], corner: Corner = 'se') => {
    e.preventDefault()
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    const [px, py] = toWorld(e)
    const startAngle = (Math.atan2(py - (el.y + el.h / 2), px - (el.x + el.w / 2)) * 180) / Math.PI
    drag.current = {
      kind, corner, id: el.id, startX: e.clientX, startY: e.clientY, startAngle, lastSent: 0,
      orig: { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation || 0 },
    }
  }
  // Players: only their own character's token, and only moving it.
  const ownsToken = (el: BoardElement) => !isDm && el.token?.kind === 'pc' && el.token.user_id === me.id
  const onElementDown = (e: React.PointerEvent, el: BoardElement) => {
    if (e.button !== 0 || spaceHeld) return
    if (!isDm) {
      if (ownsToken(el) && tool !== 'draw' && tool !== 'delete') startDrag(e, el, 'move')
      return
    }
    if ((e.target as Element).closest('button, input, select, a')) return
    if (tool === 'delete') {
      e.stopPropagation()
      api.deleteElement(el.id)
      return
    }
    if (!selectTools) return
    setSelectedId(el.id)
    startDrag(e, el, tool === 'grab' ? 'move' : tool === 'resize' ? 'resize' : 'rotate')
  }
  const onHandleDown = (e: React.PointerEvent, el: BoardElement, corner: Corner) => {
    if (e.button === 0) startDrag(e, el, 'resize', corner)
  }
  const onElementMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const z = viewRef.current.zoom
    const dx = (e.clientX - d.startX) / z
    const dy = (e.clientY - d.startY) / z
    let next
    if (d.kind === 'move') next = { x: d.orig.x + dx, y: d.orig.y + dy }
    else if (d.kind === 'resize') next = resized(d.orig, d.corner, dx, dy, e.shiftKey)
    else {
      // angle of the pointer around the element centre; Shift snaps to 15°
      const [px, py] = toWorld(e)
      const a = (Math.atan2(py - (d.orig.y + d.orig.h / 2), px - (d.orig.x + d.orig.w / 2)) * 180) / Math.PI
      let r = d.orig.rotation + a - d.startAngle
      if (e.shiftKey) r = Math.round(r / 15) * 15
      next = { rotation: ((r % 360) + 360) % 360 }
    }
    setElements((els) => els.map((el) => (el.id === d.id ? { ...el, ...next } : el)))
    const now = performance.now()
    if (now - d.lastSent >= PREVIEW_MS) {
      d.lastSent = now
      emitPreview({ id: d.id, ...next })
    }
  }
  const onElementUp = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const el = elements.find((x) => x.id === d.id)
    if (!el) return
    const o = d.orig
    if (d.kind === 'move') {
      if (el.x !== o.x || el.y !== o.y) api.updateElement(el.id, { x: el.x, y: el.y })
    } else if (d.kind === 'resize') {
      if (el.w !== o.w || el.h !== o.h || el.x !== o.x || el.y !== o.y) api.updateElement(el.id, { x: el.x, y: el.y, w: el.w, h: el.h })
    } else if (el.rotation !== o.rotation) api.updateElement(el.id, { rotation: el.rotation })
  }

  // ---- drop from the dock's asset tray (or a sheet's ⇲ handle)
  const onDragOver = (e: React.DragEvent) => {
    if (isDm && (e.dataTransfer.types.includes(RESOURCE_MIME) || e.dataTransfer.types.includes(TOKEN_MIME))) e.preventDefault()
  }
  const onDrop = (e: React.DragEvent) => {
    if (!isDm) return
    const [x, y] = toWorld(e)
    const rid = e.dataTransfer.getData(RESOURCE_MIME)
    const token = e.dataTransfer.getData(TOKEN_MIME)
    if (!rid && !token) return
    e.preventDefault()
    if (rid) api.placeElement(rid, Math.round(x), Math.round(y))
    else api.placeToken(JSON.parse(token), Math.round(x - 20), Math.round(y - 20))
  }

  const onStrokeClick = (s: Stroke) => {
    if (tool === 'delete' && (isDm || s.user_id === me.id)) api.deleteStroke(s.id)
  }

  const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ')
  const userColor = (id?: string) => users.find((u) => u.id === id)?.color ?? 'var(--muted)'

  const cls = [
    'board', `board-tool-${tool ?? 'none'}`,
    selectTools || (isDm && tool === 'delete') ? 'board-editing' : '',
    spaceHeld ? 'board-space' : '', panning ? 'board-panning' : '',
  ].join(' ')

  return (
    <div
      ref={viewportRef}
      className={cls}
      tabIndex={0}
      aria-label="Game board"
      onPointerDown={onViewportDown}
      onPointerMove={onViewportMove}
      onPointerUp={onViewportUp}
      onPointerCancel={onViewportUp}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <div
        className="board-world"
        style={{
          width: WORLD, height: WORLD,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
          '--inv': 1 / view.zoom,
        } as React.CSSProperties}
      >
        {elements.map((el) => {
          const isSel = selected?.id === el.id
          const kind = el.token ? `token-${el.token.kind}` : el.resource?.map ? 'map' : el.resource?.type ?? 'missing'
          return (
            <div
              key={el.id}
              className={`board-element board-element-${kind} ${el.hidden ? 'is-hidden' : ''} ${isSel ? 'is-selected' : ''} ${ownsToken(el) ? 'is-mine' : ''}`}
              data-element-id={el.id}
              style={{ left: el.x, top: el.y, width: el.w, height: el.h, zIndex: el.z, transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined }}
              onPointerDown={(e) => onElementDown(e, el)}
              onPointerMove={onElementMove}
              onPointerUp={onElementUp}
              onDoubleClick={() => el.resource?.type === 'sheet' && onOpenSheet(el.resource.character_id!)}
            >
              <div className="element-body">
                <ElementContent
                  el={el}
                  isDm={isDm}
                  tokenColor={userColor(el.token?.user_id)}
                  tokenName={users.find((u) => u.id === el.token?.user_id)?.name}
                  version={characterVersion[el.resource?.character_id ?? ''] ?? 0}
                  onPageChange={isDm ? (page) => {
                    setElements((els) => els.map((x) => (x.id === el.id ? { ...x, page } : x)))
                    api.updateElement(el.id, { page })
                  } : undefined}
                />
              </div>
              {el.hidden && isDm && <span className="hidden-tag">◌ hidden from players</span>}
              {isSel && CORNERS.map((c) => (
                <div key={c} className={`resize-handle resize-handle-${c}`} onPointerDown={(e) => onHandleDown(e, el, c)} />
              ))}
            </div>
          )
        })}

        {/* Strokes sit above elements. The SVG only captures pointer events while drawing. */}
        <svg
          className="board-strokes"
          width={WORLD}
          height={WORLD}
          style={{ pointerEvents: tool === 'draw' && !spaceHeld ? 'all' : 'none' }}
          onPointerDown={onDrawDown}
          onPointerMove={onDrawMove}
          onPointerUp={onDrawUp}
        >
          {strokes.map((s) => (
            <path
              key={s.id}
              d={path(s.points)}
              stroke={s.color}
              strokeWidth={s.width}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ pointerEvents: tool === 'delete' ? 'stroke' : 'none' }}
              onClick={() => onStrokeClick(s)}
            />
          ))}
          {drawing && (
            <path d={path(drawing)} stroke={isDm ? drawColor : me.color} strokeWidth={drawWidth} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          )}
        </svg>
      </div>

      {selected && <SelectionToolbar el={selected} view={view} users={users} characters={characters} onOpenSheet={onOpenSheet} />}

      <div className="board-zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button aria-label="Zoom out" onClick={() => zoomCentre(view.zoom / 1.25)}>−</button>
        <button className="zoom-pct" aria-label="Reset zoom to 100%" title="reset to 100%" onClick={() => zoomCentre(1)}>
          {Math.round(view.zoom * 100)}%
        </button>
        <button aria-label="Zoom in" onClick={() => zoomCentre(view.zoom * 1.25)}>+</button>
        <button aria-label="Back to the top-left corner" title="back to the start" onClick={() => setView({ x: 0, y: 0, zoom: view.zoom })}>⌂</button>
      </div>
    </div>
  )
}

/** Floating toolbar above the selected element (DMView artboard). Lives in screen space. */
function SelectionToolbar({ el, view, users, characters, onOpenSheet }: {
  el: BoardElement
  view: View
  users: User[]
  characters: CharacterSummary[]
  onOpenSheet: (id: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const b = bounds(el)
  const left = view.x + b.minX * view.zoom
  const top = view.y + b.minY * view.zoom - 48
  const [pos, setPos] = useState({ left, top })
  // keep it inside the board
  useLayoutEffect(() => {
    const vp = ref.current?.parentElement
    const w = ref.current?.offsetWidth ?? 0
    const maxLeft = (vp?.clientWidth ?? 0) - w - 4
    setPos({ left: clamp(left, 4, Math.max(4, maxLeft)), top: top < 4 ? view.y + b.maxY * view.zoom + 14 : top })
  }, [left, top, view.y, view.zoom, b.maxY])
  // A PC token shows its player's current sheet; picking another one here makes that their character
  // (the old sheet stays, under PCS in the dock).
  const player = el.token?.kind === 'pc' ? users.find((u) => u.id === el.token!.user_id) : undefined
  const sheetId = el.resource?.type === 'sheet' ? el.resource.character_id : player?.character_id ?? undefined
  const pcSheets = player
    ? characters.filter((c) => c.kind === 'pc' && (!c.draft || c.owner_id === player.id))
    : []
  const ownerName = (c: CharacterSummary) => (c.owner_id && c.owner_id !== player?.id ? users.find((u) => u.id === c.owner_id)?.name : undefined)
  const z = (dir: 'up' | 'down', end: 'top' | 'bottom') => (e: React.MouseEvent) => api.updateElement(el.id, { z: e.shiftKey ? end : dir })
  return (
    <div ref={ref} className="board-toolbar" style={pos} role="toolbar" aria-label="Selected element" onPointerDown={(e) => e.stopPropagation()}>
      <button aria-label="Bring forward" title="Bring forward ] (shift: to front)" onClick={z('up', 'top')}>⇡</button>
      <button aria-label="Send back" title="Send back [ (shift: to back)" onClick={z('down', 'bottom')}>⇣</button>
      <button aria-label={el.hidden ? 'Show to players' : 'Hide from players'} aria-pressed={el.hidden}
        title={el.hidden ? 'Show to players (H)' : 'Hide from players (H)'} className={el.hidden ? 'on' : ''}
        onClick={() => api.updateElement(el.id, { hidden: !el.hidden })}>{el.hidden ? '◉' : '◌'}</button>
      {player && (
        <select className="toolbar-sheet" aria-label={`${player.name}'s sheet`} title={`${player.name}'s sheet: pick one to make it their character`}
          value={player.character_id ?? ''}
          onChange={(e) => {
            const cid = e.target.value
            const holder = users.find((u) => u.id !== player.id && u.character_id === cid)
            if (cid && (!holder || confirm(`This is ${holder.name}'s character right now. Give it to ${player.name}? ${holder.name} goes back to character creation (no sheet is deleted).`)))
              api.editUser(player.id, { character_id: cid })
          }}>
          {!player.character_id && <option value="">— no sheet —</option>}
          {pcSheets.map((c) => (
            <option key={c.id} value={c.id}>
              {c.handle || '(unnamed)'}{c.draft ? ' [draft]' : ''}{ownerName(c) ? ` (${ownerName(c)}'s)` : ''}
            </option>
          ))}
        </select>
      )}
      {sheetId && <button aria-label="Open sheet" title="Open sheet" onClick={() => onOpenSheet(sheetId)}>✎</button>}
      {!!el.rotation && <button aria-label="Reset rotation" title="Reset rotation" onClick={() => api.updateElement(el.id, { rotation: 0 })}>⟲</button>}
      <button className="danger" aria-label="Delete from board" title="Delete from board (X)" onClick={() => api.deleteElement(el.id)}>⌫</button>
    </div>
  )
}

function ElementContent({ el, isDm, tokenColor, tokenName, version, onPageChange }: {
  el: BoardElement
  isDm: boolean
  tokenColor: string
  tokenName?: string
  version: number
  onPageChange?: (page: number) => void
}) {
  if (el.token) {
    const t = el.token
    if (t.kind === 'pc') {
      const label = t.handle && tokenName && t.handle !== tokenName ? `${t.handle} (${tokenName})` : t.handle || tokenName || ''
      return (
        <div className="token token-pc" style={{ borderColor: tokenColor, color: tokenColor, fontSize: Math.min(el.w, el.h) * 0.5 }} title={label}>
          {t.portrait ? <img src={t.portrait} alt="" draggable={false} /> : (t.handle || tokenName || '?').charAt(0).toUpperCase()}
        </div>
      )
    }
    return <div className="token token-enemy" title={t.label || 'enemy'} style={{ fontSize: Math.min(el.w, el.h) * 0.55 }}>☠</div>
  }
  const r = el.resource
  if (!r) return <div className="element-missing">missing resource</div>
  if (r.map) {
    return (
      <div className="map-frame">
        <div className="map-head"><span className="map-title">╔═ MAP :: {r.name.toUpperCase()} ════════════════════════════════════════</span>{isDm && <span className="map-z">z{el.z}</span>}</div>
        <div className="map-img"><img src={r.url} alt={r.name} draggable={false} /></div>
      </div>
    )
  }
  switch (r.type) {
    case 'image':
    case 'gif':
      return <img src={r.url} alt={r.name} draggable={false} />
    case 'pdf':
      return (
        <Suspense fallback={<span className="hint">loading PDF viewer…</span>}>
          <PdfView url={r.url!} page={el.page ?? 1} width={el.w} height={el.h} onPageChange={onPageChange} />
        </Suspense>
      )
    case 'text':
      return <iframe src={r.url} title={r.name} />
    case 'video':
      return <video src={r.url} controls />
    case 'audio':
      return <audio src={r.url} controls />
    case 'sheet':
      return <SheetCard characterId={r.character_id!} version={version} z={isDm ? el.z : undefined} />
  }
}

/** Compact read-only card for a character placed on the board. Double-click opens it in the drawer. */
function SheetCard({ characterId, version, z }: { characterId: string; version: number; z?: number }) {
  const [c, setC] = useState<Sheet | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    api.character(characterId).then(setC).catch((e) => setError(e.message))
  }, [characterId, version])
  if (error) return <div className="sheet-card"><div className="sc-body error">{error}</div></div>
  if (!c) return <div className="sheet-card"><div className="sc-body hint">loading…</div></div>
  const npc = c.kind === 'npc'
  const hp = Number(c.hp_current) || 0
  const max = c.derived.hp_max
  const st = c.stats as Record<string, number>
  const sp = (loc: string) => {
    const a = c.armor?.[loc]
    return a ? Number(a.sp_current ?? a.sp) || 0 : 0
  }
  const weapons: { name: string; dmg: string; skill: string }[] = npc ? (c.weapons ?? []).filter((w: { name: string }) => w.name).slice(0, 3) : []
  return (
    <div className={`sheet-card sheet-card-${c.kind}`} title="double-click to open the sheet">
      <div className="sc-head">
        <span className="sc-name">{npc ? 'NPC · ' : ''}{(c.handle || '(unnamed)').toUpperCase()}</span>
        {z !== undefined && <span className="sc-z">z{z}</span>}
      </div>
      <div className="sc-body">
        <span className="sc-k">HP</span>
        <span className={hp < c.derived.seriously_wounded_threshold ? 'sc-bad' : ''}>{hp} / {max}</span>
        <SegBar value={hp} max={max} color="var(--magenta)" className="sc-bar" />
        <span className="sc-k">SP</span><span>{sp('head')} · {sp('body')}</span>
        <span className="sc-k">REF · DEX</span><span>{st.REF ?? 0} · {st.DEX ?? 0}</span>
        {!npc && <><span className="sc-k">ROLE</span><span>{c.role || '—'}</span></>}
        {weapons.map((w, i) => {
          const atk = w.skill ? c.derived.skill_base[w.skill] : undefined
          return (
            <span key={i} className="contents">
              <span className="sc-k sc-weapon">{w.name}</span>
              <span>{[w.dmg, atk !== undefined && `+${atk}`].filter(Boolean).join(' · ') || '—'}</span>
            </span>
          )
        })}
      </div>
    </div>
  )
}
