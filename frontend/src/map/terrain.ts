import type { BoardElement } from '../types'
import { CELL, PROPS } from './grid'

/**
 * What the grid maps on the board do to movement and lines of fire: a copy of
 * backend/src/rpgpunk/terrain.py (which says what each edge and prop does). The server's is the
 * one that counts for attacks; this one draws the movement range and labels the aiming ruler.
 */

export const CLEAR = 0, COVER = 1, BLOCKED = 2
const SIGHT: Record<string, number> = { wall: BLOCKED, door: BLOCKED, cover: COVER, window: CLEAR, fence: CLEAR, open_door: CLEAR }
// the DM's own prop types (grid.kinds, filled in by the server) count as "solid" / "flat"
const SOLID_PROPS = new Set([...Object.entries(PROPS).filter(([, p]) => p.solid).map(([k]) => k), 'solid'])

type Cell = [number, number]

export function distance(a: Cell, b: Cell, sqrt2: boolean): number {
  const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1])
  if (!sqrt2) return Math.max(dx, dy)
  return Math.round((Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)) * 100) / 100
}

/** "4", or "4.8" for a √2 distance */
export const fmtSquares = (n: number) => (Number.isInteger(n) ? `${n}` : n.toFixed(1))

const edgeBetween = ([c, r]: Cell, [c2, r2]: Cell) => (r2 === r ? `v:${Math.max(c, c2)}:${r}` : `h:${c}:${Math.max(r, r2)}`)

export class Terrain {
  readonly edges: Map<string, string>
  readonly props: Map<string, string>

  constructor(edges: Map<string, string> = new Map(), props: Map<string, string> = new Map()) {
    this.edges = edges
    this.props = props
  }

  /** every grid map the viewer can see, lowest first so a map on top wins where they overlap */
  static fromBoard(elements: BoardElement[], includeHidden = false): Terrain {
    const edges = new Map<string, string>(), props = new Map<string, string>()
    for (const el of [...elements].sort((a, b) => a.z - b.z)) {
      const grid = el.resource?.type === 'gridmap' ? el.resource.grid : undefined
      if (!grid || (el.hidden && !includeHidden)) continue
      const ox = Math.round(el.x / CELL), oy = Math.round(el.y / CELL)
      for (const k of [...edges.keys()]) {
        const [, c, r] = k.split(':').map(Number)
        if (c >= ox && c <= ox + grid.cols && r >= oy && r <= oy + grid.rows) edges.delete(k)
      }
      for (const k of [...props.keys()]) {
        const [c, r] = k.split(',').map(Number)
        if (c >= ox && c < ox + grid.cols && r >= oy && r < oy + grid.rows) props.delete(k)
      }
      const opened = new Set(el.open_doors ?? [])
      for (const [k, kind] of Object.entries(grid.edges)) {
        const [o, c, r] = k.split(':')
        edges.set(`${o}:${+c + ox}:${+r + oy}`, kind === 'door' && opened.has(k) ? 'open_door' : kind)
      }
      for (const [k, kind] of Object.entries(grid.props)) {
        const [c, r] = k.split(',').map(Number)
        const own = grid.kinds?.[kind]
        props.set(`${c + ox},${r + oy}`, own ? (own.solid ? 'solid' : 'flat') : kind)
      }
    }
    return new Terrain(edges, props)
  }

  get empty() {
    return !this.edges.size && !this.props.size
  }

  private sight(a: Cell, b: Cell) {
    return SIGHT[this.edges.get(edgeBetween(a, b)) ?? ''] ?? CLEAR
  }

  private passable(a: Cell, b: Cell) {
    const e = this.edges.get(edgeBetween(a, b))
    return !e || e === 'open_door'
  }

  canStep(a: Cell, b: Cell): boolean {
    if (SOLID_PROPS.has(this.props.get(`${b[0]},${b[1]}`) ?? '')) return false
    if (a[0] === b[0] || a[1] === b[1]) return this.passable(a, b)
    const m1: Cell = [b[0], a[1]], m2: Cell = [a[0], b[1]]
    return (this.passable(a, m1) && this.passable(m1, b)) || (this.passable(a, m2) && this.passable(m2, b))
  }

