/**
 * Grid maps (map maker + board). A map is cols x rows square cells of CELL px (2 m in the game),
 * exactly one board grid cell. See backend/src/rpgpunk/api/maps.py for the stored format.
 *
 * Keys: cells are "c,r"; edges are "h:c:r" (the line along the top of cell c,r) and "v:c:r"
 * (the line along its left side); c == cols / r == rows are the outer right / bottom border.
 */

export const CELL = 32
export const METRES_PER_CELL = 2
export const MIN_CELLS = 4
export const MAX_CELLS = 80
export const NEW_MAP = { cols: 26, rows: 18 }

export type FloorId = 'street' | 'floor' | 'neon' | 'grate' | 'water' | 'rubble'
export type PropId =
  | 'crate' | 'car' | 'stall' | 'terminal' | 'barrel' | 'stairs' | 'table' | 'counter' | 'couch' | 'bed' | 'chair' | 'pillar'
  | 'dumpster' | 'vending' | 'server' | 'generator' | 'plant' | 'lamp' | 'turret' | 'bike' | 'ladder' | 'body' | 'trash' | 'hatch'
export type EdgeId = 'wall' | 'door' | 'window' | 'cover' | 'fence'

export interface MapImage {
  id: string
  /** a library image (served at /api/files/<id>) */
  resource_id: string
  name: string
  x: number
  y: number
  w: number
  h: number
  opacity: number
}

export interface MapStroke {
  color: string
  width: number
  points: [number, number][]
}

/** Words written on the ground: (x, y) is the middle of the text, in map px. */
export interface MapText {
  id: string
  text: string
  x: number
  y: number
  /** font size in map px (a cell is CELL) */
  size: number
  color: string
  /** quarter turns: 0, 90, 180 or 270 */
  rotation: number
  opacity: number
}

/**
 * A floor or prop type the DM made in the map maker, from the shared library (``/api/maps/kinds``,
 * ids "c-…"). ``image`` (a library image id) is drawn in the cell; a ``solid`` prop blocks like a crate.
 */
export interface MapKind {
  layer: 'floor' | 'prop'
  label: string
  glyph: string
  fg: string
  /** floors */
  bg?: string
  /** props: fills its cell (no walking through, cover for shots over it) */
  solid?: boolean
  image?: string
}

export interface GridMap {
  cols: number
  rows: number
  /** cell -> a FloorId or a library type id */
  tiles: Record<string, string>
  /** cell -> a PropId or a library type id */
  props: Record<string, string>
  /** filled in by the server when a map is sent: the library types it uses, as they are now (never saved) */
  kinds?: Record<string, MapKind>
  edges: Record<string, EdgeId>
  images: MapImage[]
  strokes: MapStroke[]
  /** missing on maps saved before text existed */
  texts?: MapText[]
}

export const FLOORS: Record<FloorId, { label: string; bg: string; fg: string; glyph: string }> = {
  street: { label: 'Street', bg: '#141a24', fg: '#2c3a4e', glyph: '' },
  floor: { label: 'Interior', bg: '#1d1830', fg: '#3a3058', glyph: '' },
  neon: { label: 'Neon floor', bg: '#2a0f22', fg: '#ff2a6d', glyph: '' },
  grate: { label: 'Grate', bg: '#16161c', fg: '#4a4a5c', glyph: '#' },
  water: { label: 'Water', bg: '#062634', fg: '#00f0ff', glyph: '≈' },
  rubble: { label: 'Rubble', bg: '#241d1a', fg: '#6b5a4a', glyph: '░' },
}

