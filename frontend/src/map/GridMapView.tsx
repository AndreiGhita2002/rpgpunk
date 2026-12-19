import { memo, useState, type ReactNode } from 'react'
import { ALL_LAYERS, CELL, EDGES, edgeLine, floorLook, type GridMap, type LayerId, type MapImage, type MapText, parseCell, propLook } from './grid'

/**
 * Draws a grid map as one SVG, layers bottom to top: tiles, images, grid lines, text on the ground,
 * edges, props, drawing. The SVG scales to whatever box it's given (viewBox = the map in px); ``children``
 * are drawn on top in map px (the map maker's cursor highlights).
 */
export default function GridMapView({ map, layers = ALL_LAYERS, className = '', hideText, openDoors, children }: {
  map: GridMap
  /** on the board: doors the DM has opened (drawn as a gap in their frame) */
  openDoors?: string[]
  layers?: Record<LayerId, boolean>
  className?: string
  /** a text not to draw (the map maker is editing it in place) */
  hideText?: string
  children?: ReactNode
}) {
  const W = map.cols * CELL, H = map.rows * CELL
  return (
    <svg className={`gridmap ${className}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <rect className="gridmap-ground" width={W} height={H} />
      {layers.tiles && <Tiles tiles={map.tiles} kinds={map.kinds} />}
      {layers.images && map.images.map((im) => <Picture key={im.id} im={im} />)}
      {layers.grid && <GridLines W={W} H={H} />}
      {layers.text && map.texts?.map((t) => t.id !== hideText && <GroundText key={t.id} t={t} />)}
      {layers.edges && <Edges edges={map.edges} openDoors={openDoors?.join('|') ?? ''} />}
      {layers.props && <Props props={map.props} kinds={map.kinds} />}
      {layers.draw && map.strokes.map((s, i) => (
        <path key={i} d={strokePath(s.points)} stroke={s.color} strokeWidth={s.width} fill="none" strokeLinecap="round" strokeLinejoin="round" />
      ))}
      {children}
    </svg>
  )
}

export const strokePath = (pts: [number, number][]) =>
  pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ') + (pts.length === 1 ? ' l0.1 0' : '')

// Tiles, edges and props are memoised on their own objects: painting one layer doesn't redraw the rest.
// A floor or prop type with a picture (the map's own types) draws it over the cell, below its glyph.
const Tiles = memo(function Tiles({ tiles, kinds }: { tiles: GridMap['tiles']; kinds: GridMap['kinds'] }) {
  return (
    <g className="gridmap-tiles">
      {Object.entries(tiles).map(([k, t]) => {
        const [c, r] = parseCell(k)
        const f = floorLook(kinds, t)
        if (!f) return null
        return (
          <g key={k}>
            <rect x={c * CELL} y={r * CELL} width={CELL} height={CELL} fill={f.bg} />
            {f.image && <image href={`/api/files/${f.image}`} x={c * CELL} y={r * CELL} width={CELL} height={CELL} preserveAspectRatio="xMidYMid slice" />}
            {f.glyph && <text x={c * CELL + CELL / 2} y={r * CELL + CELL / 2} fill={f.fg} fontSize={14}>{f.glyph}</text>}
          </g>
        )
      })}
    </g>
  )
})

const Props = memo(function Props({ props, kinds }: { props: GridMap['props']; kinds: GridMap['kinds'] }) {
  return (
    <g className="gridmap-props">
      {Object.entries(props).map(([k, t]) => {
        const [c, r] = parseCell(k)
        const p = propLook(kinds, t)
        if (!p) return null
        return (
          <g key={k}>
            {p.image && <image href={`/api/files/${p.image}`} x={c * CELL + 2} y={r * CELL + 2} width={CELL - 4} height={CELL - 4} preserveAspectRatio="xMidYMid meet" />}
            {p.glyph && <text x={c * CELL + CELL / 2} y={r * CELL + CELL / 2} fill={p.fg} fontSize={20}>{p.glyph}</text>}
          </g>
        )
      })}
    </g>
  )
})

const Edges = memo(function Edges({ edges, openDoors }: { edges: GridMap['edges']; openDoors: string }) {
  const open = new Set(openDoors.split('|'))
  return (
    <g className="gridmap-edges">
      {Object.entries(edges).map(([k, t]) => {
        const d = EDGES[t]
        if (!d) return null
        const [x1, y1, x2, y2] = edgeLine(k)
        if (t === 'door' && open.has(k)) {
          // an open door: just the frame at each end
          const fx = (x2 - x1) * 0.2, fy = (y2 - y1) * 0.2
          return (
            <g key={k} className="gridmap-door-open" stroke={d.color} strokeWidth={d.width} strokeOpacity={d.opacity}>
              <line x1={x1} y1={y1} x2={x1 + fx} y2={y1 + fy} />
              <line x1={x2 - fx} y1={y2 - fy} x2={x2} y2={y2} />
            </g>
          )
        }
        return <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} stroke={d.color} strokeWidth={d.width} strokeOpacity={d.opacity}
          strokeDasharray={d.dashed ? '5 4' : undefined} />
      })}
    </g>
  )
})

export function GroundText({ t }: { t: MapText }) {
  return (
    <text className="gridmap-text" x={t.x} y={t.y} fill={t.color} fontSize={t.size} opacity={t.opacity}
      transform={t.rotation ? `rotate(${t.rotation} ${t.x} ${t.y})` : undefined}>{t.text}</text>
  )
}

function GridLines({ W, H }: { W: number; H: number }) {
  const lines = []
  for (let x = CELL; x < W; x += CELL) lines.push(`M${x} 0V${H}`)
  for (let y = CELL; y < H; y += CELL) lines.push(`M0 ${y}H${W}`)
  return <path className="gridmap-grid" d={lines.join('')} fill="none" />
}

/** A library image; shows its name in a corner until the picture has loaded. */
function Picture({ im }: { im: MapImage }) {
  const [loaded, setLoaded] = useState(false)
  return (
    <g className="gridmap-image" opacity={im.opacity}>
      {!loaded && (
        <>
          <rect className="gridmap-image-placeholder" x={im.x} y={im.y} width={im.w} height={im.h} />
          <text className="gridmap-image-name" x={im.x + 3} y={im.y + 3}>IMG · {im.name}</text>
        </>
      )}
      <image href={`/api/files/${im.resource_id}`} x={im.x} y={im.y} width={im.w} height={im.h} preserveAspectRatio="none"
        onLoad={() => setLoaded(true)} />
    </g>
  )
}
