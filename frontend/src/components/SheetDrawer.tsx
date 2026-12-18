import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { CharacterSummary, Me, Rules, Sheet, User } from '../types'
import ImportDialog from './ImportDialog'
import SheetPanel, { type RollRequest } from './sheet/SheetPanel'
import type { Targeting } from '../combat'
import NpcList from './npc/NpcList'

/** ``characterId`` for the NPC list (an NPC's own id opens the list on its card). */
export const NPC_LIST = 'npc-list'

/**
 * Left drawer: your character sheet. The DM gets the SHEET ▸ chips to switch between every PC, and the
 * NPC LIST (every NPC as a small card); players can switch to sheets the DM has put on the board, and
 * to the NPC list once they have an NPC of their own.
 */
export default function SheetDrawer({ me, rules, users, characters, characterId, setCharacterId, version, npcVersion, templatesVersion, hidden, onAttack }: {
  me: Me
  rules: Rules
  users: User[]
  characters: CharacterSummary[]
  characterId: string | null
  setCharacterId: (id: string | null) => void
  version: number
  /** bumps when any character changes (the NPC list refetches) */
  npcVersion: number
  /** bumps when NPC templates change (the NPC Box refetches) */
  templatesVersion: number
  hidden: boolean
  /** SHOOT / STRIKE / THROW: pick a target on the board */
  onAttack: (t: Targeting) => void
}) {
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [error, setError] = useState('')
  const [modifier, setModifier] = useState(0)
  const [hiddenNpcRolls, setHiddenNpcRolls] = useState(true)
  const [importing, setImporting] = useState(false)

  const npcs = characters.filter((c) => c.kind === 'npc')
  const [fetchedNpc, setFetchedNpc] = useState<string | null>(null)
  // an NPC just made may not be in ``characters`` yet: its sheet says what it is
  const npcOpen = characterId === NPC_LIST || npcs.some((c) => c.id === characterId) || (!!characterId && fetchedNpc === characterId)
  useEffect(() => {
    setError('')
    if (!characterId || npcOpen) {
      setSheet(null)
      return
    }
    api.character(characterId).then((s) => {
      if (s.kind === 'npc') setFetchedNpc(s.id)
      else setSheet(s)
    }).catch((e) => setError(e.message))
  }, [characterId, version, npcOpen])

  const roll = async (r: RollRequest) => {
    if (!sheet) return
    setError('')
    const hide = me.is_dm && sheet.kind === 'npc' ? hiddenNpcRolls : false
    try {
      if (r.dice) await api.roll(r.dice.expr, { label: r.dice.label, hidden: hide, character_id: sheet.id, crits: false })
      else await api.check({ character_id: sheet.id, modifier, ...r, hidden: hide })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const attack = (i: number) => {
    const key = sheet?.derived.weapon_types?.[i]
    const type = key ? rules.combat.weapon_types[key] : undefined
    if (!sheet || !key || !type) return
    onAttack({ characterId: sheet.id, handle: sheet.handle || '?', weaponIndex: i, weapon: sheet.weapons[i]?.name ?? '', typeKey: key, type, modifier })
  }

  const onChange = useCallback((s: Sheet) => setSheet(s), [])
  const pcs = characters.filter((c) => c.kind === 'pc')
  const ownerColor = (c: CharacterSummary) => users.find((u) => u.id === c.owner_id)?.color ?? 'var(--pink)'
  // players: the list only once they have an NPC of their own (a hireling)
  const showNpcList = me.is_dm || npcs.some((c) => c.owner_id === me.id)
  const showChips = me.is_dm || pcs.length > 1 || showNpcList

  return (
    <aside className={`drawer drawer-left sheet-drawer ${hidden ? 'drawer-hidden' : ''}`}>
      {showChips && (
        <div className="sheet-chips">
          <span className="sheet-chips-label">SHEET ▸</span>
          {pcs.map((c) => (
            <button key={c.id} className={`sheet-chip ${c.id === characterId ? 'on' : ''}`} style={{ '--chip': ownerColor(c) } as React.CSSProperties}
              onClick={() => setCharacterId(c.id)}>
              {c.handle || '(unnamed)'}
            </button>
          ))}
          {showNpcList && (
            <button className={`sheet-chip npc-list-chip ${npcOpen ? 'on' : ''}`} aria-pressed={npcOpen} onClick={() => setCharacterId(NPC_LIST)}>
              NPC LIST{me.is_dm ? ` · ${npcs.filter((c) => c.npc?.active !== false).length}` : ''}
            </button>
          )}
        </div>
      )}
      {npcOpen && (
        <NpcList me={me} rules={rules} users={users} focusId={characterId === NPC_LIST ? null : characterId}
          version={npcVersion} templatesVersion={templatesVersion} onAttack={onAttack} />
      )}
      {sheet && !npcOpen && (
        <div className="sheet-tools">
          <label>roll mod <input type="number" value={modifier} onChange={(e) => setModifier(parseInt(e.target.value) || 0)} /></label>
          {me.is_dm && sheet.kind === 'npc' && (
            <label><input type="checkbox" checked={hiddenNpcRolls} onChange={(e) => setHiddenNpcRolls(e.target.checked)} /> hidden rolls</label>
          )}
          {me.is_dm && <button className="sheet-import" onClick={() => setImporting(true)}>⇪ import</button>}
          {me.is_dm && (
            <button className="btn-danger" onClick={() => confirm(`Delete ${sheet.handle || 'this character'} permanently?`) && api.deleteCharacter(sheet.id).then(() => setCharacterId(null))}>
              delete
            </button>
          )}
        </div>
      )}
      {importing && sheet && <ImportDialog sheet={sheet} onDone={setSheet} onClose={() => setImporting(false)} />}
      {error && <div className="alert alert-error">✕ {error}</div>}
      {npcOpen ? null : sheet ? (
        <SheetPanel key={sheet.id} sheet={sheet} rules={rules} users={users} isDm={me.is_dm} onChange={onChange} onRoll={roll} onAttack={attack} />
      ) : (
        <p className="hint drawer-empty">{me.is_dm ? 'pick a sheet above' : 'no sheet yet'}</p>
      )}
    </aside>
  )
}
