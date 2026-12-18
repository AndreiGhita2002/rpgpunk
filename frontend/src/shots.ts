/**
 * What a confirmed attack looks and sounds like on the board: projectiles with trails (a miss flies
 * past the target), muzzle flashes, blasts, and floating damage numbers / MISS. Purely cosmetic: it is
 * played from the ``log:new`` attack entry everyone gets, so it never changes what the dice said.
 *
 * Sounds are trimmed CC0 recordings in ``public/sounds`` (see CREDITS.md), pitched per weapon type;
 * bows, flamethrowers, rockets and swings are synthesised noise.
 */
import { CELL } from './map/grid'
import type { AttackResult } from './types'

// ------------------------------------------------------------------------------------------ audio

const VOLUME_KEY = 'rpgpunk.sfxVolume'
const DEFAULT_VOLUME = 0.6
const SAMPLES = ['pistol-1', 'pistol-2', 'pistol-3', 'rifle-1', 'rifle-2', 'sniper-1', 'sniper-2', 'shotgun-1', 'explosion-1']

/** This browser's sound-effects volume, 0 (off) to 1. */
export function getSfxVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_KEY)
    const v = raw == null ? DEFAULT_VOLUME : Number(raw)
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_VOLUME
  } catch {
    return DEFAULT_VOLUME
  }
}

export function setSfxVolume(v: number) {
  try { localStorage.setItem(VOLUME_KEY, String(v)) } catch { /* ignore */ }
}

let ctx: AudioContext | null = null
let noise: AudioBuffer | null = null
const buffers = new Map<string, Promise<AudioBuffer | null>>()

function audio(): AudioContext | null {
  if (!ctx) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return null
    ctx = new AC()
  }
  return ctx
}

/** Browsers keep audio suspended until the page gets a click or key: call from a gesture. */
export function unlockAudio() {
  const c = audio()
  if (c && c.state === 'suspended') c.resume().catch(() => {})
  if (c) for (const name of SAMPLES) sample(name)
}

function sample(name: string): Promise<AudioBuffer | null> {
  let p = buffers.get(name)
  if (!p) {
    const c = audio()
    p = !c ? Promise.resolve(null) : fetch(`${import.meta.env.BASE_URL}sounds/${name}.mp3`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.statusText))))
      .then((b) => c.decodeAudioData(b))
      .catch(() => null)
    buffers.set(name, p)
  }
  return p
}

function noiseBuffer(c: AudioContext) {
  if (!noise) {
    noise = c.createBuffer(1, c.sampleRate, c.sampleRate)
    const d = noise.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  }
  return noise
}

/** One sound of a shot: a recording (pitched by ``rate``) or filtered noise. ``at`` in seconds from now. */
export type Sound =
  | { at: number; sample: string; rate?: number; gain?: number }
  | { at: number; noise: { dur: number; freq: number; to?: number; q?: number; attack?: number }; gain?: number }

export function playSounds(sounds: Sound[]) {
  const vol = getSfxVolume()
  const c = audio()
  if (!c || vol <= 0 || c.state !== 'running') return
  const t0 = c.currentTime + 0.01
  for (const s of sounds) {
    const out = c.createGain()
    out.gain.value = vol * (s.gain ?? 1)
    out.connect(c.destination)
    if ('sample' in s) {
      sample(s.sample).then((buf) => {
        if (!buf) return
        const src = c.createBufferSource()
        src.buffer = buf
        src.playbackRate.value = s.rate ?? 1
        src.connect(out)
        src.start(Math.max(c.currentTime, t0 + s.at))
      })
    } else {
      const { dur, freq, to, q = 1, attack = 0.01 } = s.noise
      const start = t0 + s.at
      const src = c.createBufferSource()
      src.buffer = noiseBuffer(c)
      src.loop = true
      const f = c.createBiquadFilter()
      f.type = 'bandpass'
      f.Q.value = q
      f.frequency.setValueAtTime(freq, start)
      if (to) f.frequency.exponentialRampToValueAtTime(to, start + dur)
      const env = c.createGain()
      env.gain.setValueAtTime(0.0001, start)
      env.gain.exponentialRampToValueAtTime(1, start + attack)
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur)
      src.connect(f).connect(env).connect(out)
      src.start(start)
      src.stop(start + dur + 0.05)
    }
  }
}

