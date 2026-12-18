import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { SegBar } from '../theme/primitives'
// pdf.js is big; only load it once a PDF is actually on the board
const PdfView = lazy(() => import('./PdfView'))
import type { AttackPreview, BoardElement, CharacterSummary, CombatRules, Me, Resource, Sheet, Stroke, User } from '../types'
import { aimLabel, attackVerb, type Targeting } from '../combat'
import GridMapView from '../map/GridMapView'
import { CELL, METRES_PER_CELL, cellLabel, edgeLine } from '../map/grid'
import { Terrain, cellsOutline, distance, doorCells, fmtSquares } from '../map/terrain'
import { along, cutByCircle } from '../map/erase'
import ShotLayer, { type Shot } from './ShotLayer'

export type Tool = 'draw' | 'erase' | 'ruler' | 'grab' | 'resize' | 'rotate' | 'delete'

/** The world is WORLD x WORLD px; element coordinates are world coordinates. */
export const WORLD = 8000
export const RESOURCE_MIME = 'application/x-rpgpunk-resource'
/** JSON ``{kind: 'pc' | 'enemy' | 'sheet', user_id?, character_id?, label?, icon?, color?}`` */
export const TOKEN_MIME = 'application/x-rpgpunk-token'

const MIN_ZOOM = 0.25
const MAX_ZOOM = 4
const MIN_SIZE = 10
const PREVIEW_MS = 50 // live drag sync, ~20/s
const TOKEN_SIZE = CELL
/** tokens sharing a cell fan out this far apart so each stays clickable */
const FAN = 6
const VIEW_KEY = 'rpgpunk.view'

export interface View { x: number; y: number; zoom: number }

export interface BoardPreview { id: string; x?: number; y?: number; w?: number; h?: number; rotation?: number }
/** a ruler as everyone else sees it: two board-grid cells (relayed by the server, never stored) */
export interface SharedRuler { a: [number, number]; b: [number, number] }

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
  /** everyone else's rulers, by user id */
  rulers: Record<string, SharedRuler>
  /** share this viewer's ruler (null: put away) */
  emitRuler: (r: SharedRuler | null) => void
  /** show the faint board grid lines (snapping applies either way) */
  showGrid: boolean
  /** tokens dropped on a grid map land in the centre of a cell */
  snapTokens: boolean
  /** the DM's rule: a diagonal step costs √2 squares (moving and measuring) */
  diagonalSqrt2: boolean
  /** the DM's rule: taken off a shot through cover */
  coverPenalty: number
  /** a grid map to drop in the middle of the view (PLACE ON BOARD in the map maker) */
  pendingPlace: Resource | null
  onPlaced: () => void
  onEditMap: (resourceId: string) => void
  combatRules: CombatRules
  /** picking a target for an attack (SHOOT / STRIKE / THROW on a sheet) */
  targeting: Targeting | null
  setTargeting: (t: Targeting | null) => void
  /** everyone's attacks waiting to be confirmed: drawn as a line (and a blast area) */
  attacks: AttackPreview[]
  /** confirmed attacks being played out: projectiles, blasts, damage numbers */
  shots: Shot[]
  /** the DM's rule: attacks make sound */
  shotSounds: boolean
  onShotDone: (id: string) => void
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
  /** moving a grid map: the tokens on it, which ride along */
  riders?: { id: string; x: number; y: number }[]
}

const isGridMap = (el: BoardElement) => el.resource?.type === 'gridmap' && !!el.resource.grid
const snap = (v: number) => Math.round(v / CELL) * CELL
/** The board grid cell under a world point. Grid maps sit on this grid, so it is their cell too. */
const cellOf = ([x, y]: [number, number]): [number, number] => [Math.floor(x / CELL), Math.floor(y / CELL)]
const cellCentre = ([c, r]: [number, number]): [number, number] => [c * CELL + CELL / 2, r * CELL + CELL / 2]
/** Cyberpunk RED: a diagonal step costs one square, like a straight one. */
const squaresBetween = (a: [number, number], b: [number, number]) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]))
/** the eraser's radius on screen, px */
const ERASER_PX = 10

interface Ruler {
  a: [number, number]
  b: [number, number]
  /** still being dragged */
  live: boolean
}