/** ``solid``: fills its cell, no walking through and cover for a shot over it (backend terrain.py PROPS). */
export const PROPS: Record<PropId, { label: string; glyph: string; fg: string; solid: boolean }> = {
  crate: { label: 'Crate', glyph: '▣', fg: '#ffd319', solid: true },
  car: { label: 'Car', glyph: '▤', fg: '#87d7ff', solid: true },
  stall: { label: 'Stall', glyph: '⌂', fg: '#ff87d7', solid: true },
  terminal: { label: 'Terminal', glyph: '⌬', fg: '#05ffa1', solid: true },
  barrel: { label: 'Barrel', glyph: '◍', fg: '#ff2a6d', solid: true },
  stairs: { label: 'Stairs', glyph: '≡', fg: '#e6e1f0', solid: false },
  table: { label: 'Table', glyph: '╤', fg: '#c8a2ff', solid: true },
  counter: { label: 'Counter', glyph: '▭', fg: '#ff87d7', solid: true },
  couch: { label: 'Couch', glyph: '⊔', fg: '#87d7ff', solid: true },
  bed: { label: 'Bed', glyph: '▯', fg: '#e6e1f0', solid: true },
  chair: { label: 'Chair', glyph: '╓', fg: '#a79fbf', solid: false },
  pillar: { label: 'Pillar', glyph: '●', fg: '#a79fbf', solid: true },
  dumpster: { label: 'Dumpster', glyph: '▥', fg: '#05ffa1', solid: true },
  vending: { label: 'Vending', glyph: '◫', fg: '#00f0ff', solid: true },
  server: { label: 'Server rack', glyph: '☷', fg: '#05ffa1', solid: true },
  generator: { label: 'Generator', glyph: 'ϟ', fg: '#ffd319', solid: true },
  plant: { label: 'Plant', glyph: '♣', fg: '#05ffa1', solid: true },
  lamp: { label: 'Street lamp', glyph: '✦', fg: '#ffd319', solid: true },
  turret: { label: 'Turret', glyph: '⊕', fg: '#ff2a6d', solid: true },
  bike: { label: 'Motorbike', glyph: '⊶', fg: '#87d7ff', solid: true },
  ladder: { label: 'Ladder', glyph: '╫', fg: '#e6e1f0', solid: false },
  body: { label: 'Body', glyph: '✕', fg: '#ff2a6d', solid: false },
  trash: { label: 'Trash', glyph: '∴', fg: '#6b5a4a', solid: false },
  hatch: { label: 'Hatch', glyph: '⊞', fg: '#a79fbf', solid: false },
}

/** Walls are solid light lines, doors thicker cyan, the rest dashed. */
export const EDGES: Record<EdgeId, { label: string; note: string; width: number; color: string; dashed: boolean; opacity?: number }> = {
  wall: { label: 'Wall', note: 'blocks', width: 4, color: '#e6e1f0', dashed: false },
  door: { label: 'Door', note: 'opens', width: 6, color: '#00f0ff', dashed: false, opacity: 0.85 },
  window: { label: 'Window', note: 'sight', width: 3, color: '#00f0ff', dashed: true },
  cover: { label: 'Low cover', note: 'half', width: 4, color: '#ffd319', dashed: true },
  fence: { label: 'Fence', note: 'see-thru', width: 2, color: '#a79fbf', dashed: true },
}

export const isProp = (id: string): id is PropId => id in PROPS
export const isFloor = (id: string): id is FloorId => id in FLOORS

export interface FloorLook { label: string; bg: string; fg: string; glyph: string; image?: string }
export interface PropLook { label: string; glyph: string; fg: string; solid: boolean; image?: string }

/** How a floor id looks: built in, or a library type from ``kinds``. */
export function floorLook(kinds: GridMap['kinds'], id: string): FloorLook | null {
  if (isFloor(id)) return FLOORS[id]
  const k = kinds?.[id]
  return k?.layer === 'floor' ? { label: k.label, bg: k.bg ?? '#1d1830', fg: k.fg, glyph: k.glyph, image: k.image } : null
}

export function propLook(kinds: GridMap['kinds'], id: string): PropLook | null {
  if (isProp(id)) return PROPS[id]
  const k = kinds?.[id]
  return k?.layer === 'prop' ? { label: k.label, glyph: k.glyph, fg: k.fg, solid: !!k.solid, image: k.image } : null
}