// ---------------------------------------------------------------------------------------- weapons

type Look = 'bullet' | 'pellets' | 'arrow' | 'rocket' | 'lob' | 'flame' | 'none'

interface Profile {
  look: Look
  /** board px per second */
  speed: number
  /** trail length, board px */
  trail: number
  /** the sound of one round */
  fire: (i: number) => Sound[]
  /** seconds between autofire rounds */
  gap?: number
}

const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]
const jitter = (n: number) => 1 + (Math.random() * 2 - 1) * n
const PISTOLS = ['pistol-1', 'pistol-2', 'pistol-3']

const gun = (samples: string[], rate: number, gain = 1) => (): Sound[] =>
  [{ at: 0, sample: pick(samples), rate: rate * jitter(0.04), gain }]

const PROFILES: Record<string, Profile> = {
  medium_pistol: { look: 'bullet', speed: 1400, trail: 3 * CELL, fire: gun(PISTOLS, 1.05, 0.8) },
  heavy_pistol: { look: 'bullet', speed: 1400, trail: 3 * CELL, fire: gun(PISTOLS, 0.9, 0.9) },
  very_heavy_pistol: { look: 'bullet', speed: 1500, trail: 3.5 * CELL, fire: gun(PISTOLS, 0.78) },
  shrieker: { look: 'bullet', speed: 1100, trail: 4 * CELL, fire: () => [
    { at: 0, sample: pick(PISTOLS), rate: 1.6, gain: 0.6 },
    { at: 0, noise: { dur: 0.5, freq: 3200, to: 5200, q: 8 }, gain: 0.5 },
  ] },
  smg: { look: 'bullet', speed: 1400, trail: 2.5 * CELL, fire: gun(PISTOLS, 1.25, 0.7), gap: 0.07 },
  heavy_smg: { look: 'bullet', speed: 1400, trail: 3 * CELL, fire: gun(PISTOLS, 1.05, 0.8), gap: 0.08 },
  assault_rifle: { look: 'bullet', speed: 1800, trail: 4 * CELL, fire: gun(['rifle-1', 'rifle-2'], 1, 0.9), gap: 0.1 },
  sniper_rifle: { look: 'bullet', speed: 2600, trail: 7 * CELL, fire: gun(['sniper-1', 'sniper-2'], 1) },
  shotgun: { look: 'pellets', speed: 1200, trail: 1.5 * CELL, fire: gun(['shotgun-1'], 1) },
  bow: { look: 'arrow', speed: 750, trail: 1.2 * CELL, fire: () => [
    { at: 0, noise: { dur: 0.12, freq: 900, to: 300, q: 3, attack: 0.003 }, gain: 0.7 },
    { at: 0.02, noise: { dur: 0.35, freq: 2500, to: 1200, q: 2 }, gain: 0.25 },
  ] },
  flamethrower: { look: 'flame', speed: 380, trail: 0, fire: () => [
    { at: 0, noise: { dur: 0.9, freq: 400, to: 160, q: 0.7, attack: 0.06 }, gain: 1.2 },
    { at: 0, noise: { dur: 0.7, freq: 2000, to: 900, q: 0.8, attack: 0.04 }, gain: 0.3 },
  ] },
  grenade_launcher: { look: 'lob', speed: 520, trail: 1.5 * CELL, fire: () => [
    { at: 0, sample: 'shotgun-1', rate: 0.55, gain: 0.7 },
  ] },
  rocket_launcher: { look: 'rocket', speed: 650, trail: 5 * CELL, fire: () => [
    { at: 0, sample: 'shotgun-1', rate: 0.45, gain: 0.6 },
    { at: 0.03, noise: { dur: 0.9, freq: 700, to: 250, q: 0.9, attack: 0.05 }, gain: 0.9 },
  ] },
}
const THROWN: Profile = { look: 'lob', speed: 420, trail: 1.2 * CELL, fire: () => [
  { at: 0, noise: { dur: 0.18, freq: 1200, to: 500, q: 1.5, attack: 0.03 }, gain: 0.5 },
] }
const MELEE: Profile = { look: 'none', speed: 0, trail: 0, fire: () => [
  { at: 0, noise: { dur: 0.16, freq: 1800, to: 600, q: 1.2, attack: 0.04 }, gain: 0.6 },
] }
const GENERIC: Profile = PROFILES.medium_pistol