  /** CLEAR, COVER or BLOCKED between the cells' centres (see terrain.py) */
  lineOfFire(a: Cell, b: Cell): number {
    let [c, r] = a
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const nx = Math.abs(dx), ny = Math.abs(dy), sx = Math.sign(dx), sy = Math.sign(dy)
    let ix = 0, iy = 0, worst = CLEAR, first = true
    while (ix < nx || iy < ny) {
      const d = (1 + 2 * ix) * ny - (1 + 2 * iy) * nx
      let step: number
      if (d === 0) {
        const h: Cell = [c + sx, r], v: Cell = [c, r + sy], next: Cell = [c + sx, r + sy]
        step = Math.min(Math.max(this.sight([c, r], h), this.sight(h, next)), Math.max(this.sight([c, r], v), this.sight(v, next)))
        c += sx; r += sy; ix++; iy++
      } else if (d < 0) {
        step = this.sight([c, r], [c + sx, r])
        c += sx; ix++
      } else {
        step = this.sight([c, r], [c, r + sy])
        r += sy; iy++
      }
      if (step === BLOCKED) return BLOCKED
      if (!(first && step === COVER)) worst = Math.max(worst, step)
      first = false
      if ((c !== b[0] || r !== b[1]) && SOLID_PROPS.has(this.props.get(`${c},${r}`) ?? '')) worst = Math.max(worst, COVER)
    }
    return worst
  }

  /** The cells reachable from ``start`` within ``budget`` squares of movement, going round what blocks it. */
  reach(start: Cell, budget: number, sqrt2: boolean): Set<string> {
    const cost = new Map<string, number>([[`${start[0]},${start[1]}`, 0]])
    const queue: [number, Cell][] = [[0, start]]
    while (queue.length) {
      // budgets are small (MOVE squares): a sorted array is plenty
      queue.sort((x, y) => x[0] - y[0])
      const [d, cell] = queue.shift()!
      if (d > (cost.get(`${cell[0]},${cell[1]}`) ?? Infinity)) continue
      for (let ddx = -1; ddx <= 1; ddx++) {
        for (let ddy = -1; ddy <= 1; ddy++) {
          if (!ddx && !ddy) continue
          const next: Cell = [cell[0] + ddx, cell[1] + ddy]
          const nd = d + (ddx && ddy && sqrt2 ? Math.SQRT2 : 1)
          const k = `${next[0]},${next[1]}`
          if (nd > budget + 1e-9 || nd >= (cost.get(k) ?? Infinity) || !this.canStep(cell, next)) continue
          cost.set(k, nd)
          queue.push([nd, next])
        }
      }
    }
    return new Set(cost.keys())
  }
}

/** The outline of a set of cells ("c,r" keys) as an SVG path in board px. */
export function cellsOutline(cells: Set<string>): string {
  const parts: string[] = []
  for (const k of cells) {
    const [c, r] = k.split(',').map(Number)
    const x = c * CELL, y = r * CELL
    if (!cells.has(`${c},${r - 1}`)) parts.push(`M${x} ${y}h${CELL}`)
    if (!cells.has(`${c},${r + 1}`)) parts.push(`M${x} ${y + CELL}h${CELL}`)
    if (!cells.has(`${c - 1},${r}`)) parts.push(`M${x} ${y}v${CELL}`)
    if (!cells.has(`${c + 1},${r}`)) parts.push(`M${x + CELL} ${y}v${CELL}`)
  }
  return parts.join('')
}

/** The six board cells beside a map's door edge (three each side, diagonals included), the map's top-left cell at (ox, oy). */
export function doorCells(key: string, ox = 0, oy = 0): Set<string> {
  const [o, cs, rs] = key.split(':')
  const c = +cs + ox, r = +rs + oy
  const out = new Set<string>()
  for (const d of [-1, 0, 1]) {
    if (o === 'v') { out.add(`${c - 1},${r + d}`); out.add(`${c},${r + d}`) }
    else { out.add(`${c + d},${r - 1}`); out.add(`${c + d},${r}`) }
  }
  return out
}
