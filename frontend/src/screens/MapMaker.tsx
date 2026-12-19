import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { Resource } from '../types'
import { SectionRule, SlantButton, Wordmark } from '../theme/primitives'
import GridMapView from '../map/GridMapView'
import InkPicker from '../map/InkPicker'
import KindEditor, { KindSwatch } from '../map/KindEditor'
import {
  ALL_LAYERS, INKS, ROTATIONS, TEXT_SIZES, textAt, textHalfSize, BRUSH_SIZES, brushCells, CELL, cellAt, clampCell, edgePath, nearestCorner, paintCells, rectCells, cellKey, cellLabel, counts, EDGES, edgeAt, edgeLine, emptyMap, FLOORS, imageAt, LAYERS,
  MAX_CELLS, MIN_CELLS, PROPS, clearKind, kindUses,
  resizeMap, sizeLabel,
  type EdgeId, type FloorId, type GridMap, type LayerId, type LibraryKind, type MapImage, type MapKind, type MapText, type PropId,
} from '../map/grid'

type Mode = 'tile' | 'image' | 'edge' | 'draw' | 'text' | 'erase'
const MODES: [Mode, string, string, string][] = [
  ['tile', '▦', 'TILE', 'Paint floor tiles and props'],
  ['image', '▧', 'IMAGE', 'Draw library images onto the map'],
  ['edge', '┃', 'EDGE', 'Walls, doors and windows on the grid lines'],
  ['draw', '✎', 'DRAW', 'Freehand anywhere, ignoring the grid'],
  ['text', 'T', 'TEXT', 'Write on the ground'],
  ['erase', '⌫', 'ERASE', 'Remove things'],
]
const WIDTHS = [2, 4, 8]
const OPACITIES = [1, 0.7, 0.4]
const ANCHORS = ['top left', 'top', 'top right', 'left', 'centre', 'right', 'bottom left', 'bottom', 'bottom right']
const ROTATION_LABELS = ['→', '↓', '←', '↑']
type EraseKind = 'tiles' | 'images' | 'edges' | 'draw' | 'text'
const ERASE_KINDS: [EraseKind, string][] = [['tiles', 'tiles + props'], ['images', 'images'], ['edges', 'edges'], ['draw', 'drawing'], ['text', 'text']]
type TextStyle = Pick<MapText, 'size' | 'color' | 'rotation' | 'opacity'>
const textBox = (t: MapText, pad: number, className: string) => {
  const [hw, hh] = textHalfSize(t)
  return <rect className={className} x={t.x - hw - pad} y={t.y - hh - pad} width={2 * (hw + pad)} height={2 * (hh + pad)}
    transform={t.rotation ? `rotate(${t.rotation} ${t.x} ${t.y})` : undefined} pointerEvents="none" />
}
/** undo steps kept per editing session */
const HISTORY = 100
/** gap between the map and the edge of its area */
const STAGE_PAD = 24

const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5)
const newId = () => Math.random().toString(36).slice(2, 10)
const isTyping = (t: EventTarget | null) => t instanceof Element && !!t.closest('input, textarea, select, [contenteditable="true"]')

interface Gesture {
  /** the map before this drag, for undo */
  before: GridMap
  last: [number, number]
  edgeOp: 'add' | 'remove'
  /** edge line / fill rectangle being dragged: corners (edges) or cells (fill), start and end */
  span?: { a: [number, number]; b: [number, number] }
  /** image mode: moving an image (pointer offset from its corner) */
  move?: { id: string; ox: number; oy: number }
  /** text mode: moving a text (pointer offset from its middle) */
  textMove?: { id: string; ox: number; oy: number }
}

/**
 * The DM's map maker (MapMaker artboard): paint floor tiles and props on a grid, draw library
 * images, walls and doors on grid lines, and freehand ink; resize any time from an anchor; undo
 * everything. Saved maps live in the asset tray under MAPS.
 */