/** What a blast looks like: a frag explosion, or a cloud / flash for the effect grenades. */
export type BlastKind = 'fire' | 'smoke' | 'flash' | 'teargas' | 'poison' | 'sleep'
const BLASTS: Record<string, BlastKind> = { smoke: 'smoke', flashbang: 'flash', teargas: 'teargas', poison_grenade: 'poison', sleep_grenade: 'sleep' }

function blastSounds(kind: BlastKind, at: number): Sound[] {
  if (kind === 'fire') return [{ at, sample: 'explosion-1', rate: jitter(0.06), gain: 1 }]
  if (kind === 'flash') return [{ at, sample: 'explosion-1', rate: 1.5, gain: 0.8 }, { at, noise: { dur: 0.8, freq: 4000, q: 4 }, gain: 0.3 }]
  return [{ at, sample: 'explosion-1', rate: 1.7, gain: 0.25 }, { at: at + 0.05, noise: { dur: 1.2, freq: 1500, to: 600, q: 0.6, attack: 0.08 }, gain: 0.4 }]
}

// ------------------------------------------------------------------------------------------- plan

export type Pt = [number, number]

/** One thing flying: from ``a`` to ``b`` starting at ``t0`` ms, ``dur`` ms long. */
export interface Projectile {
  look: Exclude<Look, 'none'>
  a: Pt
  b: Pt
  t0: number
  dur: number
  /** trail length as a share of the path, 0..1+ */
  trail: number
  /** arc height in px (lobs) */
  arc: number
  /** a miss fades out over its last stretch instead of landing */
  miss: boolean
}

export interface Flash { at: Pt; t0: number; kind: 'muzzle' | 'spark' }
export interface Blast { at: Pt; t0: number; r: number; kind: BlastKind }
export interface Popup { at: Pt; t0: number; text: string; cls: 'dmg' | 'crit' | 'miss' | 'dodge' | 'info' }

export interface ShotPlan {
  projectiles: Projectile[]
  flashes: Flash[]
  blasts: Blast[]
  popups: Popup[]
  sounds: Sound[]
  /** ms until everything has faded */
  duration: number
}

export const POPUP_MS = 1400
export const BLAST_MS = 700
export const FLASH_MS = { muzzle: 90, spark: 220 }

const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]]
const len = (v: Pt) => Math.hypot(v[0], v[1])
const rot = ([x, y]: Pt, ang: number): Pt => [x * Math.cos(ang) - y * Math.sin(ang), x * Math.sin(ang) + y * Math.cos(ang)]
const along = (a: Pt, dir: Pt, d: number): Pt => [a[0] + dir[0] * d, a[1] + dir[1] * d]
const rnd = (lo: number, hi: number) => lo + Math.random() * (hi - lo)
const sign = () => (Math.random() < 0.5 ? -1 : 1)

/** Where things are on the board, worked out by the caller (tokens can move). */
export interface ShotGeometry {
  from: Pt
  to: Pt
  /** each target of a blast that has a token, by character id */
  tokenOf: (characterId: string | null) => Pt | null
}

