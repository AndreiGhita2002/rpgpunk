import type { CombatRules, WeaponType } from './types'
import { BLOCKED, COVER } from './map/terrain'

/** Picking a target for an attack from a sheet (SHOOT / STRIKE / THROW). */
export interface Targeting {
  characterId: string
  handle: string
  weaponIndex: number
  weapon: string
  typeKey: string
  type: WeaponType
  /** the sheet drawer's roll modifier */
  modifier: number
}

export const attackVerb = (t: WeaponType) => (t.kind === 'melee' ? 'STRIKE' : t.kind === 'thrown' ? 'THROW' : 'SHOOT')

/**
 * What aiming at a square shows next to the distance: the single-shot DV (and cover), or why it
 * can't be done. The server works out the real thing (dodges, modifiers) once a target is picked.
 * ``squares`` is the distance by the table's diagonal rule, ``reach`` with diagonals as one (melee),
 * ``sight`` the line of fire (terrain.ts CLEAR / COVER / BLOCKED).
 */
export function aimLabel(rules: CombatRules, t: WeaponType, { squares, reach, sight, coverPenalty }: {
  squares: number
  reach: number
  sight: number
  coverPenalty: number
}): { text: string; ok: boolean } {
  if (sight === BLOCKED) return { text: 'no line of fire', ok: false }
  if (t.kind === 'melee') {
    return reach <= rules.melee_reach ? { text: 'in reach', ok: true } : { text: 'out of reach', ok: false }
  }
  const metres = squares * rules.metres_per_square
  if (t.kind === 'thrown' && metres > rules.throw_max_m) return { text: `too far (${rules.throw_max_m} m max)`, ok: false }
  const band = rules.bands.findIndex((top) => metres <= top)
  const dv = band < 0 || !t.row ? null : rules.single_shot[t.row]?.[band] ?? null
  if (dv == null) return { text: 'out of range', ok: false }
  const cover = sight === COVER && t.kind === 'ranged' && !t.explosive && coverPenalty ? ` · cover −${coverPenalty}` : ''
  return { text: `DV ${dv}${cover}`, ok: true }
}
