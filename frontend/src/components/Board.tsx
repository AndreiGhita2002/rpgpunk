import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { BoardElement, Me, Sheet, Stroke } from '../types'

export type Tool = 'draw' | 'grab' | 'resize' | 'delete'

export const BOARD_W = 4000
export const BOARD_H = 3000
export const RESOURCE_MIME = 'application/x-rpgpunk-resource'

interface Props {
  me: Me
  elements: BoardElement[]
  strokes: Stroke[]
  tool: Tool
  drawColor: string
  drawWidth: number
  /** bumps when any character changes, so sheet cards refetch */
  characterVersion: Record<string, number>
  setElements: React.Dispatch<React.SetStateAction<BoardElement[]>>
  onOpenSheet: (characterId: string) => void
}

type Drag =
  | { kind: 'move'; id: string; startX: number; startY: number; origX: number; origY: number }
  | { kind: 'resize'; id: string; startX: number; startY: number; origW: number; origH: number }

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
  const onElementDown = (e: React.PointerEvent, el: BoardElement) => {
    if (!isDm || e.button !== 0) return
    if (tool === 'delete') {
      api.deleteElement(el.id)
      return
    }
    if (tool !== 'grab' && tool !== 'resize') return
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    drag.current =
      tool === 'grab'
        ? { kind: 'move', id: el.id, startX: e.clientX, startY: e.clientY, origX: el.x, origY: el.y }
        : { kind: 'resize', id: el.id, startX: e.clientX, startY: e.clientY, origW: el.w, origH: el.h }
  }
  const onElementMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    setElements((els) =>
      els.map((el) =>
        el.id !== d.id ? el
          : d.kind === 'move' ? { ...el, x: d.origX + dx, y: d.origY + dy }
          : { ...el, w: Math.max(10, d.origW + dx), h: Math.max(10, d.origH + dy) },
      ),
    )
  }
  const onElementUp = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const el = elements.find((x) => x.id === d.id)
    if (!el) return
    if (d.kind === 'move') api.updateElement(el.id, { x: el.x, y: el.y })
    else api.updateElement(el.id, { w: el.w, h: el.h })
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

  const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ')

  return (
    <div className={`board board-tool-${tool}`}>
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
            {isDm && (
              <div className="element-controls">
                <span className="element-name">{el.resource?.name}</span>
                <button onClick={() => api.updateElement(el.id, { z: 'top' })} title="bring to front">▲</button>
                <button onClick={() => api.updateElement(el.id, { z: 'bottom' })} title="send to back">▼</button>
              </div>
            )}
            <ElementContent el={el} version={characterVersion[el.resource?.character_id ?? ''] ?? 0} onOpenSheet={onOpenSheet} />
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

function ElementContent({ el, version, onOpenSheet }: { el: BoardElement; version: number; onOpenSheet: (id: string) => void }) {
  const r = el.resource
  if (!r) return <div className="element-missing">missing resource</div>
  switch (r.type) {
    case 'image':
    case 'gif':
      return <img src={r.url} alt={r.name} draggable={false} />
    case 'pdf':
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