/** A type in the shared library, with how many saved maps use it. */
export type LibraryKind = MapKind & { id: string; maps: number }

/** Which layer a brush paints; null for a library type that isn't there (any more). */
export function brushLayer(kinds: GridMap['kinds'], id: string): 'tiles' | 'props' | null {
  if (isFloor(id)) return 'tiles'
  if (isProp(id)) return 'props'
  const k = kinds?.[id]
  return k ? (k.layer === 'floor' ? 'tiles' : 'props') : null
}

/** Cells painted with a type, on either layer. */
export function kindUses(m: GridMap, id: string): number {
  return Object.values(m.tiles).filter((v) => v === id).length + Object.values(m.props).filter((v) => v === id).length
}

/** The map without the cells painted with a type (it was deleted from the library). */
export function clearKind(m: GridMap, id: string): GridMap {
  if (!kindUses(m, id)) return m
  const drop = (src: Record<string, string>) => Object.fromEntries(Object.entries(src).filter(([, v]) => v !== id))
  return { ...m, tiles: drop(m.tiles), props: drop(m.props) }
}

export function emptyMap(cols = NEW_MAP.cols, rows = NEW_MAP.rows): GridMap {
  return { cols, rows, tiles: {}, props: {}, edges: {}, images: [], strokes: [], texts: [] }
}

/** the map maker's ink swatches */
export const INKS = ['#ff2a6d', '#00f0ff', '#05ffa1', '#ffd319', '#e6e1f0', '#ff87d7']

export const TEXT_SIZES: [number, string][] = [[12, 'S'], [20, 'M'], [32, 'L'], [56, 'XL']]
export const ROTATIONS = [0, 90, 180, 270]
/** Share Tech Mono: each character is about this many ems wide */
const CHAR_EM = 0.55

/** The box a text covers, before rotation: half width and half height in map px. */
export const textHalfSize = (t: MapText): [number, number] => [Math.max(t.size / 2, (t.text.length * t.size * CHAR_EM) / 2), t.size * 0.6]

/** Topmost text under a map point (``pad`` px of slack around it). */
export function textAt(m: GridMap, x: number, y: number, pad = 0): MapText | null {
  const ts = m.texts ?? []
  for (let i = ts.length - 1; i >= 0; i--) {
    const t = ts[i]
    // into the text's own frame: undo its rotation around its middle
    const a = (-t.rotation * Math.PI) / 180
    const dx = x - t.x, dy = y - t.y
    const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a)
    const [hw, hh] = textHalfSize(t)
    if (Math.abs(lx) <= hw + pad && Math.abs(ly) <= hh + pad) return t
  }
  return null
}

export const cellKey = (c: number, r: number) => `${c},${r}`
export const parseCell = (k: string) => k.split(',').map(Number) as [number, number]

/** Cell under a map point, or null outside the map. */
export function cellAt(m: GridMap, x: number, y: number): [number, number] | null {
  const c = Math.floor(x / CELL), r = Math.floor(y / CELL)
  return c >= 0 && c < m.cols && r >= 0 && r < m.rows ? [c, r] : null
}

/** The grid line nearest a map point, if it is within ``tol`` px. */
export function edgeAt(m: GridMap, x: number, y: number, tol = 9): string | null {
  const gx = Math.round(x / CELL), gy = Math.round(y / CELL)
  const dx = Math.abs(x - gx * CELL), dy = Math.abs(y - gy * CELL)
  if (Math.min(dx, dy) > tol) return null
  if (dx < dy) {
    const r = Math.floor(y / CELL)
    return gx >= 0 && gx <= m.cols && r >= 0 && r < m.rows ? `v:${gx}:${r}` : null
  }
  const c = Math.floor(x / CELL)
  return gy >= 0 && gy <= m.rows && c >= 0 && c < m.cols ? `h:${c}:${gy}` : null
}