/** The topmost grid map (by z) with a cell under the world point, and that cell. */
function mapCellAt(elements: BoardElement[], x: number, y: number) {
  let best: { el: BoardElement; c: number; r: number } | null = null
  for (const el of elements) {
    const g = isGridMap(el) ? el.resource!.grid! : null
    if (!g || (best && best.el.z > el.z)) continue
    const c = Math.floor((x - el.x) / CELL), r = Math.floor((y - el.y) / CELL)
    if (c >= 0 && c < g.cols && r >= 0 && r < g.rows) best = { el, c, r }
  }
  return best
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
  const { showGrid, snapTokens, pendingPlace, onPlaced, onEditMap, rulers, emitRuler, combatRules, targeting, setTargeting, attacks } = props
  const { diagonalSqrt2: sqrt2, coverPenalty, shots, shotSounds, onShotDone } = props
  // walls, doors and cover on the visible grid maps (movement range, aiming)
  const terrain = useMemo(() => Terrain.fromBoard(elements), [elements])
  // aiming: the square under the pointer, the attacking token (when the sheet has several), and why a click failed
  const [aimCell, setAimCell] = useState<[number, number] | null>(null)
  const [aimShooterId, setAimShooterId] = useState<string | null>(null)
  const [aimError, setAimError] = useState('')
  useEffect(() => {
    setAimShooterId(null)
    setAimError('')
    if (!targeting) setAimCell(null)
  }, [targeting])
  // while dragging: what's moving, where a map will land, which map cell a token will land in
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [mapGhost, setMapGhost] = useState<{ x: number; y: number; w: number; h: number; z: number } | null>(null)
  const [cellGhost, setCellGhost] = useState<{ x: number; y: number } | null>(null)
  // while dragging a token with a sheet: how far it can move from where it started (a guide, never a limit)
  const [moveRange, setMoveRange] = useState<{ c: number; r: number; n: number } | null>(null)
  const moveCells = useMemo(() => (moveRange ? terrain.reach([moveRange.c, moveRange.r], moveRange.n, sqrt2) : null), [moveRange, terrain, sqrt2])
  // the eraser: what's left of the strokes it has touched so far (sent when it's lifted), and where it is
  const [rubbed, setRubbed] = useState<Record<string, [number, number][][]> | null>(null)
  const [eraserAt, setEraserAt] = useState<[number, number] | null>(null)
  const lastRub = useRef<[number, number] | null>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const [view, setViewState] = useState<View>(loadView)
  const viewRef = useRef(view)
  const [drawing, setDrawing] = useState<[number, number][] | null>(null)
  // the ruler: this viewer's own measurement, cell to cell; everyone else sees it too
  const [ruler, setRuler] = useState<Ruler | null>(null)
  const sentRuler = useRef('null')
  const emitRulerRef = useRef(emitRuler)
  emitRulerRef.current = emitRuler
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

  // a measurement only lives while the ruler is in hand
  useEffect(() => {
    if (tool !== 'ruler') setRuler(null)
  }, [tool])
  // share it whenever its cells change (a zero-length one isn't worth showing anyone)
  const aimLine = useRef<SharedRuler | null>(null)
  const shareRuler = useCallback((r: Ruler | SharedRuler | null) => {
    const shared = r && (r.a[0] !== r.b[0] || r.a[1] !== r.b[1]) ? { a: r.a, b: r.b } : null
    const key = JSON.stringify(shared)
    if (key === sentRuler.current) return
    sentRuler.current = key
    emitRulerRef.current(shared)
  }, [])
  useEffect(() => {
    if (!targeting) shareRuler(ruler)
  }, [ruler, targeting, shareRuler])
  useEffect(() => () => {
    if (sentRuler.current !== 'null') emitRulerRef.current(null)
  }, [])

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
  const keyState = useRef({ tool, selected, isDm, targeting })
  keyState.current = { tool, selected, isDm, targeting }
  useEffect(() => {
    const active = (t: EventTarget | null) => {
      if (isTyping(t)) return false
      const a = document.activeElement
      return !a || a === document.body || !!a.closest('.board, .dock')
    }
    const onDown = (e: KeyboardEvent) => {
      if (!active(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const { tool, selected, isDm, targeting } = keyState.current
      if (e.key === 'Escape' && targeting) {
        setTargetingRef.current(null)
        return
      }
      const toggle = (t: Tool) => setTool(tool === t ? null : t)
      const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key]
      if (arrow && selected) {
        // one grid cell (Shift: 1 px; maps always move by whole cells)
        e.preventDefault()
        const step = e.shiftKey && !isGridMap(selected) ? 1 : CELL
        api.updateElement(selected.id, { x: selected.x + arrow[0] * step, y: selected.y + arrow[1] * step })
        return
      }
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
      else if (k === 'e') toggle('erase')
      else if (k === 'm') toggle('ruler')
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

  // Double-click an element: open its sheet, or (DM) edit a grid map. Handled here rather than on the
  // element because a press that pans captures the pointer on the viewport, so the dblclick lands here.
  const onViewportDoubleClick = (e: React.MouseEvent) => {
    const hit = document.elementFromPoint(e.clientX, e.clientY)
    if (!hit || hit.closest(INTERACTIVE)) return
    const id = hit.closest('[data-element-id]')?.getAttribute('data-element-id')
    const el = id && elements.find((x) => x.id === id)
    if (!el) return
    if (isGridMap(el) && isDm) onEditMap(el.resource!.id)
    else if (el.resource?.type === 'sheet') onOpenSheet(el.resource.character_id!)
    else if (tokenSheetId(el) && (isDm || ownsToken(el))) onOpenSheet(tokenSheetId(el)!)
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

  // ---- the eraser (everyone: your own drawings; the DM: anyone's): rubs out what it passes over
  const rubbedRef = useRef(rubbed)
  rubbedRef.current = rubbed
  const strokeBoxes = useMemo(() => new Map(strokes.map((s) => {
    const xs = s.points.map((p) => p[0]), ys = s.points.map((p) => p[1])
    return [s.id, [Math.min(...xs) - s.width, Math.min(...ys) - s.width, Math.max(...xs) + s.width, Math.max(...ys) + s.width]]
  })), [strokes])
  const rubAt = (from: [number, number], to: [number, number]) => {
    const r = ERASER_PX / viewRef.current.zoom
    const centres = along(from, to, r / 2)
    const x0 = Math.min(from[0], to[0]) - r, y0 = Math.min(from[1], to[1]) - r
    const x1 = Math.max(from[0], to[0]) + r, y1 = Math.max(from[1], to[1]) + r
    setRubbed((prev) => {
      const next = { ...(prev ?? {}) }
      for (const s of strokes) {
        const box = strokeBoxes.get(s.id)
        if ((!isDm && s.user_id !== me.id) || !box || box[0] > x1 || box[2] < x0 || box[1] > y1 || box[3] < y0) continue
        let pieces = next[s.id] ?? [s.points]
        let changed = false
        for (const [cx, cy] of centres) {
          const out: [number, number][][] = []
          for (const pc of pieces) {
            const cut = cutByCircle(pc, cx, cy, r + s.width / 2)
            if (cut) changed = true
            out.push(...(cut ?? [pc]))
          }
          pieces = out
        }
        if (changed) next[s.id] = pieces
      }
      return next
    })
  }
  const onRubDown = (e: React.PointerEvent) => {
    if (tool !== 'erase' || e.button !== 0 || spaceHeld) return
    e.stopPropagation()
    ;(e.target as Element).setPointerCapture(e.pointerId)
    const p = toWorld(e)
    lastRub.current = p
    setRubbed({})
    rubAt(p, p)
  }
  const onRubMove = (e: React.PointerEvent) => {
    const p = toWorld(e)
    setEraserAt(p)
    if (!lastRub.current) return
    rubAt(lastRub.current, p)
    lastRub.current = p
  }
  const onRubUp = () => {
    if (!lastRub.current) return
    lastRub.current = null
    const done = Object.entries(rubbedRef.current ?? {})
    const round = (pc: [number, number][]) => pc.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as [number, number])
    // the pieces come back over the socket; until then they're drawn from here
    Promise.all(done.map(([id, pieces]) => api.rubOut(id, pieces.map(round)).catch(() => undefined)))
      .finally(() => setRubbed(null))
  }

  // ---- ruler (everyone): drag from one tile to another; a click without a drag clears it
  const onRulerDown = (e: React.PointerEvent) => {
    if (tool !== 'ruler' || e.button !== 0 || spaceHeld) return
    e.preventDefault() // no text selection while dragging
    e.stopPropagation()
    ;(e.target as Element).setPointerCapture(e.pointerId)
    const c = cellOf(toWorld(e))
    setRuler({ a: c, b: c, live: true })
  }
  const onRulerMove = (e: React.PointerEvent) => {
    if (!ruler?.live) return
    const b = cellOf(toWorld(e))
    if (b[0] !== ruler.b[0] || b[1] !== ruler.b[1]) setRuler({ ...ruler, b })
  }
  const onRulerUp = () => {
    if (!ruler?.live) return
    const same = ruler.a[0] === ruler.b[0] && ruler.a[1] === ruler.b[1]
    setRuler(same ? null : { ...ruler, live: false })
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
      riders: kind === 'move' && isGridMap(el)
        ? elements.filter((t) => t.on_map?.map_id === el.id).map((t) => ({ id: t.id, x: t.x, y: t.y }))
        : undefined,
    }
    if (kind === 'move') setDraggingId(el.id)
    const move = el.token?.move
    if (kind === 'move' && typeof move === 'number') {
      const [c, r] = cellOf([el.x + el.w / 2, el.y + el.h / 2])
      setMoveRange({ c, r, n: move })
    }
  }
  // Players: only their own character's token (or an NPC they were given), and only moving it.
  const ownsToken = (el: BoardElement) => !isDm && !!el.token && (
    el.token.kind === 'pc' ? el.token.user_id === me.id : el.token.kind === 'sheet' && !!el.token.owner_id && el.token.owner_id === me.id
  )
  // ---- doors: click one on a grid map to open or close it (no tool in hand); the DM any door, a player one
  // their character can reach this move (a cell beside it within MOVE squares, round walls)
  const toggleDoor = (el: BoardElement, key: string) => {
    api.door(el.id, key, !el.open_doors?.includes(key)).catch(() => undefined)
  }
  const myCells = useMemo(() => (isDm ? new Set<string>() : new Set(elements.filter(ownsToken).flatMap((t) => [...terrain.reach(
    cellOf([t.x + t.w / 2, t.y + t.h / 2]), t.token?.move ?? 0, sqrt2)]))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [elements, terrain, sqrt2, isDm, me.id])
  const canWorkDoor = (el: BoardElement, key: string) =>
    isDm || [...doorCells(key, Math.round(el.x / CELL), Math.round(el.y / CELL))].some((k) => myCells.has(k))

  /** pc / sheet tokens: the sheet they show, the player it belongs to, and its colour */
  const tokenSheetId = (el: BoardElement) => el.token?.kind === 'sheet' ? el.token.character_id
    : el.token?.kind === 'pc' ? users.find((u) => u.id === el.token!.user_id)?.character_id ?? undefined : undefined
  // an NPC someone was given (a hireling) wears its owner's colour
  const tokenPlayerId = (el: BoardElement) => el.token?.kind === 'pc' ? el.token.user_id : el.token?.owner_id ?? undefined
  const tokenColorOf = (el: BoardElement) => el.token?.kind === 'enemy' ? el.token.color ?? 'var(--magenta)'
    : el.token?.kind === 'sheet' && el.token.sheet_kind !== 'pc' && !el.token.owner_id
    ? 'var(--magenta)' : userColor(tokenPlayerId(el))
  const onElementDown = (e: React.PointerEvent, el: BoardElement) => {
    if (e.button !== 0 || spaceHeld) return
    if (!isDm) {
      if (ownsToken(el) && tool !== 'draw' && tool !== 'delete' && tool !== 'ruler') startDrag(e, el, 'move')
      return
    }
    if ((e.target as Element).closest('button, input, select, a')) return
    if (tool === 'delete') {
      e.stopPropagation()
      api.deleteElement(el.id)
      return
    }
    // no tool in hand: tokens move, and maps move by their header
    if (!tool) {
      if (el.token || (e.target as Element).closest('.gridmap-head, .map-head')) startDrag(e, el, 'move')
      return
    }
    if (!selectTools) return
    setSelectedId(el.id)
    // maps keep the size of their cells and never turn: resize / rotate just select them
    if (isGridMap(el) && tool !== 'grab') {
      e.stopPropagation()
      return
    }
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
    // a map being moved carries its tokens; the outline shows where it will settle on the grid
    const shift = d.riders && 'x' in next ? { dx: next.x! - d.orig.x, dy: next.y! - d.orig.y } : null
    const riderAt = (id: string) => {
      const r = shift && d.riders!.find((t) => t.id === id)
      return r ? { x: r.x + shift!.dx, y: r.y + shift!.dy } : null
    }
    setElements((els) => els.map((el) => (el.id === d.id ? { ...el, ...next } : riderAt(el.id) ? { ...el, ...riderAt(el.id) } : el)))
    const moving = elements.find((x) => x.id === d.id)
    if (moving && d.kind === 'move' && 'x' in next) {
      if (d.riders) setMapGhost({ x: snap(next.x!), y: snap(next.y!), w: moving.w, h: moving.h, z: moving.z })
      else if (moving.token) {
        const hit = snapTokens ? mapCellAt(elements, next.x! + moving.w / 2, next.y! + moving.h / 2) : null
        setCellGhost(hit && { x: hit.el.x + hit.c * CELL, y: hit.el.y + hit.r * CELL })
      }
    }
    const now = performance.now()
    if (now - d.lastSent >= PREVIEW_MS) {
      d.lastSent = now
      emitPreview({ id: d.id, ...next })
      if (shift) d.riders!.forEach((t) => emitPreview({ id: t.id, ...riderAt(t.id)! }))
    }
  }
  const onElementUp = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    setDraggingId(null)
    setMapGhost(null)
    setCellGhost(null)
    setMoveRange(null)
    const el = elements.find((x) => x.id === d.id)
    if (!el) return
    const o = d.orig
    if (d.kind === 'move' && d.riders) {
      // settle into the outline; the tokens on it keep their cells (the server does the same)
      const x = snap(el.x), y = snap(el.y), dx = x - o.x, dy = y - o.y
      setElements((els) => els.map((t) => {
        if (t.id === el.id) return { ...t, x, y }
        const r = d.riders!.find((rr) => rr.id === t.id)
        return r ? { ...t, x: r.x + dx, y: r.y + dy } : t
      }))
      if (dx || dy) api.updateElement(el.id, { x, y })
    } else if (d.kind === 'move') {
      if (el.token) {
        // over a map: the centre of the cell (the server decides; this just avoids a jump)
        const hit = snapTokens ? mapCellAt(elements, el.x + el.w / 2, el.y + el.h / 2) : null
        const spot = hit
          ? { x: hit.el.x + hit.c * CELL + CELL / 2 - el.w / 2, y: hit.el.y + hit.r * CELL + CELL / 2 - el.h / 2, on_map: { map_id: hit.el.id, c: hit.c, r: hit.r } }
          : { on_map: null }
        setElements((els) => els.map((t) => (t.id === el.id ? { ...t, ...spot } : t)))
      }
      if (el.x !== o.x || el.y !== o.y) api.updateElement(el.id, { x: el.x, y: el.y })
    } else if (d.kind === 'resize') {
      if (el.w !== o.w || el.h !== o.h || el.x !== o.x || el.y !== o.y) api.updateElement(el.id, { x: el.x, y: el.y, w: el.w, h: el.h })
    } else if (el.rotation !== o.rotation) api.updateElement(el.id, { rotation: el.rotation })
  }

  // ---- aiming an attack (everyone): the attacker's token, then a target token or square
  const setTargetingRef = useRef(setTargeting)
  setTargetingRef.current = setTargeting
  const shooterTokens = targeting
    ? elements.filter((el) => el.token && tokenSheetId(el) === targeting.characterId && (isDm || !el.hidden))
    : []
  const shooter = targeting
    ? shooterTokens.find((el) => el.id === aimShooterId) ?? (shooterTokens.length === 1 ? shooterTokens[0] : null)
    : null
  const shooterCell = shooter ? cellOf([shooter.x + shooter.w / 2, shooter.y + shooter.h / 2]) : null
  /** the topmost token under a world point */
  const tokenAt = ([x, y]: [number, number]) => {
    let best: BoardElement | null = null
    for (const el of elements) {
      if (!el.token || x < el.x || y < el.y || x > el.x + el.w || y > el.y + el.h) continue
      if (!best || el.z > best.z) best = el
    }
    return best
  }
  const onAimMove = (e: React.PointerEvent) => {
    const p = toWorld(e)
    // over a token (big ones span several tiles): aim at its centre, as a click there would
    const over = shooter ? tokenAt(p) : null
    const c = over && over.id !== shooter?.id ? cellOf([over.x + over.w / 2, over.y + over.h / 2]) : cellOf(p)
    if (!aimCell || c[0] !== aimCell[0] || c[1] !== aimCell[1]) setAimCell(c)
    if (shooterCell) {
      aimLine.current = { a: shooterCell, b: c }
      shareRuler(aimLine.current)
    }
  }
  const onAimDown = (e: React.PointerEvent) => {
    if (!targeting || e.button !== 0 || spaceHeld) return
    e.preventDefault()
    e.stopPropagation()
    const p = toWorld(e)
    const hit = tokenAt(p)
    setAimError('')
    if (!shooter) {
      if (hit && shooterTokens.some((t) => t.id === hit.id)) setAimShooterId(hit.id)
      else setAimError(`click ${targeting.handle}'s token first`)
      return
    }
    const target = hit && hit.id !== shooter.id ? { element_id: hit.id } : { cell: cellOf(p) }
    api.aim({ character_id: targeting.characterId, weapon: targeting.weaponIndex, from_element: shooter.id, target, modifier: targeting.modifier })
      .then(() => {
        setTargeting(null)
        shareRuler(null)
      })
      .catch((err) => setAimError((err as Error).message))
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
    else api.placeToken(JSON.parse(token), Math.round(x - TOKEN_SIZE / 2), Math.round(y - TOKEN_SIZE / 2))
  }

  // ---- PLACE ON BOARD from the map maker: the middle of the view, snapped to the grid (by the server)
  const placed = useRef<Resource | null>(null)
  useEffect(() => {
    const r = pendingPlace
    if (!r?.grid || placed.current === r) return
    placed.current = r
    const vp = viewportRef.current!.getBoundingClientRect()
    const v = viewRef.current
    const cx = (vp.width / 2 - v.x) / v.zoom, cy = (vp.height / 2 - v.y) / v.zoom
    const w = r.grid.cols * CELL, h = r.grid.rows * CELL
    const x = clamp(Math.round(cx - w / 2), 0, WORLD - w), y = clamp(Math.round(cy - h / 2), 0, WORLD - h)
    api.placeElement(r.id, x, y).finally(onPlaced)
  }, [pendingPlace, onPlaced])

  // tokens sharing a map cell fan out slightly
  const fan: Record<string, number> = {}
  const byCell: Record<string, string[]> = {}
  for (const el of elements) {
    if (el.on_map) (byCell[`${el.on_map.map_id}:${el.on_map.c}:${el.on_map.r}`] ??= []).push(el.id)
  }
  for (const ids of Object.values(byCell)) {
    if (ids.length > 1) ids.sort().forEach((id, i) => { fan[id] = (i - (ids.length - 1) / 2) * FAN })
  }

  const onStrokeClick = (s: Stroke) => {
    if (tool === 'delete' && (isDm || s.user_id === me.id)) api.deleteStroke(s.id)
  }

  const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ')
  const userColor = (id?: string) => users.find((u) => u.id === id)?.color ?? 'var(--muted)'

  const cls = [
    'board', `board-tool-${tool ?? 'none'}`,
    selectTools || (isDm && tool === 'delete') ? 'board-editing' : '',
    spaceHeld ? 'board-space' : '', panning ? 'board-panning' : '', showGrid ? 'board-grid-on' : '',
    targeting ? 'board-aiming' : '',
  ].join(' ')
  const blast = (c: [number, number], r = combatRules.blast_radius) => ({
    left: (c[0] - r) * CELL, top: (c[1] - r) * CELL, width: (2 * r + 1) * CELL, height: (2 * r + 1) * CELL,
  })
  const aimInfo = targeting && shooterCell && aimCell
    ? aimLabel(combatRules, targeting.type, {
      squares: distance(shooterCell, aimCell, sqrt2), reach: squaresBetween(shooterCell, aimCell),
      sight: terrain.lineOfFire(shooterCell, aimCell), coverPenalty,
    })
    : null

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
      onDoubleClick={onViewportDoubleClick}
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
        {/* where a dragged map will land (under the map, which goes see-through while moving) */}
        {mapGhost && <div className="map-ghost" style={{ left: mapGhost.x, top: mapGhost.y, width: mapGhost.w, height: mapGhost.h, zIndex: mapGhost.z }} />}
        {/* MOVE squares from the start cell, going round walls, closed doors and furniture */}
        {moveCells && (
          <svg className="move-range" width={WORLD} height={WORLD}>
            <path className="move-range-fill" d={[...moveCells].map((k) => {
              const [c, r] = k.split(',').map(Number)
              return `M${c * CELL} ${r * CELL}h${CELL}v${CELL}h${-CELL}z`
            }).join('')} />
            <path className="move-range-edge" d={cellsOutline(moveCells)} fill="none" strokeLinecap="square" />
          </svg>
        )}
        {/* blast areas: attacks waiting to be confirmed, and your own aim with an explosive */}
        {attacks.filter((a) => a.area).map((a) => (
          <div key={a.user_id} className="aoe-range" style={blast(a.target.cell)} />
        ))}
        {targeting?.type.explosive && shooter && aimCell && <div className="aoe-range is-aiming" style={blast(aimCell)} />}
        {cellGhost && <div className="cell-ghost" style={{ left: cellGhost.x, top: cellGhost.y, width: CELL, height: CELL }} />}
        {elements.map((el) => {
          const isSel = selected?.id === el.id
          const grid = isGridMap(el)
          const dragging = draggingId === el.id
          const kind = el.token ? `token-${el.token.kind}` : el.resource?.map ? 'map' : el.resource?.type ?? 'missing'
          const off = dragging ? 0 : fan[el.id] ?? 0
          return (
            <div
              key={el.id}
              className={`board-element board-element-${kind} ${grid ? 'board-element-gridmap' : ''} ${el.hidden ? 'is-hidden' : ''} ${isSel ? 'is-selected' : ''} ${ownsToken(el) ? 'is-mine' : ''} ${dragging ? 'is-dragging' : ''}`}
              data-element-id={el.id}
              style={{
                left: el.x + off, top: el.y + off, width: el.w, height: el.h,
                zIndex: dragging && el.token ? 99998 : el.z,
                transform: el.rotation && !grid ? `rotate(${el.rotation}deg)` : undefined,
                '--glow': tokenColorOf(el),
              } as React.CSSProperties}
              onPointerDown={(e) => onElementDown(e, el)}
              onPointerMove={onElementMove}
              onPointerUp={onElementUp}
            >
              {grid && (
                // no room above a map at the top of the board: the tab goes just inside it
                <div className={`gridmap-head ${el.y < 22 ? 'is-inside' : ''} ${isDm ? 'is-grabbable' : ''}`}
                  title={isDm ? 'drag to move the map' : undefined}>
                  <span>╔═ MAP :: {el.resource!.name.toUpperCase()} · {el.resource!.grid!.cols}×{el.resource!.grid!.rows}</span>
                  {isDm && <span className="map-z">z{el.z}</span>}
                  {isDm && (
                    <button className="gridmap-edit" title="edit in the map maker (or double-click the map)"
                      onPointerDown={(e) => e.stopPropagation()} onClick={() => onEditMap(el.resource!.id)}>✎ EDIT</button>
                  )}
                </div>
              )}
              <div className="element-body">
                <ElementContent
                  el={el}
                  isDm={isDm}
                  tokenColor={tokenColorOf(el)}
                  tokenName={users.find((u) => u.id === tokenPlayerId(el))?.name}
                  where={el.on_map ? `on map ${cellLabel(el.on_map.c, el.on_map.r)}` : 'free'}
                  version={characterVersion[el.resource?.character_id ?? ''] ?? 0}
                  onPageChange={isDm ? (page) => {
                    setElements((els) => els.map((x) => (x.id === el.id ? { ...x, page } : x)))
                    api.updateElement(el.id, { page })
                  } : undefined}
                />
              </div>
              {el.hidden && isDm && <span className="hidden-tag">◌ hidden from players</span>}
              {isSel && !grid && CORNERS.map((c) => (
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
          style={{ pointerEvents: (tool === 'draw' || tool === 'erase') && !spaceHeld ? 'all' : 'none' }}
          onPointerDown={(e) => (tool === 'erase' ? onRubDown(e) : onDrawDown(e))}
          onPointerMove={(e) => (tool === 'erase' ? onRubMove(e) : onDrawMove(e))}
          onPointerUp={() => (tool === 'erase' ? onRubUp() : onDrawUp())}
          onPointerCancel={() => (tool === 'erase' ? onRubUp() : onDrawUp())}
          onPointerLeave={() => setEraserAt(null)}
        >
          {strokes.map((s) => rubbed?.[s.id] ? rubbed[s.id].map((pc, i) => (
            <path key={`${s.id}:${i}`} d={path(pc)} stroke={s.color} strokeWidth={s.width} fill="none" strokeLinecap="round" strokeLinejoin="round"
              style={{ pointerEvents: 'none' }} />
          )) : (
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
          {tool === 'erase' && eraserAt && (
            <circle className="eraser-cursor" cx={eraserAt[0]} cy={eraserAt[1]} r={ERASER_PX / view.zoom} strokeWidth={1.5 / view.zoom} />
          )}
          {drawing && (
            <path d={path(drawing)} stroke={isDm ? drawColor : me.color} strokeWidth={drawWidth} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          )}
        </svg>

        {/* doors on grid maps: opened and closed with no tool in hand (players: within their move) */}
        {!tool && !targeting && (isDm || myCells.size > 0) && (
          <svg className="board-doors" width={WORLD} height={WORLD}>
            {elements.filter(isGridMap).flatMap((el) => Object.entries(el.resource!.grid!.edges).filter(([key, kind]) => kind === 'door' && canWorkDoor(el, key)).map(([key]) => {
              const [x1, y1, x2, y2] = edgeLine(key)
              const open = !!el.open_doors?.includes(key)
              return (
                <line key={`${el.id}:${key}`} className={`door-hit ${open ? 'is-open' : ''}`} x1={el.x + x1} y1={el.y + y1} x2={el.x + x2} y2={el.y + y2}
                  strokeWidth={10 / view.zoom}
                  onPointerDown={(e) => { if (e.button !== 0 || spaceHeld) return; e.stopPropagation(); e.preventDefault(); toggleDoor(el, key) }}>
                  <title>{open ? 'open: click to close the door' : 'closed: click to open the door'}</title>
                </line>
              )
            }))}
          </svg>
        )}

        {/* The ruler sits on top of everything and only catches the pointer while it's in hand. */}
        <svg
          className="board-ruler"
          width={WORLD}
          height={WORLD}
          style={{ pointerEvents: tool === 'ruler' && !spaceHeld ? 'all' : 'none' }}
          onPointerDown={onRulerDown}
          onPointerMove={onRulerMove}
          onPointerUp={onRulerUp}
          onPointerCancel={onRulerUp}
        >
          {Object.entries(rulers).filter(([uid]) => uid !== me.id).map(([uid, r]) => (
            <RulerMark sqrt2={sqrt2} key={uid} ruler={{ ...r, live: false }} elements={elements} zoom={view.zoom}
              color={userColor(uid)} name={users.find((u) => u.id === uid)?.name || (users.find((u) => u.id === uid)?.is_dm ? 'DM' : '?')} />
          ))}
          {ruler && <RulerMark sqrt2={sqrt2} ruler={ruler} elements={elements} zoom={view.zoom} />}
          {attacks.map((a) => (
            <RulerMark sqrt2={sqrt2} key={`atk-${a.user_id}`} ruler={{ a: a.from_cell, b: a.target.cell, live: false }} elements={elements} zoom={view.zoom}
              color={a.user_color} name={a.handle} extra={a.can_fire ? `${a.dv != null ? `DV ${a.dv} · ` : ''}${Math.round(a.chance * 100)}%` : a.reason} attack />
          ))}
        </svg>

        {/* confirmed attacks flying (never catches the pointer) */}
        <ShotLayer shots={shots} elements={elements} users={users} zoom={view.zoom} world={WORLD} sound={shotSounds} onDone={onShotDone} />

        {/* aiming an attack: catches the pointer until a target is picked (Esc cancels) */}
        {targeting && (
          <svg className="board-aim" width={WORLD} height={WORLD} style={{ pointerEvents: spaceHeld ? 'none' : 'all' }}
            onPointerDown={onAimDown} onPointerMove={onAimMove}>
            {shooter && <rect className="aim-shooter" x={shooter.x} y={shooter.y} width={shooter.w} height={shooter.h} strokeWidth={2 / view.zoom} />}
            {!shooter && shooterTokens.map((t) => (
              <rect key={t.id} className="aim-pick" x={t.x} y={t.y} width={t.w} height={t.h} strokeWidth={2 / view.zoom} />
            ))}
            {shooterCell && aimCell && (
              <RulerMark sqrt2={sqrt2} ruler={{ a: shooterCell, b: aimCell, live: true }} elements={elements} zoom={view.zoom}
                extra={aimInfo?.text} bad={!aimInfo?.ok} attack />
            )}
          </svg>
        )}
      </div>

      {targeting && (
        <div className="aim-banner" role="status" onPointerDown={(e) => e.stopPropagation()}>
          <span>⌖ {attackVerb(targeting.type)} · {targeting.weapon}</span>
          <span className="aim-hint">
            {aimError || (!shooterTokens.length ? `${targeting.handle} has no token on the board`
              : !shooter ? `click ${targeting.handle}'s token` : 'click a target (a token, or a square) · Esc cancels')}
          </span>
          <button onClick={() => setTargeting(null)}>cancel</button>
        </div>
      )}

      {selected && <SelectionToolbar el={selected} view={view} users={users} characters={characters} onOpenSheet={onOpenSheet} onEditMap={onEditMap} />}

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

/** What a ruler end outlines: the (topmost) token standing in that tile, at its own size, or else the tile. */
function endBox(elements: BoardElement[], [c, r]: [number, number]) {
  let best: BoardElement | null = null
  for (const el of elements) {
    if (!el.token) continue
    const [tc, tr] = cellOf([el.x + el.w / 2, el.y + el.h / 2])
    if (tc === c && tr === r && (!best || el.z > best.z)) best = el
  }
  return best ? { x: best.x, y: best.y, w: best.w, h: best.h } : { x: c * CELL, y: r * CELL, w: CELL, h: CELL }
}

/** A measurement: both tiles outlined (or the tokens in them), a line between their centres, and the distance. */
function RulerMark({ ruler, elements, zoom, sqrt2, color, name, extra, bad, attack }: {
  ruler: Ruler
  /** a diagonal step costs √2 squares */
  sqrt2: boolean
  elements: BoardElement[]
  zoom: number
  /** someone else's ruler: their colour and name */
  color?: string
  name?: string
  /** after the distance, e.g. "DV 15" while aiming */
  extra?: string
  /** can't be done from here (out of range / reach) */
  bad?: boolean
  /** an attack's line rather than a measurement */
  attack?: boolean
}) {
  const { a, b } = ruler
  const [ax, ay] = cellCentre(a), [bx, by] = cellCentre(b)
  const n = distance(a, b, sqrt2)
  // name the tiles when both are on the same grid map
  const ma = mapCellAt(elements, ax, ay), mb = mapCellAt(elements, bx, by)
  const tiles = ma && mb && ma.el.id === mb.el.id ? `${cellLabel(ma.c, ma.r)} → ${cellLabel(mb.c, mb.r)}` : ''
  const k = 1 / zoom // keep strokes and text the same size on screen
  const label = `${name ? `${name}: ` : ''}${fmtSquares(n)} sq · ${fmtSquares(n * METRES_PER_CELL)} m${extra ? ` · ${extra}` : ''}`
  // the label sits past the end tile, on the side away from the start
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1
  const lx = bx + (dx / len) * (CELL * 0.6 + 6 * k), ly = by + (dy / len) * (CELL * 0.6 + 6 * k)
  const anchor = Math.abs(dx) < 1 ? 'middle' : dx > 0 ? 'start' : 'end'
  return (
    <g className={`ruler ${ruler.live ? 'is-live' : ''} ${name ? 'ruler-other' : 'ruler-mine'} ${attack ? 'ruler-attack' : ''} ${bad ? 'is-bad' : ''}`}
      style={color ? ({ '--ruler': color } as React.CSSProperties) : undefined} role="img" aria-label={`Distance: ${label}${tiles ? `, ${tiles}` : ''}`}>
      <title>{`${label}${tiles ? ` · ${tiles}` : ''} (a diagonal step counts as ${sqrt2 ? '√2 squares' : 'one square'})`}</title>
      {[a, b].map((cell, i) => {
        const box = endBox(elements, cell)
        return <rect key={i} className="ruler-cell" x={box.x} y={box.y} width={box.w} height={box.h} strokeWidth={2 * k} />
      })}
      <line className="ruler-line" x1={ax} y1={ay} x2={bx} y2={by} strokeWidth={2 * k} strokeDasharray={`${6 * k} ${4 * k}`} />
      <circle className="ruler-end" cx={ax} cy={ay} r={3 * k} />
      <circle className="ruler-end" cx={bx} cy={by} r={3 * k} />
      <text className="ruler-label" x={lx} y={ly} fontSize={13 * k} textAnchor={anchor} dominantBaseline="central" strokeWidth={3 * k}>
        {label}
        {tiles && <tspan className="ruler-tiles" x={lx} dy={15 * k} fontSize={10 * k}>{tiles}</tspan>}
      </text>
    </g>
  )
}

/** Floating toolbar above the selected element (DMView artboard). Lives in screen space. */
function SelectionToolbar({ el, view, users, characters, onOpenSheet, onEditMap }: {
  el: BoardElement
  view: View
  users: User[]
  characters: CharacterSummary[]
  onOpenSheet: (id: string) => void
  onEditMap: (resourceId: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const b = bounds(el)
  const left = view.x + b.minX * view.zoom
  // above the element (and above a map's header tab)
  const top = view.y + (b.minY - (isGridMap(el) ? 22 : 0)) * view.zoom - 48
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
  const sheetId = el.resource?.type === 'sheet' ? el.resource.character_id
    : el.token?.kind === 'sheet' ? el.token.character_id : player?.character_id ?? undefined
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
      {isGridMap(el) && <button aria-label="Edit map" title="Edit map in the map maker" onClick={() => onEditMap(el.resource!.id)}>✎</button>}
      {!!el.rotation && <button aria-label="Reset rotation" title="Reset rotation" onClick={() => api.updateElement(el.id, { rotation: 0 })}>⟲</button>}
      <button className="danger" aria-label="Delete from board" title="Delete from board (X)" onClick={() => api.deleteElement(el.id)}>⌫</button>
    </div>
  )
}

function ElementContent({ el, isDm, tokenColor, tokenName, where, version, onPageChange }: {
  el: BoardElement
  isDm: boolean
  tokenColor: string
  tokenName?: string
  /** tokens: "on map C4 R5" or "free" */
  where: string
  version: number
  onPageChange?: (page: number) => void
}) {
  if (el.token) {
    const t = el.token
    if (t.kind === 'pc' || t.kind === 'sheet') {
      const label = t.handle && tokenName && t.handle !== tokenName ? `${t.handle} (${tokenName})` : t.handle || tokenName || ''
      // A one-cell square: portrait (or initial) over a health bar.
      const hp = t.hp
      const state = !hp ? '' : hp.current <= 0 ? 'hp-down' : hp.current < hp.seriously_wounded ? 'hp-hurt' : 'hp-ok'
      const hpText = hp ? ` · HP ${hp.current}/${hp.max}${state === 'hp-down' ? ' (mortally wounded)' : state === 'hp-hurt' ? ' (seriously wounded)' : ''}` : ''
      return (
        <div className={`token token-pc ${t.sheet_kind === 'npc' ? `token-npc ${t.owner_id ? 'token-hireling' : ''}` : ''} ${state}`} style={{ borderColor: tokenColor, color: tokenColor, fontSize: Math.min(el.w, el.h) * 0.42 }}
          title={`${label || 'token'}${hpText} · ${where}`}>
          <div className="token-face">
            {t.portrait ? <img src={t.portrait} alt="" draggable={false} /> : (t.handle || tokenName || '?').charAt(0).toUpperCase()}
          </div>
          {hp && (
            <div className="token-hp" role="meter" aria-label="HP" aria-valuemin={0} aria-valuemax={hp.max} aria-valuenow={hp.current}>
              <span style={{ width: `${Math.max(0, Math.min(1, hp.current / hp.max)) * 100}%` }} />
            </div>
          )}
        </div>
      )
    }
    return (
      <div className={`token token-enemy ${t.icon ? 'token-custom' : ''}`} title={`${t.label || 'enemy'} · ${where}`}
        style={{ fontSize: Math.min(el.w, el.h) * 0.55, ...(t.color ? { borderColor: t.color, color: t.color } : {}) }}>
        {t.icon || '☠'}
      </div>
    )
  }
  const r = el.resource
  if (!r) return <div className="element-missing">missing resource</div>
  if (r.type === 'gridmap' && r.grid) return <GridMapView map={r.grid} className="board-gridmap" openDoors={el.open_doors} />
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
