import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { api } from '../api'
// pdf.js is big; only load it once a PDF is actually on the board
const PdfView = lazy(() => import('./PdfView'))
import type { BoardElement, Me, Sheet, Stroke } from '../types'

export type Tool = 'draw' | 'grab' | 'resize' | 'rotate' | 'delete'

export const BOARD_W = 4000
export const BOARD_H = 3000
export const RESOURCE_MIME = 'application/x-rpgpunk-resource'

interface Props {
  me: Me
  elements: BoardElement[]
  strokes: Stroke[]
  /** null = no tool: the board is just for looking at */
  tool: Tool | null
  drawColor: string
  drawWidth: number
  /** bumps when any character changes, so sheet cards refetch */
  characterVersion: Record<string, number>
  setElements: React.Dispatch<React.SetStateAction<BoardElement[]>>
  onOpenSheet: (characterId: string) => void
}

type Corner = 'nw' | 'ne' | 'sw' | 'se'
const CORNERS: Corner[] = ['nw', 'ne', 'sw', 'se']
const MIN_SIZE = 10

interface Drag {
  kind: 'move' | 'resize' | 'rotate'
  corner: Corner // which corner is being dragged (resize only)
  id: string
  startX: number
  startY: number
  /** rotate only: pointer angle (deg) around the element centre when the drag started */
  startAngle: number
  orig: { x: number; y: number; w: number; h: number; rotation: number }
}

const rad = (deg: number) => (deg * Math.PI) / 180
const rot = ([x, y]: [number, number], deg: number): [number, number] => {
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg))
  return [x * c - y * s, x * s + y * c]
}

/**
 * New geometry when dragging ``corner`` by screen delta (dx, dy). Works for rotated elements too
 * (CSS rotates around the centre): the delta is taken in the element's own frame and the opposite
 * corner stays fixed on screen.
 */
function resized(o: Drag['orig'], corner: Corner, dx: number, dy: number) {
  const west = corner === 'nw' || corner === 'sw'
  const north = corner === 'nw' || corner === 'ne'
  const [ldx, ldy] = rot([dx, dy], -o.rotation)
  const w = Math.max(MIN_SIZE, west ? o.w - ldx : o.w + ldx)
  const h = Math.max(MIN_SIZE, north ? o.h - ldy : o.h + ldy)
  // opposite corner, relative to the centre, before and after
  const anchorBefore = rot([(west ? o.w : 0) - o.w / 2, (north ? o.h : 0) - o.h / 2], o.rotation)
  const anchorAfter = rot([(west ? w : 0) - w / 2, (north ? h : 0) - h / 2], o.rotation)
  const cx = o.x + o.w / 2 + anchorBefore[0] - anchorAfter[0]
  const cy = o.y + o.h / 2 + anchorBefore[1] - anchorAfter[1]
  return { x: cx - w / 2, y: cy - h / 2, w, h }
}