export default function MapMaker({ resourceId, resources, onClose, onPlace, onOpen }: {
  /** null: a new map */
  resourceId: string | null
  /** the DM's asset library (for IMAGE mode) */
  resources: Resource[]
  onClose: () => void
  /** saved, back to the board: drop it in the middle of the DM's view */
  onPlace: (map: Resource) => void
  /** switch to another saved map (null: a new one) */
  onOpen: (resourceId: string | null) => void
}) {
  const [id, setId] = useState(resourceId)
  const [loading, setLoading] = useState(!!resourceId)
  const [map, setMapState] = useState<GridMap>(() => emptyMap())
  const mapRef = useRef(map)
  const setMap = useCallback((m: GridMap) => {
    mapRef.current = m
    setMapState(m)
  }, [])
  const [name, setName] = useState('Untitled map')
  // what was last saved (or loaded): unsaved changes = anything different
  const [baseline, setBaseline] = useState<{ map: GridMap; name: string }>({ map, name })
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [past, setPast] = useState<GridMap[]>([])
  const [future, setFuture] = useState<GridMap[]>([])

  const [mode, setMode] = useState<Mode>('tile')
  // a FloorId, a PropId or a library type's id
  const [brush, setBrush] = useState<string>('street')
  // the floor / prop type being made (id null) or changed
  const [kindEdit, setKindEdit] = useState<{ id: string | null; kind: MapKind } | null>(null)
  // the shared library of floor / prop types (every map can use them)
  const [library, setLibrary] = useState<LibraryKind[]>([])
  const libKinds = useMemo<Record<string, MapKind>>(() => Object.fromEntries(library.map((k) => [k.id, k])), [library])
  const [tileTool, setTileTool] = useState<'paint' | 'fill'>('paint')
  const [brushSize, setBrushSize] = useState(1)
  // fill: a drag paints the whole rectangle between the cells where it starts and ends
  const [rectDrag, setRectDrag] = useState<{ a: [number, number]; b: [number, number] } | null>(null)
  const [edgeType, setEdgeType] = useState<EdgeId>('wall')
  const [asset, setAsset] = useState<string | null>(null)
  const [snapImages, setSnapImages] = useState(true)
  const [ink, setInk] = useState(INKS[0])
  const [width, setWidth] = useState(4)
  // text mode: the look of new text (and of the selected text, which the palette edits)
  const [textStyle, setTextStyle] = useState<TextStyle>({ size: 20, color: '#e6e1f0', rotation: 0, opacity: 1 })
  const [selTextId, setSelTextId] = useState<string | null>(null)
  // the text being typed in place: an existing one (id) or a new one at x, y
  const [editing, setEditingState] = useState<{ id: string | null; x: number; y: number; value: string } | null>(null)
  const editingRef = useRef(editing)
  const setEditing = (e: typeof editing) => {
    editingRef.current = e
    setEditingState(e)
  }
  const [erase, setErase] = useState<Record<EraseKind, boolean>>({ tiles: true, images: true, edges: true, draw: true, text: true })
  const [layers, setLayers] = useState<Record<LayerId, boolean>>(ALL_LAYERS)
  const [anchor, setAnchor] = useState<[number, number]>([0, 0])
  const [selId, setSelId] = useState<string | null>(null)
  const [hover, setHover] = useState<[number, number] | null>(null)
  const [draft, setDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  // edge mode: a drag draws a line of edges between the grid corners nearest its start and end
  const [edgeDrag, setEdgeDrag] = useState<{ a: [number, number]; b: [number, number] } | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [uploaded, setUploaded] = useState<Resource[]>([])
  const gesture = useRef<Gesture | null>(null)
  const [movingImage, setMovingImage] = useState(false)

  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState({ w: 800, h: 600 })

  const dirty = map !== baseline.map || name !== baseline.name
  // drawn with the library's types
  const shown = useMemo(() => ({ ...map, kinds: libKinds }), [map, libKinds])
  const W = map.cols * CELL, H = map.rows * CELL
  const scale = Math.min(1, (stage.w - 2 * STAGE_PAD) / W, (stage.h - 2 * STAGE_PAD) / H)
  const n = useMemo(() => counts(map), [map])
  const sel = map.images.find((im) => im.id === selId) ?? null
  const texts = map.texts ?? []
  const selText = texts.find((t) => t.id === selTextId) ?? null

  // ---- load an existing map
  useEffect(() => {
    if (!resourceId) return
    api.map(resourceId).then((r) => {
      // the server adds the library types the map uses; the editor has the whole library
      const m: GridMap = { ...(r.grid ?? emptyMap()) }
      delete m.kinds
      setMap(m)
      setName(r.name)
      setBaseline({ map: m, name: r.name })
      const at = (r as Resource & { updated_at?: number }).updated_at
      setSavedAt(at ? at * 1000 : null)
      setLoading(false)
    }).catch((e) => setError(`couldn't load the map — ${(e as Error).message}`))
  }, [resourceId, setMap])

  // ---- fit the map into the middle area
  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setStage({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // ---- undo: every drag, click, resize, opacity change or removal is one step
  const commit = useCallback((next: GridMap) => {
    const cur = mapRef.current
    if (next === cur) return
    setPast((p) => [...p, cur].slice(-HISTORY))
    setFuture([])
    setMap(next)
  }, [setMap])
  const undo = useCallback(() => {
    if (!past.length) return
    setFuture([...future, mapRef.current])
    setMap(past[past.length - 1])
    setPast(past.slice(0, -1))
    setSelId(null)
    setSelTextId(null)
  }, [past, future, setMap])
  const redo = useCallback(() => {
    if (!future.length) return
    setPast([...past, mapRef.current].slice(-HISTORY))
    setMap(future[future.length - 1])
    setFuture(future.slice(0, -1))
    setSelId(null)
    setSelTextId(null)
  }, [past, future, setMap])

  const removeImage = useCallback((imId: string) => {
    const m = mapRef.current
    commit({ ...m, images: m.images.filter((im) => im.id !== imId) })
    setSelId(null)
  }, [commit])
  const removeText = useCallback((tId: string) => {
    const m = mapRef.current
    commit({ ...m, texts: (m.texts ?? []).filter((t) => t.id !== tId) })
    setSelTextId(null)
  }, [commit])
  const updateText = (tId: string, patch: Partial<MapText>) => {
    const m = mapRef.current
    commit({ ...m, texts: (m.texts ?? []).map((t) => (t.id === tId ? { ...t, ...patch } : t)) })
  }
  /** Change the look of new text, and of the selected text. */
  const styleText = (patch: Partial<TextStyle>) => {
    setTextStyle((s) => ({ ...s, ...patch }))
    if (selTextId) updateText(selTextId, patch)
  }

  /** Done typing in place: add, change or (emptied) remove the text. */
  const finishEdit = (keep = true) => {
    const ed = editingRef.current
    if (!ed) return
    setEditing(null)
    if (!keep) return
    const words = ed.value.split(/\s+/).filter(Boolean).join(' ').slice(0, 200)
    const m = mapRef.current
    if (ed.id) {
      if (!words) removeText(ed.id)
      else updateText(ed.id, { text: words })
    } else if (words) {
      const t: MapText = { id: newId(), text: words, x: Math.round(ed.x * 10) / 10, y: Math.round(ed.y * 10) / 10, ...textStyle }
      commit({ ...m, texts: [...(m.texts ?? []), t] })
      setSelTextId(t.id)
    }
  }
  const editText = (t: MapText) => {
    setSelTextId(t.id)
    setEditing({ id: t.id, x: t.x, y: t.y, value: t.text })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return
      const k = e.key.toLowerCase()
      if ((e.metaKey || e.ctrlKey) && k === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      } else if ((e.metaKey || e.ctrlKey) && k === 'y') {
        e.preventDefault()
        redo()
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && mode === 'image' && selId) {
        e.preventDefault()
        removeImage(selId)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && mode === 'text' && selTextId) {
        e.preventDefault()
        removeText(selTextId)
      } else if (e.key === 'Enter' && mode === 'text' && selTextId) {
        const t = mapRef.current.texts?.find((x) => x.id === selTextId)
        if (t) {
          e.preventDefault()
          editText(t)
        }
      } else if (e.key === 'Escape') {
        setSelId(null)
        setSelTextId(null)
        setLeaving(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo, removeImage, removeText, selId, selTextId, mode])

  // ---- pointer on the map, in map px
  const toMap = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect()
    const k = r.width / W
    return [(e.clientX - r.left) / k, (e.clientY - r.top) / k]
  }
  const edgeTol = Math.min(14, Math.max(9, 8 / scale))

  const draftRect = (d: NonNullable<typeof draft>) => {
    let x0 = Math.min(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), x1 = Math.max(d.x0, d.x1), y1 = Math.max(d.y0, d.y1)
    if (snapImages) {
      x0 = Math.floor(x0 / CELL) * CELL
      y0 = Math.floor(y0 / CELL) * CELL
      x1 = Math.max(x0 + CELL, Math.ceil(x1 / CELL) * CELL)
      y1 = Math.max(y0 + CELL, Math.ceil(y1 / CELL) * CELL)
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  }

  /** Paint / place / erase at one map point (tile, edge and erase modes). */
  const applyAt = (m: GridMap, x: number, y: number, g: Gesture): GridMap => {
    const cell = cellAt(m, x, y)
    const k = cell && cellKey(...cell)
    if (mode === 'tile' && cell) {
      return paintCells(m, brushCells(m, ...cell, brushSize), brush, libKinds)
    }
    if (mode === 'edge') {
      const key = edgeAt(m, x, y, edgeTol)
      if (!key) return m
      if (g.edgeOp === 'add') return m.edges[key] === edgeType ? m : { ...m, edges: { ...m.edges, [key]: edgeType } }
      if (!m.edges[key]) return m
      const edges = { ...m.edges }
      delete edges[key]
      return { ...m, edges }
    }
    if (mode === 'erase') {
      let next = m
      // a prop goes before its floor; a floor under an image waits until the image is gone
      if (erase.tiles && k) {
        if (next.props[k]) {
          const props = { ...next.props }
          delete props[k]
          next = { ...next, props }
        } else if (next.tiles[k] && !(erase.images && imageAt(next, x, y))) {
          const tiles = { ...next.tiles }
          delete tiles[k]
          next = { ...next, tiles }
        }
      }
      if (erase.text) {
        const hit = textAt(next, x, y)
        if (hit) next = { ...next, texts: (next.texts ?? []).filter((t) => t.id !== hit.id) }
      }
      if (erase.images && next === m) {
        const hit = imageAt(next, x, y)
        if (hit) next = { ...next, images: next.images.filter((im) => im.id !== hit.id) }
      }
      if (erase.edges) {
        const key = edgeAt(next, x, y, edgeTol)
        if (key && next.edges[key]) {
          const edges = { ...next.edges }
          delete edges[key]
          next = { ...next, edges }
        }
      }
      if (erase.draw) {
        const keep = next.strokes.filter((s) => !s.points.some(([px, py]) => Math.hypot(px - x, py - y) < 8 + s.width / 2))
        if (keep.length !== next.strokes.length) next = { ...next, strokes: keep }
      }
      return next
    }
    return m
  }

  /** A line that starts on an edge of the same type removes edges instead of adding them. */
  const lineRemoves = (m: GridMap, path: string[]) => m.edges[path[0]] === edgeType
  const lineOfEdges = (m: GridMap, path: string[]): GridMap => {
    const edges = { ...m.edges }
    const remove = lineRemoves(m, path)
    for (const k of path) {
      if (remove) delete edges[k]
      else edges[k] = edgeType
    }
    return { ...m, edges }
  }

  /** Apply along the segment from the last point, so a fast drag doesn't skip cells. */
  const sweep = (m: GridMap, from: [number, number], to: [number, number], g: Gesture) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 6))
    for (let i = 1; i <= steps; i++) m = applyAt(m, from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps, g)
    return m
  }

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || loading) return
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    const p = toMap(e)
    const m = mapRef.current
    const g: Gesture = { before: m, last: p, edgeOp: 'add' }
    gesture.current = g
    if (mode === 'image') {
      const hit = imageAt(m, p[0], p[1])
      if (hit) {
        setSelId(hit.id)
        g.move = { id: hit.id, ox: p[0] - hit.x, oy: p[1] - hit.y }
        setMovingImage(true)
      } else {
        setSelId(null)
        if (asset) setDraft({ x0: p[0], y0: p[1], x1: p[0], y1: p[1] })
      }
      return
    }
    if (mode === 'draw') {
      setMap({ ...m, strokes: [...m.strokes, { color: ink, width, points: [p] }] })
      return
    }
    if (mode === 'text') {
      // a click while typing only finishes the text
      if (editingRef.current) {
        finishEdit()
        gesture.current = null
        return
      }
      const hit = textAt(m, p[0], p[1], 4 / scale)
      if (hit) {
        setSelTextId(hit.id)
        g.textMove = { id: hit.id, ox: p[0] - hit.x, oy: p[1] - hit.y }
        setMovingImage(true)
      } else {
        setSelTextId(null)
        gesture.current = null
        setEditing({ id: null, x: Math.max(0, Math.min(W, p[0])), y: Math.max(0, Math.min(H, p[1])), value: '' })
      }
      return
    }
    if (mode === 'edge') {
      // nothing changes until release: a click toggles the nearest line, a drag draws a line of edges
      const v = nearestCorner(m, p[0], p[1])
      g.span = { a: v, b: v }
      setEdgeDrag(g.span)
      return
    }
    if (mode === 'tile' && tileTool === 'fill') {
      // nothing changes until release: the rectangle is previewed while dragging
      const cell = cellAt(m, p[0], p[1])
      if (cell) {
        g.span = { a: cell, b: cell }
        setRectDrag(g.span)
      } else gesture.current = null
      return
    }
    setMap(applyAt(m, p[0], p[1], g))
  }

  const onMove = (e: React.PointerEvent) => {
    const p = toMap(e)
    setHover(p)
    const g = gesture.current
    if (!g) return
    const m = mapRef.current
    if (mode === 'tile' && tileTool === 'fill') {
      const b = clampCell(m, p[0], p[1])
      if (g.span && (g.span.b[0] !== b[0] || g.span.b[1] !== b[1])) {
        g.span = { ...g.span, b }
        setRectDrag(g.span)
      }
      return
    }
    if (mode === 'image') {
      if (g.move) {
        let x = p[0] - g.move.ox, y = p[1] - g.move.oy
        if (snapImages) {
          x = Math.round(x / CELL) * CELL
          y = Math.round(y / CELL) * CELL
        }
        const im = m.images.find((i) => i.id === g.move!.id)
        if (im && (im.x !== x || im.y !== y)) setMap({ ...m, images: m.images.map((i) => (i.id === im.id ? { ...i, x, y } : i)) })
      } else {
        setDraft((d) => d && { ...d, x1: p[0], y1: p[1] })
      }
      return
    }
    if (mode === 'text') {
      if (g.textMove) {
        const tm = g.textMove
        const x = Math.round(Math.max(0, Math.min(W, p[0] - tm.ox)) * 10) / 10
        const y = Math.round(Math.max(0, Math.min(H, p[1] - tm.oy)) * 10) / 10
        setMap({ ...m, texts: (m.texts ?? []).map((t) => (t.id === tm.id ? { ...t, x, y } : t)) })
      }
      return
    }
    if (mode === 'draw') {
      const s = m.strokes[m.strokes.length - 1]
      const last = s?.points[s.points.length - 1]
      if (s && (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 2 / scale)) {
        setMap({ ...m, strokes: [...m.strokes.slice(0, -1), { ...s, points: [...s.points, p] }] })
      }
      return
    }
    if (mode === 'edge') {
      const b = nearestCorner(m, p[0], p[1])
      if (g.span && (g.span.b[0] !== b[0] || g.span.b[1] !== b[1])) {
        g.span = { ...g.span, b }
        setEdgeDrag(g.span)
      }
      return
    }
    setMap(sweep(m, g.last, p, g))
    g.last = p
  }

  const onUp = () => {
    const g = gesture.current
    gesture.current = null
    setMovingImage(false)
    if (!g) return
    let m = mapRef.current
    if (mode === 'tile' && g.span) {
      setRectDrag(null)
      m = paintCells(m, rectCells(g.span.a, g.span.b), brush, libKinds)
      setMap(m)
    }
    if (mode === 'edge') {
      const path = g.span ? edgePath(g.span.a, g.span.b) : []
      setEdgeDrag(null)
      if (path.length) {
        m = lineOfEdges(m, path)
      } else {
        // a click: toggles the nearest line
        const key = edgeAt(m, g.last[0], g.last[1], edgeTol)
        g.edgeOp = key && m.edges[key] === edgeType ? 'remove' : 'add'
        m = applyAt(m, g.last[0], g.last[1], g)
      }
      setMap(m)
    }
    if (mode === 'image' && draft) {
      const r = draftRect(draft)
      setDraft(null)
      const a = assets.find((x) => x.id === asset)
      if (a && r.w >= 12 && r.h >= 12) {
        const im: MapImage = { id: newId(), resource_id: a.id, name: a.name, ...r, opacity: 1 }
        m = { ...m, images: [...m.images, im] }
        setMap(m)
        setSelId(im.id)
      }
    }
    if (m !== g.before) {
      setPast((p) => [...p, g.before].slice(-HISTORY))
      setFuture([])
    }
  }

  // ---- size: grows or shrinks away from the anchor; each click is one undo step
  const resize = (cols: number, rows: number) => commit(resizeMap(mapRef.current, cols, rows, anchor))

  // ---- assets for IMAGE mode: the library's images (and anything uploaded here)
  const assets = useMemo(() => {
    const lib = resources.filter((r) => r.type === 'image' || r.type === 'gif')
    return [...lib, ...uploaded.filter((u) => !lib.some((r) => r.id === u.id))]
  }, [resources, uploaded])
  const upload = async (files: FileList | null) => {
    const f = files?.[0]
    if (!f) return
    setError('')
    try {
      const r = await api.upload(f)
      setUploaded((u) => [...u, r])
      setAsset(r.id)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // ---- saving
  const save = async (): Promise<Resource | null> => {
    const m = mapRef.current, nm = name
    setSaving(true)
    setError('')
    try {
      const r = id ? await api.saveMap(id, nm, m) : await api.createMap(nm, m)
      setId(r.id)
      if (!nm.trim()) setName(r.name)
      setBaseline({ map: m, name: nm.trim() ? nm : r.name })
      setSavedAt(Date.now())
      refreshLibrary()
      return r
    } catch (e) {
      setError(`couldn't save — ${(e as Error).message}`)
      return null
    } finally {
      setSaving(false)
    }
  }
  const place = async () => {
    const r = await save()
    if (r) onPlace(r)
  }
  const back = () => (dirty ? setLeaving(true) : onClose())
  const savedMaps = useMemo(() => resources.filter((r) => r.type === 'gridmap').sort((a, b) => a.name.localeCompare(b.name)), [resources])

  // ---- the shared library of floor / prop types
  const kinds = libKinds
  const libraryOf = (layer: MapKind['layer']) => library.filter((k) => k.layer === layer)
  const refreshLibrary = useCallback(() => {
    api.mapKinds().then(setLibrary).catch((e) => setError(`couldn't load your tile types — ${(e as Error).message}`))
  }, [])
  useEffect(refreshLibrary, [refreshLibrary])
  const saveKind = async (kid: string | null, k: MapKind) => {
    setError('')
    try {
      const out = kid ? await api.saveMapKind(kid, k) : await api.createMapKind(k)
      setLibrary((lib) => (kid ? lib.map((x) => (x.id === kid ? out : x)) : [...lib, out]))
      setBrush(out.id)
      setKindEdit(null)
    } catch (e) {
      setError(`couldn't save the type — ${(e as Error).message}`)
    }
  }
  const deleteKind = async (kid: string) => {
    setError('')
    try {
      await api.deleteMapKind(kid)
    } catch (e) {
      setError(`couldn't delete the type — ${(e as Error).message}`)
      return
    }
    // the server cleared it from the saved maps; clear it here too, without making this map look changed
    const cur = mapRef.current
    const cleared = clearKind(cur, kid)
    setBaseline((b) => ({ ...b, map: b.map === cur ? cleared : clearKind(b.map, kid) }))
    setMap(cleared)
    if (brush === kid) setBrush(kinds[kid]?.layer === 'prop' ? 'crate' : 'street')
    setLibrary((lib) => lib.filter((x) => x.id !== kid))
    setKindEdit(null)
  }
  const newKind = (layer: MapKind['layer']): MapKind =>
    layer === 'floor' ? { layer, label: '', glyph: '', fg: '#00f0ff', bg: '#1d1830' } : { layer, label: '', glyph: '◆', fg: '#ffd319', solid: true }
  // the type editor opens under its own section
  const kindEditor = (layer: MapKind['layer']) => {
    if (kindEdit?.kind.layer !== layer) return null
    const lk = kindEdit.id ? library.find((x) => x.id === kindEdit.id) : undefined
    // saved maps using it, other than this one
    const savedHere = !!(id && kindEdit.id && kindUses(baseline.map, kindEdit.id))
    return (
      <KindEditor key={kindEdit.id ?? `new-${layer}`} kind={kindEdit.kind} isNew={!kindEdit.id}
        uses={kindEdit.id ? kindUses(map, kindEdit.id) : 0} otherMaps={Math.max(0, (lk?.maps ?? 0) - (savedHere ? 1 : 0))} images={assets}
        onSave={(k) => saveKind(kindEdit.id, k)} onCancel={() => setKindEdit(null)} onDelete={() => kindEdit.id && deleteKind(kindEdit.id)} />
    )
  }
  const kindPalette = (layer: MapKind['layer']) => (
    <>
      {libraryOf(layer).map((k) => (
        <div key={k.id} className={`mm-kind ${brush === k.id ? 'on' : ''}`}>
          <button className={`mm-pick ${brush === k.id ? 'on' : ''}`} aria-pressed={brush === k.id} title={k.layer === 'prop' ? (k.solid ? 'solid: blocks movement, gives cover' : 'flat: walk over it') : undefined}
            onClick={() => setBrush(k.id)} onDoubleClick={() => setKindEdit({ id: k.id, kind: k })}>
            <KindSwatch kind={k} />
            <span>{k.label}</span>
          </button>
          <button className="mm-kind-edit" aria-label={`Edit ${k.label}`} title="edit this type" onClick={() => setKindEdit({ id: k.id, kind: k })}>✎</button>
        </div>
      ))}
      <button className="mm-pick mm-kind-new" onClick={() => setKindEdit({ id: null, kind: newKind(layer) })}>
        <span className={layer === 'floor' ? 'mm-floor-sw' : 'mm-prop-sw'}>＋</span><span>new {layer}</span>
      </button>
    </>
  )
  const open = (target: string) => {
    if (dirty && !confirm(`Leave ${name || 'this map'} without saving? Your changes will be lost.`)) return
    finishEdit(false)
    onOpen(target === 'new' ? null : target)
  }

  // ---- what's under the cursor
  const hoverCell = hover && cellAt(map, hover[0], hover[1])
  const hoverText = hover && ((mode === 'text' && !editing && !movingImage) || (mode === 'erase' && erase.text))
    ? textAt(map, hover[0], hover[1], mode === 'text' ? 4 / scale : 0) : null
  const highlight = (() => {
    if (!hover || mode === 'draw' || mode === 'image' || mode === 'text') return null
    const col = mode === 'erase' ? 'var(--magenta)' : 'var(--yellow)'
    if (hoverText) return textBox(hoverText, 2, 'mm-hover-text')
    if (mode === 'tile' && rectDrag) {
      // the rectangle being dragged out
      const c0 = Math.min(rectDrag.a[0], rectDrag.b[0]), r0 = Math.min(rectDrag.a[1], rectDrag.b[1])
      const w = (Math.abs(rectDrag.a[0] - rectDrag.b[0]) + 1) * CELL, h = (Math.abs(rectDrag.a[1] - rectDrag.b[1]) + 1) * CELL
      return (
        <g className="mm-fill-preview" pointerEvents="none">
          <rect x={c0 * CELL} y={r0 * CELL} width={w} height={h} fill={col} fillOpacity={0.15} />
          <rect className="mm-hover-cell" x={c0 * CELL + 1} y={r0 * CELL + 1} width={w - 2} height={h - 2} stroke={col} />
          <text className="mm-fill-size" x={c0 * CELL + w / 2} y={r0 * CELL + h / 2} fill={col} fontSize={12}>{w / CELL}×{h / CELL}</text>
        </g>
      )
    }
    if (mode === 'edge' && edgeDrag && (edgeDrag.a[0] !== edgeDrag.b[0] || edgeDrag.a[1] !== edgeDrag.b[1])) {
      // the line being dragged: yellow where it adds, magenta where it removes
      const path = edgePath(edgeDrag.a, edgeDrag.b)
      const c = lineRemoves(map, path) ? 'var(--magenta)' : 'var(--yellow)'
      return (
        <g className="mm-edge-line" pointerEvents="none">
          <line x1={edgeDrag.a[0] * CELL} y1={edgeDrag.a[1] * CELL} x2={edgeDrag.b[0] * CELL} y2={edgeDrag.b[1] * CELL}
            stroke={c} strokeWidth={1} strokeDasharray="3 3" strokeOpacity={0.6} />
          {path.map((k) => {
            const [x1, y1, x2, y2] = edgeLine(k)
            return <line key={k} className="mm-hover-edge" x1={x1} y1={y1} x2={x2} y2={y2} stroke={c} strokeWidth={4} />
          })}
          {[edgeDrag.a, edgeDrag.b].map(([x, y], i) => <circle key={i} cx={x * CELL} cy={y * CELL} r={4} fill={c} />)}
        </g>
      )
    }
    const key = mode === 'edge' || (mode === 'erase' && erase.edges) ? edgeAt(map, hover[0], hover[1], edgeTol) : null
    if (key && (mode === 'edge' || map.edges[key])) {
      const [x1, y1, x2, y2] = edgeLine(key)
      return <line className="mm-hover-edge" x1={x1} y1={y1} x2={x2} y2={y2} stroke={col} strokeWidth={4} />
    }
    if (mode === 'tile' && hoverCell) {
      // what a click would paint: the brush's square (fill: the one cell a drag starts from)
      const cells = tileTool === 'fill' ? [hoverCell] : brushCells(map, ...hoverCell, brushSize)
      const cs = cells.map(([c]) => c), rs = cells.map(([, r]) => r)
      const c0 = Math.min(...cs), r0 = Math.min(...rs)
      return <rect className="mm-hover-cell" x={c0 * CELL + 1} y={r0 * CELL + 1}
        width={(Math.max(...cs) - c0 + 1) * CELL - 2} height={(Math.max(...rs) - r0 + 1) * CELL - 2} stroke={col} />
    }
    if (mode === 'erase' && hoverCell) {
      return <rect className="mm-hover-cell" x={hoverCell[0] * CELL + 1} y={hoverCell[1] * CELL + 1} width={CELL - 2} height={CELL - 2} stroke={col} />
    }
    return null
  })()
  const dr = draft && draftRect(draft)

  return (
    <div className="screen screen-mapmaker is-dm">
      <header className="topbar mm-topbar">
        <div className="topbar-left">
          <Wordmark />
          <span className="dm-badge">MAP MAKER</span>
          <span className="mm-title">╡ {name || 'Untitled map'} ╞</span>
        </div>
        <div className="topbar-right">
          <span className={`mm-status ${dirty ? 'mm-unsaved' : 'mm-saved'}`} role="status">
            {saving ? 'saving…' : dirty || !savedAt ? 'unsaved changes' : `saved to assets · ${hhmm(savedAt)}`}
          </span>
          <button className="mm-back" onClick={back}>‹ back to board</button>
        </div>
      </header>
      {leaving && (
        <div className="mm-leave-bar" role="alertdialog" aria-label="Unsaved changes">
          <span>unsaved changes —</span>
          <button onClick={async () => { if (await save()) onClose() }}>SAVE</button>
          <button onClick={onClose}>DISCARD</button>
          <button onClick={() => setLeaving(false)}>keep editing</button>
        </div>
      )}

      <div className="mm-body">
        {/* ---- tools */}
        <aside className="mm-tools" aria-label="Map tools">
          <div className="mm-modes" role="tablist">
            {MODES.map(([m, glyph, label, title]) => (
              <button key={m} role="tab" aria-selected={mode === m} className={`mm-mode ${mode === m ? 'on' : ''}`} title={title}
                onClick={() => { finishEdit(); setMode(m); setDraft(null) }}>
                <span className="mm-mode-glyph">{glyph}</span><span className="mm-mode-label">{label}</span>
              </button>
            ))}
          </div>
          <div className="mm-palette">
            {mode === 'tile' && (
              <>
                <SectionRule title="TOOL" />
                <div className="mm-swatches mm-tile-tools" role="radiogroup" aria-label="Tile tool">
                  {([['paint', '▦', 'Paint', 'click or drag to paint cells'], ['fill', '◪', 'Fill', 'drag a rectangle to fill it']] as const).map(([t, glyph, label, title]) => (
                    <button key={t} role="radio" aria-checked={tileTool === t} className={`mm-pick ${tileTool === t ? 'on' : ''}`} title={title} onClick={() => setTileTool(t)}>
                      <span className="mm-prop-sw">{glyph}</span><span>{label}</span>
                    </button>
                  ))}
                </div>
                {tileTool === 'paint' && (
                  <>
                    <SectionRule title="BRUSH" />
                    <div className="mm-widths mm-brush-sizes" role="radiogroup" aria-label="Brush size">
                      {BRUSH_SIZES.map((n) => (
                        <button key={n} role="radio" aria-checked={brushSize === n} className={`mm-pick ${brushSize === n ? 'on' : ''}`}
                          title={`${n}×${n} cells`} onClick={() => setBrushSize(n)}>{n}×{n}</button>
                      ))}
                    </div>
                  </>
                )}
                <SectionRule title="FLOORS" />
                <div className="mm-swatches">
                  {(Object.keys(FLOORS) as FloorId[]).map((t) => (
                    <button key={t} className={`mm-pick ${brush === t ? 'on' : ''}`} aria-pressed={brush === t} onClick={() => setBrush(t)}>
                      <span className="mm-floor-sw" style={{ background: FLOORS[t].bg, color: FLOORS[t].fg, borderColor: FLOORS[t].fg }}>{FLOORS[t].glyph}</span>
                      <span>{FLOORS[t].label}</span>
                    </button>
                  ))}
                  {kindPalette('floor')}
                </div>
                {kindEditor('floor')}
                <SectionRule title="PROPS" />
                <div className="mm-swatches">
                  {(Object.keys(PROPS) as PropId[]).map((t) => (
                    <button key={t} className={`mm-pick ${brush === t ? 'on' : ''}`} aria-pressed={brush === t} onClick={() => setBrush(t)}
                      title={PROPS[t].solid ? 'solid: blocks movement, gives cover' : 'flat: walk over it'}>
                      <span className="mm-prop-sw" style={{ color: PROPS[t].fg }}>{PROPS[t].glyph}</span>
                      <span>{PROPS[t].label}</span>
                    </button>
                  ))}
                  {kindPalette('prop')}
                </div>
                {kindEditor('prop')}
                <p className="hint">{tileTool === 'paint'
                  ? 'Click or drag to paint cells. A prop replaces the cell\'s prop, not its floor.'
                  : 'Drag a rectangle to fill every cell in it; a click fills one cell. With a prop picked, every cell gets that prop.'}
                  {' '}＋ new makes a floor or prop type of your own; every map can use it. ✎ or double-click changes it everywhere.</p>
              </>
            )}

            {mode === 'image' && (
              <>
                <SectionRule title="ASSETS" right={
                  <label className="mm-upload">⇪ upload<input type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                    onChange={(e) => { upload(e.target.files); e.target.value = '' }} /></label>
                } />
                <div className="mm-swatches">
                  {assets.map((a) => (
                    <button key={a.id} className={`mm-pick ${asset === a.id ? 'on' : ''}`} aria-pressed={asset === a.id} title={a.name} onClick={() => setAsset(a.id)}>
                      <img className="mm-asset-thumb" src={a.url} alt="" draggable={false} />
                      <span className="mm-asset-name">{a.name}</span>
                    </button>
                  ))}
                  {!assets.length && <span className="hint">no images in the library yet — ⇪ upload one</span>}
                </div>
                <label className={`mm-check ${snapImages ? 'on' : ''}`}>
                  <input type="checkbox" checked={snapImages} onChange={(e) => setSnapImages(e.target.checked)} /> snap images to cells
                </label>
                {sel && (
                  <div className="mm-selected">
                    <div className="mm-selected-head">SELECTED · {sel.name} · {+(sel.w / CELL).toFixed(1)}×{+(sel.h / CELL).toFixed(1)} cells</div>
                    <div className="mm-opacity" role="group" aria-label="Opacity">
                      <span className="hint">opacity</span>
                      {OPACITIES.map((o) => (
                        <button key={o} className={sel.opacity === o ? 'on' : ''} aria-pressed={sel.opacity === o}
                          onClick={() => {
                            const m = mapRef.current
                            commit({ ...m, images: m.images.map((im) => (im.id === sel.id ? { ...im, opacity: o } : im)) })
                          }}>{Math.round(o * 100)}%</button>
                      ))}
                    </div>
                    <button className="btn-danger" onClick={() => removeImage(sel.id)}>⌫ remove image</button>
                  </div>
                )}
                <p className="hint">Pick an asset, then drag a box on the map to draw it there. Click an image to select it, drag it to move. Images sit above the floor and below edges and props.</p>
              </>
            )}

            {mode === 'edge' && (
              <>
                <SectionRule title="EDGES" />
                <div className="mm-edge-list">
                  {(Object.keys(EDGES) as EdgeId[]).map((t) => {
                    const d = EDGES[t]
                    return (
                      <button key={t} className={`mm-pick mm-edge-pick ${edgeType === t ? 'on' : ''}`} aria-pressed={edgeType === t} onClick={() => setEdgeType(t)}>
                        <svg className="mm-edge-preview" viewBox="0 0 44 16" aria-hidden="true">
                          <line x1={0} y1={8} x2={44} y2={8} stroke={d.color} strokeWidth={d.width} strokeOpacity={d.opacity} strokeDasharray={d.dashed ? '5 4' : undefined} />
                        </svg>
                        <span className="mm-edge-label">{d.label}</span>
                        <span className="hint">{d.note}</span>
                      </button>
                    )
                  })}
                </div>
                <p className="hint">Drag from one grid corner to another to draw a line of edges; a slanted line becomes steps. Click a line to place or remove one edge. A line that starts on an edge of the same type removes instead.</p>
              </>
            )}

            {mode === 'draw' && (
              <>
                <SectionRule title="INK" />
                <InkPicker value={ink} onChange={setInk} />
                <SectionRule title="WIDTH" />
                <div className="mm-widths">
                  {WIDTHS.map((w) => (
                    <button key={w} className={`mm-pick ${width === w ? 'on' : ''}`} aria-pressed={width === w} aria-label={`Width ${w}`} onClick={() => setWidth(w)}>
                      <span className="mm-width-bar" style={{ height: w, background: ink }} />
                    </button>
                  ))}
                </div>
                <p className="hint">Draws anywhere, ignoring the grid: arrows, notes, blood trails.</p>
              </>
            )}

            {mode === 'text' && (() => {
              const st: TextStyle = selText ?? textStyle
              return (
                <>
                  {selText && (
                    <div className="mm-selected mm-text-selected">
                      <div className="mm-selected-head">SELECTED · “{selText.text}”</div>
                      <div className="mm-text-actions">
                        <button onClick={() => editText(selText)}>✎ edit text</button>
                        <button className="btn-danger" onClick={() => removeText(selText.id)}>⌫ remove</button>
                      </div>
                    </div>
                  )}
                  <SectionRule title="SIZE" />
                  <div className="mm-widths mm-text-sizes" role="radiogroup" aria-label="Text size">
                    {TEXT_SIZES.map(([sz, label]) => (
                      <button key={sz} role="radio" aria-checked={st.size === sz} className={`mm-pick ${st.size === sz ? 'on' : ''}`}
                        title={`${sz}px · ${+(sz / CELL).toFixed(2)} cell`} onClick={() => styleText({ size: sz })}>{label}</button>
                    ))}
                  </div>
                  <SectionRule title="INK" />
                  <InkPicker value={st.color} onChange={(c) => styleText({ color: c })} />
                  <SectionRule title="DIRECTION" />
                  <div className="mm-widths mm-text-rotations" role="radiogroup" aria-label="Text direction">
                    {ROTATIONS.map((r, i) => (
                      <button key={r} role="radio" aria-checked={st.rotation === r} className={`mm-pick ${st.rotation === r ? 'on' : ''}`}
                        title={`${r}°`} onClick={() => styleText({ rotation: r })}>{ROTATION_LABELS[i]}</button>
                    ))}
                  </div>
                  <div className="mm-opacity" role="group" aria-label="Text opacity">
                    <span className="hint">opacity</span>
                    {OPACITIES.map((o) => (
                      <button key={o} className={st.opacity === o ? 'on' : ''} aria-pressed={st.opacity === o}
                        onClick={() => styleText({ opacity: o })}>{Math.round(o * 100)}%</button>
                    ))}
                  </div>
                  <p className="hint">Click the ground and type; Enter or a click elsewhere finishes, Esc cancels. Click a text to select it and drag to move it; double-click (or Enter) to change the words, Delete to remove it. With a text selected, the settings above change it.</p>
                </>
              )
            })()}

            {mode === 'erase' && (
              <>
                <SectionRule title="ERASE" />
                <div className="mm-erase-list">
                  {ERASE_KINDS.map(([k, label]) => (
                    <label key={k} className={`mm-check mm-check-erase ${erase[k] ? 'on' : ''}`}>
                      <input type="checkbox" checked={erase[k]} onChange={(e) => setErase((x) => ({ ...x, [k]: e.target.checked }))} /> {label}
                    </label>
                  ))}
                </div>
                <p className="hint">Drag over things to remove them. Untick a kind to leave it alone.</p>
              </>
            )}
          </div>
          <div className="mm-undo">
            <button onClick={undo} disabled={!past.length} title="undo (⌘Z)">⟲ undo</button>
            <button onClick={redo} disabled={!future.length} title="redo (⇧⌘Z)">⟳ redo</button>
          </div>
        </aside>

        {/* ---- the map */}
        <main className="mm-main">
          <div className="mm-stage" ref={stageRef}>
            <div
              ref={canvasRef}
              className={`mm-canvas mm-mode-${mode} ${movingImage ? 'mm-moving' : ''}`}
              style={{ width: W * scale, height: H * scale }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onPointerLeave={() => setHover(null)}
              onDoubleClick={(e) => {
                if (mode !== 'text') return
                const p = toMap(e)
                const hit = textAt(mapRef.current, p[0], p[1], 4 / scale)
                if (hit) editText(hit)
              }}
            >
              <GridMapView map={shown} layers={layers} hideText={editing?.id ?? undefined}>
                {mode === 'text' && selText && selText.id !== editing?.id && textBox(selText, 3, 'mm-sel-box')}
                {mode === 'text' && hoverText && hoverText.id !== selTextId && textBox(hoverText, 2, 'mm-hover-text')}
                {mode === 'image' && sel && (
                  <rect className="mm-sel-box" x={sel.x - 3} y={sel.y - 3} width={sel.w + 6} height={sel.h + 6} />
                )}
                {dr && <rect className="mm-draft" x={dr.x} y={dr.y} width={dr.w} height={dr.h} />}
                {highlight}
              </GridMapView>
              {editing && (() => {
                const st = editing.id ? texts.find((t) => t.id === editing.id) ?? textStyle : textStyle
                return (
                  <input
                    className="mm-text-edit"
                    autoFocus
                    value={editing.value}
                    maxLength={200}
                    aria-label="Text on the ground"
                    placeholder="type…"
                    spellCheck={false}
                    style={{
                      left: editing.x * scale,
                      top: editing.y * scale,
                      fontSize: st.size * scale,
                      color: st.color,
                      width: `${Math.max(6, editing.value.length + 2)}ch`,
                      transform: `translate(-50%, -50%) rotate(${st.rotation}deg)`,
                    }}
                    onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); finishEdit() }
                      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishEdit(false) }
                    }}
                    onFocus={(e) => e.target.select()}
                    onBlur={() => finishEdit()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                  />
                )
              })()}
              {loading && <div className="mm-loading">▒▒▒ loading map</div>}
            </div>
          </div>
          <div className="mm-statusbar">
            <span>MODE <span className="mm-mode-name">{mode.toUpperCase()}</span></span>
            <span>{hoverCell ? cellLabel(...hoverCell).replace(' ', ' · ') : '—'}</span>
            <span>{sizeLabel(map)}</span>
            <span className="mm-counts">{n.tiles} tiles · {n.images} images · {n.edges} edges · {n.props} props · {n.strokes} strokes · {n.text} texts</span>
            <span>zoom {Math.round(scale * 100)}%</span>
          </div>
        </main>

        {/* ---- map settings */}
        <aside className="mm-settings" aria-label="Map settings">
          <label className="mm-field mm-open">
            <span className="mm-label">═ OPEN <span className="hint">· edit a saved map</span></span>
            <select value={id ?? 'new'} aria-label="Open a saved map" onChange={(e) => open(e.target.value)}>
              {!id && <option value="new">— this new map —</option>}
              {savedMaps.map((r) => <option key={r.id} value={r.id}>{r.name}{r.grid ? ` · ${r.grid.cols}×${r.grid.rows}` : ''}</option>)}
              {id && <option value="new">+ new map</option>}
            </select>
          </label>
          <label className="mm-field">
            <span className="mm-label">═ MAP</span>
            <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-label="Map name" />
          </label>
          <div className="mm-size">
            <div className="mm-label">═ SIZE <span className="hint">· change any time</span></div>
            <div className="mm-size-row">
              <div className="mm-dims">
                {([['COLS', map.cols, (v: number) => resize(v, map.rows)], ['ROWS', map.rows, (v: number) => resize(map.cols, v)]] as const).map(([label, val, set]) => (
                  <div key={label} className="mm-dim">
                    <span className="hint">{label}</span>
                    <button aria-label={`Fewer ${label.toLowerCase()}`} disabled={val <= MIN_CELLS} onClick={() => set(val - 1)}>−</button>
                    <span className="mm-dim-val">{val}</span>
                    <button aria-label={`More ${label.toLowerCase()}`} disabled={val >= MAX_CELLS} onClick={() => set(val + 1)}>+</button>
                  </div>
                ))}
              </div>
              <div className="mm-anchor">
                <span className="hint">grow from</span>
                <div className="mm-anchor-grid" role="radiogroup" aria-label="Grow from">
                  {ANCHORS.map((label, i) => {
                    const a: [number, number] = [i % 3, Math.floor(i / 3)]
                    const on = anchor[0] === a[0] && anchor[1] === a[1]
                    return <button key={label} role="radio" aria-checked={on} aria-label={`Grow from ${label}`} title={label}
                      className={on ? 'on' : ''} onClick={() => setAnchor(a)} />
                  })}
                </div>
              </div>
            </div>
            <p className="hint">Grows or shrinks away from the highlighted square. Anything that ends up outside the map is cut; undo brings it back.</p>
          </div>
          <div className="mm-layers">
            <div className="mm-label">═ LAYERS <span className="hint">· top to bottom</span></div>
            {LAYERS.map(([l, label]) => {
              const count = l === 'draw' ? n.strokes : l === 'grid' ? '' : n[l]
              return (
                <button key={l} className={`mm-layer ${layers[l] ? 'on' : ''}`} aria-pressed={layers[l]} title={layers[l] ? `hide ${label.toLowerCase()} while editing` : `show ${label.toLowerCase()}`}
                  onClick={() => setLayers((x) => ({ ...x, [l]: !x[l] }))}>
                  <span>{layers[l] ? '◉' : '○'}</span><span className="mm-layer-name">{label}</span><span className="hint">{count}</span>
                </button>
              )
            })}
          </div>
          <div className="mm-actions">
            {error && <div className="alert alert-error" role="alert">✕ {error}</div>}
            <SlantButton className="mm-save" onClick={save} disabled={saving || loading}>SAVE TO ASSETS</SlantButton>
            <button className="mm-place" onClick={place} disabled={saving || loading}>PLACE ON BOARD ▸</button>
            <button className="mm-clear" disabled={loading} onClick={() => commit({ ...map, tiles: {}, props: {}, edges: {}, images: [], strokes: [], texts: [] })}
              title="clears everything on the map; its own floor and prop types stay">clear map</button>
          </div>
        </aside>
      </div>
    </div>
  )
}