/** The whole show for one attack log entry. */
export function planShot(r: AttackResult, geo: ShotGeometry): ShotPlan {
  const p = r.preview
  const prof = p.kind === 'melee' ? MELEE : p.kind === 'thrown' ? THROWN : PROFILES[p.type] ?? GENERIC
  const plan: ShotPlan = { projectiles: [], flashes: [], blasts: [], popups: [], sounds: [], duration: 0 }
  const { from, to } = geo
  const dist = Math.max(1, len(sub(to, from)))
  const dir: Pt = [(to[0] - from[0]) / dist, (to[1] - from[1]) / dist]
  const explosive = !!p.area
  const t = r.targets[0]

  // where a missed round goes: past the target, off to one side, and on for a while
  const missEnd = (spread = 1): Pt => {
    const off = rnd(0.6, 1.4) * CELL * spread * sign()
    const extra = Math.min(10 * CELL, Math.max(4 * CELL, dist * 0.5))
    return along(from, rot(dir, Math.atan2(off, dist)), dist + extra)
  }
  const near = (pt: Pt, r_: number): Pt => [pt[0] + rnd(-r_, r_), pt[1] + rnd(-r_, r_)]
  const flight = (d: number) => Math.max(prof.look === 'lob' ? 380 : 90, Math.min(prof.look === 'lob' ? 1100 : 1600, (d / prof.speed) * 1000))
  const muzzle = along(from, dir, CELL * 0.45)

  const shoot = (t0: number, end: Pt, miss: boolean, look = prof.look as Projectile['look']) => {
    const d = len(sub(end, muzzle))
    const dur = flight(d)
    plan.projectiles.push({
      look, a: muzzle, b: end, t0, dur, miss,
      trail: prof.trail / Math.max(d, 1),
      arc: look === 'lob' ? Math.min(d * 0.35, 4 * CELL) : 0,
    })
    return t0 + dur
  }

  let landAt = 0
  if (prof.look === 'none') {
    // melee: no projectile, just the swing
    plan.sounds.push(...prof.fire(0))
    landAt = 160
    if (r.hit) plan.flashes.push({ at: to, t0: landAt, kind: 'spark' })
  } else if (explosive) {
    // grenade or launcher: lands on the square (a miss lands a square or two off) and goes off there
    plan.sounds.push(...prof.fire(0).map((s) => ({ ...s })))
    if (prof.look !== 'lob') plan.flashes.push({ at: muzzle, t0: 0, kind: 'muzzle' })
    const land: Pt = r.hit ? to : [to[0] + sign() * CELL * Math.round(rnd(1, 2)), to[1] + sign() * CELL * Math.round(rnd(0, 2))]
    landAt = shoot(0, land, false)
    const kind = BLASTS[p.type] ?? 'fire'
    plan.blasts.push({ at: land, t0: landAt, r: (p.area!.c1 - p.area!.c0 + 1) / 2 * CELL, kind })
    plan.sounds.push(...blastSounds(kind, landAt / 1000))
  } else if (prof.look === 'flame') {
    plan.sounds.push(...prof.fire(0))
    const end = r.hit ? to : missEnd(0.6)
    for (let i = 0; i < 16; i++) landAt = Math.max(landAt, shoot(i * 28, near(end, CELL * 0.35), !r.hit))
  } else if (prof.look === 'pellets') {
    plan.sounds.push(...prof.fire(0))
    plan.flashes.push({ at: muzzle, t0: 0, kind: 'muzzle' })
    const centre = r.hit ? to : missEnd()
    const v = sub(centre, muzzle), d = len(v)
    for (let i = 0; i < 7; i++) {
      const end = r.hit ? near(to, CELL * 0.3) : along(muzzle, rot([v[0] / d, v[1] / d], rnd(-0.06, 0.06)), d)
      landAt = Math.max(landAt, r.hit ? shoot(rnd(0, 20), end, false) : (shoot(rnd(0, 20), end, true), flight(dist)))
    }
  } else {
    // bullets and arrows; autofire is ten rounds, of which "beat the DV by" (max 3 / 4) hit
    const rounds = p.autofire ? p.ammo.cost || 10 : 1
    const hits = !r.hit ? 0 : p.autofire ? Math.min(rounds, r.damage?.multiplier ?? 1) : 1
    const hitIdx = new Set<number>()
    while (hitIdx.size < hits) hitIdx.add(Math.floor(Math.random() * rounds))
    const gap = (prof.gap ?? 0.09) * 1000
    for (let i = 0; i < rounds; i++) {
      const t0 = i * gap * jitter(0.15)
      const hit = hitIdx.has(i)
      plan.sounds.push(...prof.fire(i).map((s) => ({ ...s, at: s.at + t0 / 1000 })))
      if (prof.look !== 'arrow') plan.flashes.push({ at: muzzle, t0, kind: 'muzzle' })
      const end = hit ? near(to, CELL * 0.18) : missEnd(p.autofire ? 0.8 : 1)
      const arrive = shoot(t0, end, !hit)
      if (hit) {
        plan.flashes.push({ at: end, t0: arrive, kind: 'spark' })
        landAt = Math.max(landAt, arrive)
      } else if (!r.hit) {
        // a miss: MISS shows when the round passes the target
        landAt = Math.max(landAt, t0 + flight(dist))
      }
    }
  }

  // the numbers
  const above = (pt: Pt): Pt => [pt[0], pt[1] - CELL * 0.55]
  if (explosive) {
    if (!r.hit) plan.popups.push({ at: above(to), t0: landAt, text: 'MISS', cls: 'miss' })
    for (const e of r.targets) {
      const pos = geo.tokenOf(e.character_id)
      // smoke and the like: nothing to report over anyone
      if (!pos || !(e.escaped || e.resist || e.hit)) continue
      plan.popups.push({ at: above(pos), t0: landAt + 60, ...entryText(e, r) })
    }
  } else if (t) {
    plan.popups.push({ at: above(to), t0: landAt, ...entryText(t, r) })
  }

  const ends = [
    ...plan.projectiles.map((x) => x.t0 + x.dur * (1 + Math.min(x.trail, 1))),
    ...plan.blasts.map((b) => b.t0 + BLAST_MS * (b.kind === 'fire' ? 1 : 2.5)),
    ...plan.popups.map((x) => x.t0 + POPUP_MS),
    ...plan.flashes.map((f) => f.t0 + FLASH_MS[f.kind]),
  ]
  plan.duration = Math.max(0, ...ends) + 50
  return plan
}

function entryText(e: AttackResult['targets'][number], r: AttackResult): Pick<Popup, 'text' | 'cls'> {
  if (e.escaped) return { text: 'DODGED', cls: 'dodge' }
  if (e.resist) {
    if (e.resist.passed) return { text: 'RESISTED', cls: 'info' }
    const loss = e.resist.damage?.total
    return loss ? { text: `−${loss}`, cls: 'dmg' } : { text: 'AFFECTED', cls: 'info' }
  }
  if (!r.hit) {
    // the dodge, not the range DV, is what beat the attack
    const dodged = !!r.dodge && (r.preview.dv == null || r.dodge.total > r.preview.dv)
    return dodged ? { text: 'DODGED', cls: 'dodge' } : { text: 'MISS', cls: 'miss' }
  }
  if (e.hit) {
    if (e.hit.hp_loss <= 0) return { text: 'ARMOUR', cls: 'info' }
    return { text: `−${e.hit.hp_loss}`, cls: e.hit.crit ? 'crit' : 'dmg' }
  }
  // a token with no sheet: the rolled damage
  if (r.damage) return { text: `${r.damage.total}`, cls: r.damage.crit ? 'crit' : 'dmg' }
  return { text: 'HIT', cls: 'info' }
}