/** The main board: a big fixed-size world inside a scroll container. */
export default function Board({ me, elements, strokes, tool, drawColor, drawWidth, characterVersion, setElements, onOpenSheet }: Props) {
  const worldRef = useRef<HTMLDivElement>(null)
  const [drawing, setDrawing] = useState<[number, number][] | null>(null)
  const drag = useRef<Drag | null>(null)
  const isDm = me.is_dm

  const toWorld = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = worldRef.current!.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }

  // ---- drawing (everyone)
  const onDrawDown = (e: React.PointerEvent) => {
    if (tool !== 'draw' || e.button !== 0) return
    ;(e.target as Element).setPointerCapture(e.pointerId)
    setDrawing([toWorld(e)])
  }
  const onDrawMove = (e: React.PointerEvent) => {
    if (!drawing) return
    const p = toWorld(e)
    const last = drawing[drawing.length - 1]
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 2) setDrawing([...drawing, p])
  }
  const onDrawUp = async () => {
    if (!drawing) return
    const pts = drawing.length === 1 ? [drawing[0], [drawing[0][0] + 0.1, drawing[0][1]] as [number, number]] : drawing
    setDrawing(null)
    await api.addStroke(pts, drawWidth, isDm ? drawColor : undefined)
    // the stroke arrives back over the socket
  }

  // ---- DM: grab / resize / delete elements
  // Grab tool: drag the body to move, drag a corner handle to resize from that corner.
  // Resize tool: dragging anywhere on the element resizes from the bottom-right corner.
  const startDrag = (e: React.PointerEvent, el: BoardElement, kind: Drag['kind'], corner: Corner = 'se') => {
    e.preventDefault()
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    const [px, py] = toWorld(e)
    const startAngle = (Math.atan2(py - (el.y + el.h / 2), px - (el.x + el.w / 2)) * 180) / Math.PI
    drag.current = {
      kind, corner, id: el.id, startX: e.clientX, startY: e.clientY, startAngle,
      orig: { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation || 0 },
    }
  }
  const onElementDown = (e: React.PointerEvent, el: BoardElement) => {
    if (!isDm || e.button !== 0) return
    if (tool === 'delete') api.deleteElement(el.id)
    else if (tool === 'grab') startDrag(e, el, 'move')
    else if (tool === 'resize') startDrag(e, el, 'resize')
    else if (tool === 'rotate') startDrag(e, el, 'rotate')
  }
  const onHandleDown = (e: React.PointerEvent, el: BoardElement, corner: Corner) => {
    if (e.button === 0) startDrag(e, el, 'resize', corner)
  }
  const onElementMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    let next
    if (d.kind === 'move') next = { x: d.orig.x + dx, y: d.orig.y + dy }
    else if (d.kind === 'resize') next = resized(d.orig, d.corner, dx, dy)
    else {
      // angle of the pointer around the element centre; Shift snaps to 15°
      const [px, py] = toWorld(e)
      const a = (Math.atan2(py - (d.orig.y + d.orig.h / 2), px - (d.orig.x + d.orig.w / 2)) * 180) / Math.PI
      let r = d.orig.rotation + a - d.startAngle
      if (e.shiftKey) r = Math.round(r / 15) * 15
      next = { rotation: ((r % 360) + 360) % 360 }
    }
    setElements((els) => els.map((el) => (el.id === d.id ? { ...el, ...next } : el)))
  }
  const onElementUp = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const el = elements.find((x) => x.id === d.id)
    if (!el) return
    if (d.kind === 'move') api.updateElement(el.id, { x: el.x, y: el.y })
    else if (d.kind === 'resize') api.updateElement(el.id, { x: el.x, y: el.y, w: el.w, h: el.h })
    else api.updateElement(el.id, { rotation: el.rotation })
  }

  // ---- drop from the dock's resource tray
  const onDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData(RESOURCE_MIME)
    if (!id || !isDm) return
    e.preventDefault()
    const [x, y] = toWorld(e)
    api.placeElement(id, x, y)
  }

  const onStrokeClick = (s: Stroke) => {
    if (tool === 'delete' && (isDm || s.user_id === me.id)) api.deleteStroke(s.id)
  }

  // Element chrome (border, name bar, handles) only while the DM has a tool that acts on elements.
  const editing = isDm && (tool === 'grab' || tool === 'resize' || tool === 'rotate' || tool === 'delete')

  const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ')

  return (
    <div className={`board board-tool-${tool ?? 'none'} ${editing ? 'board-editing' : ''}`}>
      <div
        ref={worldRef}
        className="board-world"
        style={{ width: BOARD_W, height: BOARD_H }}
        onDragOver={(e) => isDm && e.dataTransfer.types.includes(RESOURCE_MIME) && e.preventDefault()}
        onDrop={onDrop}
      >
        {elements.map((el) => (
          <div
            key={el.id}
            className={`board-element board-element-${el.resource?.type ?? 'missing'}`}
            data-element-id={el.id}
            style={{ left: el.x, top: el.y, width: el.w, height: el.h, zIndex: el.z, transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined }}
            onPointerDown={(e) => onElementDown(e, el)}
            onPointerMove={onElementMove}
            onPointerUp={onElementUp}
          >
            {editing && (
              <div className="element-controls" onPointerDown={(e) => e.stopPropagation()}>
                <span className="element-name">{el.resource?.name}</span>
                <button onClick={() => api.updateElement(el.id, { z: 'top' })} title="bring to front">▲</button>
                <button onClick={() => api.updateElement(el.id, { z: 'bottom' })} title="send to back">▼</button>
                {!!el.rotation && (
                  <button onClick={() => api.updateElement(el.id, { rotation: 0 })} title="reset rotation">⟲0°</button>
                )}
              </div>
            )}
            {isDm && (tool === 'grab' || tool === 'resize') &&
              CORNERS.map((c) => (
                <div key={c} className={`resize-handle resize-handle-${c}`} onPointerDown={(e) => onHandleDown(e, el, c)} />
              ))}
            <ElementContent
              el={el}
              version={characterVersion[el.resource?.character_id ?? ''] ?? 0}
              onOpenSheet={onOpenSheet}
              onPageChange={isDm ? (page) => {
                setElements((els) => els.map((x) => (x.id === el.id ? { ...x, page } : x)))
                api.updateElement(el.id, { page })
              } : undefined}
            />
          </div>
        ))}

        {/* Strokes sit above elements. The SVG only captures pointer events while drawing. */}
        <svg
          className="board-strokes"
          width={BOARD_W}
          height={BOARD_H}
          style={{ pointerEvents: tool === 'draw' ? 'all' : 'none' }}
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
    </div>
  )
}

function ElementContent({ el, version, onOpenSheet, onPageChange }: {
  el: BoardElement
  version: number
  onOpenSheet: (id: string) => void
  onPageChange?: (page: number) => void
}) {
  const r = el.resource
  if (!r) return <div className="element-missing">missing resource</div>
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
      return <SheetCard characterId={r.character_id!} version={version} onOpen={onOpenSheet} />
  }
}

/** Compact read-only stat block for a character placed on the board. */
function SheetCard({ characterId, version, onOpen }: { characterId: string; version: number; onOpen: (id: string) => void }) {
  const [c, setC] = useState<Sheet | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    api.character(characterId).then(setC).catch((e) => setError(e.message))
  }, [characterId, version])
  if (error) return <div className="sheet-card error">{error}</div>
  if (!c) return <div className="sheet-card">loading…</div>
  return (
    <div className={`sheet-card sheet-card-${c.kind}`}>
      {c.image && <img className="sheet-card-portrait" src={c.image} alt="" draggable={false} />}
      <div className="sheet-card-title">{c.handle || '(unnamed)'} <span className="sheet-card-role">{c.role}</span></div>
      <div className="sheet-card-hp">HP {c.hp_current}/{c.derived.hp_max}{c.derived.is_seriously_wounded && ' · seriously wounded'}</div>
      <div className="sheet-card-stats">
        {Object.entries(c.stats as Record<string, number>).map(([k, v]) => <span key={k}>{k} {v}</span>)}
      </div>
      <div className="sheet-card-armor">SP head {c.armor?.head?.sp} · body {c.armor?.body?.sp}</div>
      <button onPointerDown={(e) => e.stopPropagation()} onClick={() => onOpen(c.id)}>open sheet</button>
    </div>
  )
}