/** The grid corner (line crossing) nearest a map point, as [column line, row line]. */
export function nearestCorner(m: GridMap, x: number, y: number): [number, number] {
  return [Math.max(0, Math.min(m.cols, Math.round(x / CELL))), Math.max(0, Math.min(m.rows, Math.round(y / CELL)))]
}

/**
 * The edges along a line from grid corner ``a`` to corner ``b``: straight along a grid line, or
 * for a slanted line the staircase of edges that stays closest to it.
 */
export function edgePath(a: [number, number], b: [number, number]): string[] {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const nx = Math.abs(dx), ny = Math.abs(dy), sx = Math.sign(dx), sy = Math.sign(dy)
  let [x, y] = a
  const out: string[] = []
  for (let ix = 0, iy = 0; ix < nx || iy < ny;) {
    // step along whichever axis the ideal line reaches first
    if (iy >= ny || (ix < nx && (ix + 0.5) / nx < (iy + 0.5) / ny)) {
      out.push(`h:${Math.min(x, x + sx)}:${y}`)
      x += sx
      ix++
    } else {
      out.push(`v:${x}:${Math.min(y, y + sy)}`)
      y += sy
      iy++
    }
  }
  return out
}

/** Endpoints of an edge in map px. */
export function edgeLine(key: string): [number, number, number, number] {
  const [o, a, b] = key.split(':')
  const c = Number(a), r = Number(b)
  return o === 'v' ? [c * CELL, r * CELL, c * CELL, (r + 1) * CELL] : [c * CELL, r * CELL, (c + 1) * CELL, r * CELL]
}

/** Topmost image under a map point. */
export function imageAt(m: GridMap, x: number, y: number): MapImage | null {
  for (let i = m.images.length - 1; i >= 0; i--) {
    const im = m.images[i]
    if (x >= im.x && x <= im.x + im.w && y >= im.y && y <= im.y + im.h) return im
  }
  return null
}

/**
 * Resize to cols x rows, growing or shrinking away from ``anchor`` ([0..2, 0..2]: 0 = left/top,
 * 1 = centre, 2 = right/bottom). Everything shifts together; whatever ends up outside is cut.
 */
export function resizeMap(m: GridMap, cols: number, rows: number, anchor: [number, number]): GridMap {
  cols = Math.max(MIN_CELLS, Math.min(MAX_CELLS, cols))
  rows = Math.max(MIN_CELLS, Math.min(MAX_CELLS, rows))
  if (cols === m.cols && rows === m.rows) return m
  const dc = Math.round(((cols - m.cols) * anchor[0]) / 2)
  const dr = Math.round(((rows - m.rows) * anchor[1]) / 2)
  const dx = dc * CELL, dy = dr * CELL
  const inside = (c: number, r: number) => c >= 0 && c < cols && r >= 0 && r < rows
  const shiftCells = <T,>(src: Record<string, T>) => {
    const out: Record<string, T> = {}
    for (const [k, v] of Object.entries(src)) {
      const [c, r] = parseCell(k)
      if (inside(c + dc, r + dr)) out[cellKey(c + dc, r + dr)] = v
    }
    return out
  }
  const edges: Record<string, EdgeId> = {}
  for (const [k, v] of Object.entries(m.edges)) {
    const [o, a, b] = k.split(':')
    const c = Number(a) + dc, r = Number(b) + dr
    const ok = o === 'v' ? c >= 0 && c <= cols && r >= 0 && r < rows : c >= 0 && c < cols && r >= 0 && r <= rows
    if (ok) edges[`${o}:${c}:${r}`] = v
  }
  const W = cols * CELL, H = rows * CELL
  const images = m.images
    .map((im) => ({ ...im, x: im.x + dx, y: im.y + dy }))
    .filter((im) => im.x + im.w > 0 && im.y + im.h > 0 && im.x < W && im.y < H)
  const strokes = m.strokes
    .map((s) => ({ ...s, points: s.points.map(([x, y]) => [x + dx, y + dy] as [number, number]) }))
    .filter((s) => s.points.some(([x, y]) => x >= 0 && y >= 0 && x <= W && y <= H))
  const texts = (m.texts ?? [])
    .map((t) => ({ ...t, x: t.x + dx, y: t.y + dy }))
    .filter((t) => t.x >= 0 && t.y >= 0 && t.x <= W && t.y <= H)
  return { cols, rows, tiles: shiftCells(m.tiles), props: shiftCells(m.props), edges, images, strokes, texts }
}

