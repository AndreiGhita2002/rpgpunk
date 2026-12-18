import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api'
import type { Me, Rules, Sheet, User } from '../../types'
import type { Targeting } from '../../combat'
import type { RollRequest } from '../sheet/tabs'
import NpcBox from './NpcBox'
import NpcCard from './NpcCard'

/**
 * The NPC list (in the sheet drawer): every active NPC as a small card, for a quick glance in a fight.
 * The DM sees them all and adds new ones from the NPC Box; a player sees the NPCs they were given.
 * Sorted by initiative (highest first), then name.
 */
export default function NpcList({ me, rules, users, focusId, version, templatesVersion, onAttack }: {
  me: Me
  rules: Rules
  users: User[]
  /** an NPC opened from the board or the tray */
  focusId: string | null
  /** bumps when any character changes */
  version: number
  templatesVersion: number
  onAttack: (t: Targeting) => void
}) {
  const [npcs, setNpcs] = useState<Sheet[] | null>(null)
  const [error, setError] = useState('')
  const [modifier, setModifier] = useState(0)
  const [hiddenRolls, setHiddenRolls] = useState(true)
  const [showRetired, setShowRetired] = useState(false)
  const [boxOpen, setBoxOpen] = useState(false)
  const [spawned, setSpawned] = useState<string | null>(null)

  useEffect(() => {
    api.npcs().then(setNpcs).catch((e) => setError(e.message))
  }, [version])

  const focus = spawned ?? focusId
  const shown = useMemo(() => (npcs ?? [])
    .filter((s) => showRetired || s.npc?.active !== false || s.id === focus)
    .sort((a, b) => Number(b.npc?.active !== false) - Number(a.npc?.active !== false)
      || (b.npc?.initiative ?? -Infinity) - (a.npc?.initiative ?? -Infinity)
      || (a.handle || '').localeCompare(b.handle || '')), [npcs, showRetired, focus])
  const retired = (npcs ?? []).filter((s) => s.npc?.active === false).length

  const replace = (s: Sheet) => setNpcs((list) => (list ?? []).map((x) => (x.id === s.id ? s : x)))

  const roll = async (s: Sheet, r: RollRequest | { other: true }) => {
    setError('')
    const hidden = me.is_dm ? hiddenRolls : false
    try {
      if ('other' in r) {
        const base = (s.npc?.other ?? 0) + modifier
        await api.roll(`1d10${base < 0 ? '' : '+'}${base}`, { label: `${s.handle}: Other skill`, hidden, character_id: s.id })
      } else if (r.dice) await api.roll(r.dice.expr, { label: r.dice.label, hidden, character_id: s.id, crits: false })
      else await api.check({ character_id: s.id, modifier, ...r, hidden })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const attack = (s: Sheet, i: number) => {
    const key = s.derived.weapon_types?.[i]
    const type = key ? rules.combat.weapon_types[key] : undefined
    if (!key || !type) return
    onAttack({ characterId: s.id, handle: s.handle || '?', weaponIndex: i, weapon: s.weapons[i]?.name ?? '', typeKey: key, type, modifier })
  }

  return (
    <div className="npc-list">
      <div className="sheet-tools npc-list-tools">
        {me.is_dm && <button className="npc-new" onClick={() => setBoxOpen(true)}>+ NEW NPC</button>}
        <label>roll mod <input type="number" value={modifier} onChange={(e) => setModifier(parseInt(e.target.value) || 0)} /></label>
        {me.is_dm && (
          <label><input type="checkbox" checked={hiddenRolls} onChange={(e) => setHiddenRolls(e.target.checked)} /> hidden rolls</label>
        )}
        {me.is_dm && retired > 0 && (
          <label><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> retired ({retired})</label>
        )}
      </div>
      {error && <div className="alert alert-error">✕ {error}</div>}
      {shown.map((s) => (
        <NpcCard key={s.id} sheet={s} rules={rules} users={users} isDm={me.is_dm} focused={s.id === focus}
          onChange={replace} onRoll={roll} onAttack={attack}
          onDeleted={(id) => setNpcs((list) => (list ?? []).filter((x) => x.id !== id))} />
      ))}
      {npcs && !shown.length && (
        <p className="hint drawer-empty">{me.is_dm ? 'no NPCs yet: + NEW NPC opens the NPC Box' : 'no NPCs'}</p>
      )}
      {boxOpen && (
        <NpcBox version={templatesVersion} onClose={() => setBoxOpen(false)}
          onSpawned={(s) => {
            setNpcs((list) => [...(list ?? []).filter((x) => x.id !== s.id), s])
            setSpawned(s.id)
          }} />
      )}
    </div>
  )
}
