import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Me, Rules, Sheet } from '../types'
import CharacterSheet from '../components/CharacterSheet'

/**
 * First-login character creation. The character is created on the server straight away and
 * edited live with the same sheet component used in the drawer (or filled from an uploaded PDF).
 */
export default function CharacterCreate({ me, rules, onDone, onLogout }: {
  me: Me
  rules: Rules
  onDone: () => void
  onLogout: () => void
}) {
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    // StrictMode double-invokes effects; a 409 means the first call already created it.
    api.createCharacter().then(setSheet).catch(async () => {
      const m = await api.me()
      if (m.character_id) setSheet(await api.character(m.character_id))
    })
  }, [])

  const importPdf = async (file: File) => {
    if (!sheet) return
    setError('')
    try {
      setSheet(await api.importPdf(sheet.id, file))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // Server starts the character at full HP / Humanity / Luck (unless already filled in).
  const finish = async () => {
    setError('')
    try {
      await api.finishCharacter()
      onDone()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="screen screen-create">
      <header className="create-header">
        <h1>character creation — {me.name}</h1>
        <label className="pdf-upload">
          import filled character sheet (PDF)
          <input type="file" accept="application/pdf" onChange={(e) => e.target.files?.[0] && importPdf(e.target.files[0])} />
        </label>
        <button onClick={finish} disabled={!sheet?.handle}>done</button>
        <button onClick={onLogout}>log out</button>
        {!sheet?.handle && <span className="hint">give your character a handle to continue</span>}
        {error && <p className="error">{error}</p>}
      </header>
      {sheet && <CharacterSheet sheet={sheet} rules={rules} onChange={setSheet} />}
    </div>
  )
}