export function counts(m: GridMap) {
  return {
    tiles: Object.keys(m.tiles).length,
    props: Object.keys(m.props).length,
    edges: Object.keys(m.edges).length,
    images: m.images.length,
    strokes: m.strokes.length,
    text: (m.texts ?? []).length,
  }
}

export const sizeLabel = (m: { cols: number; rows: number }) =>
  `${m.cols} × ${m.rows} · ${m.cols * METRES_PER_CELL} × ${m.rows * METRES_PER_CELL} m`

/** "C4 R5" for a 0-based cell. */
export const cellLabel = (c: number, r: number) => `C${c + 1} R${r + 1}`

export type LayerId = 'draw' | 'props' | 'edges' | 'text' | 'grid' | 'images' | 'tiles'
/** Top to bottom, as drawn. */
export const LAYERS: [LayerId, string][] = [
  ['draw', 'Drawing'], ['props', 'Props'], ['edges', 'Edges'], ['text', 'Text'], ['grid', 'Grid'], ['images', 'Images'], ['tiles', 'Tiles'],
]
export const ALL_LAYERS: Record<LayerId, boolean> = { draw: true, props: true, edges: true, text: true, grid: true, images: true, tiles: true }

/** Brush sizes in cells (N x N). */
export const BRUSH_SIZES = [1, 2, 3, 5]

/** The cells an N x N brush covers around cell c,r (centred; even sizes reach right / down), inside the map. */
export function brushCells(m: GridMap, c: number, r: number, size: number): [number, number][] {
  const c0 = c - Math.floor((size - 1) / 2), r0 = r - Math.floor((size - 1) / 2)
  const out: [number, number][] = []
  for (let cc = Math.max(0, c0); cc < Math.min(m.cols, c0 + size); cc++)
    for (let rr = Math.max(0, r0); rr < Math.min(m.rows, r0 + size); rr++) out.push([cc, rr])
  return out
}

/** The cell under a map point, pulled inside the map if the point is outside it. */
export function clampCell(m: GridMap, x: number, y: number): [number, number] {
  return [Math.max(0, Math.min(m.cols - 1, Math.floor(x / CELL))), Math.max(0, Math.min(m.rows - 1, Math.floor(y / CELL)))]
}

/** Every cell of the rectangle with corner cells ``a`` and ``b`` (both included). */
export function rectCells(a: [number, number], b: [number, number]): [number, number][] {
  const out: [number, number][] = []
  for (let c = Math.min(a[0], b[0]); c <= Math.max(a[0], b[0]); c++)
    for (let r = Math.min(a[1], b[1]); r <= Math.max(a[1], b[1]); r++) out.push([c, r])
  return out
}

/** Set a floor or a prop on many cells; returns the same map if nothing changed (or there's no such type). */
export function paintCells(m: GridMap, cells: [number, number][], brush: string, kinds: GridMap['kinds']): GridMap {
  const layer = brushLayer(kinds, brush)
  if (!layer) return m
  const src: Record<string, string> = m[layer]
  const changed = cells.filter(([c, r]) => src[cellKey(c, r)] !== brush)
  if (!changed.length) return m
  const next = { ...src }
  for (const [c, r] of changed) next[cellKey(c, r)] = brush
  return { ...m, [layer]: next }
}
