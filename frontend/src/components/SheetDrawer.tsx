import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { CharacterSummary, Me, Rules, Sheet, User } from '../types'
import SheetPanel, { type RollRequest } from './sheet/SheetPanel'

/**
 * Left drawer: your character sheet. The DM gets the SHEET ▸ chips to switch between every PC,
 * plus NPCs; players can switch to sheets the DM has put on the board.
 */
export default function SheetDrawer({ me, rules, users, characters, characterId, setCharacterId, version, hidden }: {
  me: Me
  rules: Rules
  users: User[]
  characters: CharacterSummary[]
  characterId: string | null
  setCharacterId: (id: string | null) => void
  version: number
  hidden: boolean
}) {
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [error, setError] = useState('')
  const [modifier, setModifier] = useState(0)
  const [hiddenNpcRolls, setHiddenNpcRolls] = useState(true)

  useEffect(() => {
    setError('')
    if (!characterId) {
      setSheet(null)
      return
    }
    api.character(characterId).then(setSheet).catch((e) => setError(e.message))
  }, [characterId, version])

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

  const newNpc = async () => {
    const c = await api.createCharacter({ kind: 'npc', handle: 'New NPC' })
    setCharacterId(c.id)
  }

  const onChange = useCallback((s: Sheet) => setSheet(s), [])
  const pcs = characters.filter((c) => c.kind === 'pc')
  const npcs = characters.filter((c) => c.kind === 'npc')
  const ownerColor = (c: CharacterSummary) => users.find((u) => u.id === c.owner_id)?.color ?? 'var(--pink)'
  const showChips = me.is_dm || characters.length > 1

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
          {npcs.length > 0 && (
            <select className={`npc-select ${npcs.some((c) => c.id === characterId) ? 'on' : ''}`} aria-label="NPC sheets"
              value={npcs.some((c) => c.id === characterId) ? characterId! : ''} onChange={(e) => e.target.value && setCharacterId(e.target.value)}>
              <option value="">NPCs ▾</option>
              {npcs.map((c) => <option key={c.id} value={c.id}>{c.handle || '(unnamed)'}</option>)}
            </select>
          )}
          {me.is_dm && <button className="sheet-chip sheet-chip-new" onClick={newNpc}>+ NPC</button>}
        </div>
      )}
      {sheet && (
        <div className="sheet-tools">
          <label>roll mod <input type="number" value={modifier} onChange={(e) => setModifier(parseInt(e.target.value) || 0)} /></label>
          {me.is_dm && sheet.kind === 'npc' && (
            <label><input type="checkbox" checked={hiddenNpcRolls} onChange={(e) => setHiddenNpcRolls(e.target.checked)} /> hidden rolls</label>
          )}
          {me.is_dm && <PdfImport sheet={sheet} onDone={setSheet} />}
          {me.is_dm && (
            <button className="btn-danger" onClick={() => confirm(`Delete ${sheet.handle || 'this character'} permanently?`) && api.deleteCharacter(sheet.id).then(() => setCharacterId(null))}>
              delete
            </button>
          )}
        </div>
      )}
      {error && <div className="alert alert-error">✕ {error}</div>}
      {sheet ? (
        <SheetPanel key={sheet.id} sheet={sheet} rules={rules} users={users} isDm={me.is_dm} onChange={onChange} onRoll={roll} />
      ) : (
        <p className="hint drawer-empty">{me.is_dm ? 'pick a sheet above' : 'no sheet yet'}</p>
      )}
    </aside>
  )
}

function PdfImport({ sheet, onDone }: { sheet: Sheet; onDone: (s: Sheet) => void }) {
  const [error, setError] = useState('')
  return (
    <label className="pdf-upload" title={error}>
      ⇪ import PDF
      <input
        type="file"
        accept="application/pdf"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f || !confirm('Overwrite this sheet with the PDF? (undoable — anything uncertain gets outlined for checking)')) return
          try {
            onDone((await api.importPdf(sheet.id, f)).sheet)
          } catch (err) {
            setError((err as Error).message)
            alert((err as Error).message)
          }
        }}
      />
    </label>
  )
}
