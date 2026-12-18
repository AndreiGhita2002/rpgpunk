import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CELL } from '../map/grid'
import { BLAST_MS, FLASH_MS, POPUP_MS, planShot, playSounds, type Projectile, type Pt, type ShotPlan } from '../shots'
import type { AttackResult, BoardElement, User } from '../types'

/** A confirmed attack to play on the board (from a ``log:new`` attack entry). */
export interface Shot {
  id: string
  result: AttackResult
}

const centre = (el: BoardElement): Pt => [el.x + el.w / 2, el.y + el.h / 2]
const cellCentre = ([c, r]: [number, number]): Pt => [c * CELL + CELL / 2, r * CELL + CELL / 2]
const ease = (u: number) => 1 - (1 - u) * (1 - u)
const clamp01 = (u: number) => Math.max(0, Math.min(1, u))

/**
 * Projectiles with trails, muzzle flashes, blasts and floating damage numbers, over the whole board.
 * Never catches the pointer. Each shot is planned once (positions as they were when it was fired),
 * plays its sounds, animates, then calls ``onDone``.
 */
function ShotLayer({ shots, elements, users, zoom, world, sound, onDone }: {
  shots: Shot[]
  elements: BoardElement[]
  users: User[]
  zoom: number
  world: number
  /** the DM's weapon_sounds rule: off draws the shots silently */
  sound: boolean
  onDone: (id: string) => void
}) {
  const plans = useRef(new Map<string, { plan: ShotPlan; start: number }>())
  const [now, setNow] = useState(() => performance.now())
  const latest = useRef({ elements, users, sound, onDone })
  latest.current = { elements, users, sound, onDone }

  // plan new shots (once each: planning plays the sounds)
  useLayoutEffect(() => {
    for (const s of shots) {
      if (plans.current.has(s.id)) continue
      const { elements: els, users: us } = latest.current
      const p = s.result.preview
      const byId = (id: string | null) => (id ? els.find((e) => e.id === id) : undefined)
      const sheetOf = (el: BoardElement) => el.token?.kind === 'sheet' ? el.token.character_id
        : el.token?.kind === 'pc' ? us.find((u) => u.id === el.token!.user_id)?.character_id : undefined
      const shooter = byId(p.from_element), target = byId(p.target.element_id)
      const from = shooter ? centre(shooter) : cellCentre(p.from_cell)
      const to = target ? centre(target) : cellCentre(p.target.cell)
      const plan = planShot(s.result, {
        from, to,
        tokenOf: (cid) => {
          if (!cid) return null
          // a sheet can have several tokens: the one nearest the blast
          let best: Pt | null = null, bestD = Infinity
          for (const el of els) {
            if (!el.token || el.hidden || sheetOf(el) !== cid) continue
            const c = centre(el), d = Math.hypot(c[0] - to[0], c[1] - to[1])
            if (d < bestD) { best = c; bestD = d }
          }
          return best
        },
      })
      plans.current.set(s.id, { plan, start: performance.now() })
      if (latest.current.sound) playSounds(plan.sounds)
    }
    setNow(performance.now())
  }, [shots])

  // one animation loop while anything is in the air
  const active = shots.length > 0
  useEffect(() => {
    if (!active) return
    let raf = 0
    const tick = () => {
      const t = performance.now()
      setNow(t)
      for (const [id, { plan, start }] of plans.current) {
        if (t - start > plan.duration) {
          plans.current.delete(id)
          latest.current.onDone(id)
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [active])

  if (!active) return null
  // sizes: board px, but never thinner than about a screen pixel or two when zoomed out
  const px = (world: number, screen: number) => Math.max(world, screen / zoom)

  return (
    <svg className="board-shots" width={world} height={world} aria-hidden="true">
      {shots.map((s) => {
        const held = plans.current.get(s.id)
        if (!held) return null
        const t = now - held.start
        const { plan } = held
        return (
          <g key={s.id} className={`shot shot-${s.result.preview.kind} ${s.result.hit ? 'is-hit' : 'is-miss'}`}>
            {plan.blasts.map((b, i) => {
              const u = (t - b.t0) / (BLAST_MS * (b.kind === 'fire' ? 1 : 2.5))
              if (u < 0 || u > 1) return null
              const grow = ease(clamp01(u * (b.kind === 'fire' ? 3 : 2)))
              return (
                <g key={`b${i}`} className={`shot-blast blast-${b.kind}`} style={{ opacity: 1 - u * u }}>
                  <circle className="shot-blast-cloud" cx={b.at[0]} cy={b.at[1]} r={b.r * (0.35 + 0.75 * grow)} />
                  {b.kind === 'fire' && <circle className="shot-blast-core" cx={b.at[0]} cy={b.at[1]} r={b.r * 0.55 * grow * (1 - u)} />}
                  <circle className="shot-blast-ring" cx={b.at[0]} cy={b.at[1]} r={b.r * (0.2 + 1.1 * ease(clamp01(u * 1.6)))}
                    strokeWidth={px(3, 2)} style={{ opacity: 1 - clamp01(u * 1.6) }} />
                </g>
              )
            })}
            {plan.projectiles.map((p, i) => <ProjectileMark key={`p${i}`} p={p} t={t} px={px} />)}
            {plan.flashes.map((f, i) => {
              const u = (t - f.t0) / FLASH_MS[f.kind]
              if (u < 0 || u > 1) return null
              const r = f.kind === 'muzzle' ? px(CELL * 0.28, 9) * (0.6 + 0.6 * u) : px(CELL * 0.35, 10) * ease(u)
              return <circle key={`f${i}`} className={`shot-flash flash-${f.kind}`} cx={f.at[0]} cy={f.at[1]} r={r}
                strokeWidth={px(2, 1.5)} style={{ opacity: 1 - u }} />
            })}
            {plan.popups.map((p, i) => {
              const u = (t - p.t0) / POPUP_MS
              if (u < 0 || u > 1) return null
              const rise = px(CELL * 0.9, 28) * ease(u)
              const pop = u < 0.12 ? 0.6 + 0.4 * (u / 0.12) * 1.25 : 1 + 0.25 * Math.max(0, 1 - (u - 0.12) / 0.15)
              return (
                <text key={`t${i}`} className={`shot-pop pop-${p.cls}`} x={p.at[0]} y={p.at[1] - rise} textAnchor="middle"
                  fontSize={px(15, 17) * pop} strokeWidth={px(3, 3)} style={{ opacity: u > 0.7 ? 1 - (u - 0.7) / 0.3 : 1 }}>
                  {p.text}
                </text>
              )
            })}
          </g>
        )
      })}
    </svg>
  )
}

export default memo(ShotLayer)

const TRAIL_SEGMENTS = 10

/** Where a projectile is a share ``u`` of the way along (lobs arc up and come down). */
function at(p: Projectile, u: number): Pt {
  const x = p.a[0] + (p.b[0] - p.a[0]) * u
  const y = p.a[1] + (p.b[1] - p.a[1]) * u - Math.sin(Math.PI * u) * p.arc
  return [x, y]
}

function ProjectileMark({ p, t, px }: { p: Projectile; t: number; px: (world: number, screen: number) => number }) {
  const u = (t - p.t0) / p.dur
  const tail = Math.min(p.trail, 1)
  if (u < 0 || u > 1 + tail) return null
  const head = Math.min(u, 1)
  // a miss fades out over the last third of its flight
  const fade = p.miss ? 1 - clamp01((u - 0.67) / 0.33) : 1
  if (fade <= 0) return null

  if (p.look === 'flame') {
    const r = px(CELL * (0.15 + 0.45 * head), 4)
    const [x, y] = at(p, ease(head))
    return <circle className="shot-flame" cx={x} cy={y} r={r} style={{ opacity: fade * (1 - 0.8 * head) }} />
  }

  // the trail: segments from the head back along the path, thinner and fainter towards the tail
  const from = Math.max(0, u - tail)
  const width = { bullet: px(2.2, 1.6), pellets: px(1.6, 1.2), arrow: px(2, 1.5), rocket: px(5, 3), lob: px(3, 2) }[p.look]
  const segs = []
  for (let i = 0; i < TRAIL_SEGMENTS; i++) {
    const u0 = from + ((head - from) * i) / TRAIL_SEGMENTS, u1 = from + ((head - from) * (i + 1)) / TRAIL_SEGMENTS
    if (u1 <= u0) continue
    const [x0, y0] = at(p, u0), [x1, y1] = at(p, u1)
    const k = (i + 1) / TRAIL_SEGMENTS
    segs.push(<line key={i} className="shot-trail" x1={x0} y1={y0} x2={x1} y2={y1} strokeWidth={width * (0.35 + 0.65 * k)}
      strokeLinecap="round" style={{ opacity: fade * k * k }} />)
  }
  const [hx, hy] = at(p, head)
  return (
    <g className={`shot-projectile look-${p.look}`}>
      {segs}
      {u <= 1 && <circle className="shot-head" cx={hx} cy={hy} r={width * (p.look === 'lob' ? 1.4 : p.look === 'rocket' ? 0.9 : 0.8)}
        style={{ opacity: fade }} />}
    </g>
  )
}
