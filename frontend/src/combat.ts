import type { CombatRules, WeaponType } from './types'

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
 * What aiming at a square ``squares`` away shows next to the distance: the single-shot DV, or why
 * it can't be done. The server works out the real thing (dodges, modifiers) once a target is picked.
 */
export function aimLabel(rules: CombatRules, t: WeaponType, squares: number): { text: string; ok: boolean } {
  if (t.kind === 'melee') {
    return squares <= rules.melee_reach ? { text: 'in reach', ok: true } : { text: 'out of reach', ok: false }
  }
  const metres = squares * rules.metres_per_square
  if (t.kind === 'thrown' && metres > rules.throw_max_m) return { text: `too far (${rules.throw_max_m} m max)`, ok: false }
  const band = rules.bands.findIndex((top) => metres <= top)
  const dv = band < 0 || !t.row ? null : rules.single_shot[t.row]?.[band] ?? null
  return dv == null ? { text: 'out of range', ok: false } : { text: `DV ${dv}`, ok: true }
}
