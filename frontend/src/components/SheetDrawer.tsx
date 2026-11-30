import { useEffect, useState } from 'react'
import { api } from '../api'
import type { CharacterSummary, Me, Rules, Sheet, User } from '../types'
import CharacterSheet, { type RollRequest } from './CharacterSheet'

/** Left drawer: your character sheet. The DM can switch between every sheet (PCs and NPCs). */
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
    try {
      await api.check({ character_id: sheet.id, modifier, ...r, hidden: me.is_dm && sheet.kind === 'npc' ? hiddenNpcRolls : false })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const owner = (c: CharacterSummary) => users.find((u) => u.id === c.owner_id)?.name

  return (
    <aside className={`drawer drawer-left sheet-drawer ${hidden ? 'drawer-hidden' : ''}`}>
      <header className="drawer-header">
        {(me.is_dm || characters.length > 1) && (
          <select value={characterId ?? ''} onChange={(e) => setCharacterId(e.target.value || null)}>
            <option value="">— pick a sheet —</option>
            {characters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.kind === 'npc' ? '[NPC] ' : ''}{c.handle || '(unnamed)'}{owner(c) ? ` — ${owner(c)}` : ''}
              </option>
            ))}
          </select>
        )}
        <label className="roll-modifier">
          roll mod <input type="number" value={modifier} onChange={(e) => setModifier(parseInt(e.target.value) || 0)} />
        </label>
        {me.is_dm && sheet?.kind === 'npc' && (
          <label><input type="checkbox" checked={hiddenNpcRolls} onChange={(e) => setHiddenNpcRolls(e.target.checked)} /> hidden NPC rolls</label>
        )}
        {me.is_dm && sheet && (
          <button onClick={() => confirm(`Delete ${sheet.handle || 'this character'} permanently?`) && api.deleteCharacter(sheet.id).then(() => setCharacterId(null))}>
            delete
          </button>
        )}
        {me.is_dm && sheet && <PdfImport sheet={sheet} onDone={setSheet} />}
      </header>
      {error && <p className="error">{error}</p>}
      {sheet ? (
        <CharacterSheet key={sheet.id} sheet={sheet} rules={rules} onChange={setSheet} onRoll={roll} />
      ) : (
        <p className="hint">no sheet selected</p>
      )}
    </aside>
  )
}

function PdfImport({ sheet, onDone }: { sheet: Sheet; onDone: (s: Sheet) => void }) {
  return (
    <label className="pdf-upload">
      import PDF
      <input
        type="file"
        accept="application/pdf"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0]
          if (f && confirm('Overwrite this sheet with the PDF? (undoable)')) onDone(await api.importPdf(sheet.id, f))
        }}
      />
    </label>
  )
}
