import { useRef, useState } from 'react'
import { api } from '../api'
import type { CharacterSummary, Sheet, User } from '../types'
import { DoubleFrame } from '../theme/primitives'

type Mode = 'pdf' | 'json'

const JSON_HINT = `{
  "handle": "Roam",
  "role": "Fixer",
  "stats": { "INT": 8, "REF": 6, ... },
  "skills": { "handgun": 2, ... },
  "lifepath": [{ "prompt": "Personality", "answer": "..." }],
  ...
}`

/**
 * With ``sheet``: overwrite it from a filled-in PDF or from pasted sheet JSON (same shape as the
 * sheet; only the sections present are replaced). Either way it's one undoable edit.
 *
 * Without: the DM makes a new PC from JSON, optionally handed straight to a player so they skip
 * character creation (preloading characters before a session).
 */
export default function ImportDialog({ sheet, title, users = [], characters = [], onDone, onClose }: {
  sheet?: Sheet
  /** instead of "IMPORT INTO <handle>" */
  title?: string
  users?: User[]
  characters?: CharacterSummary[]
  onDone: (s: Sheet) => void
  onClose: () => void
}) {
  const isNew = !sheet
  const [mode, setMode] = useState<Mode>(isNew ? 'json' : 'pdf')
  const [playerId, setPlayerId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const run = async () => {
    setError('')
    let doc: unknown
    if (mode === 'json') {
      try {
        doc = JSON.parse(text)
      } catch (e) {
        setError(`not valid JSON: ${(e as Error).message}`)
        return
      }
    } else if (!file) {
      return
    }
    setBusy(true)
    try {
      if (!sheet) onDone(await api.importNewPc(doc, playerId))
      else onDone(mode === 'pdf' ? (await api.importPdf(sheet.id, file!)).sheet : await api.importJson(sheet.id, doc))
      onClose()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const ready = mode === 'pdf' ? !!file : !!text.trim()
  const players = users.filter((u) => !u.is_dm)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <DoubleFrame
          className="import-dialog"
          accent="var(--cyan)"
          title={title ?? (sheet ? `IMPORT INTO ${sheet.handle || '(unnamed)'}` : 'IMPORT A PC')}
          right={<button className="frame-close" onClick={onClose} aria-label="Close">✕</button>}
        >
          <div className="import-body" role="dialog" aria-label="Import a character sheet">
            {!isNew && <div className="import-modes" role="tablist">
              <button role="tab" aria-selected={mode === 'pdf'} className={`import-mode ${mode === 'pdf' ? 'on' : ''}`}
                onClick={() => { setMode('pdf'); setError('') }}>⇪ PDF</button>
              <button role="tab" aria-selected={mode === 'json'} className={`import-mode ${mode === 'json' ? 'on' : ''}`}
                onClick={() => { setMode('json'); setError('') }}>{'{ }'} JSON</button>
            </div>}
            {isNew && (
              <label className="import-player">
                <span>for player</span>
                <select value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
                  <option value="">— nobody yet (hand it out in SETTINGS) —</option>
                  {players.map((u) => {
                    const has = characters.find((c) => c.id === u.character_id)
                    return (
                      <option key={u.id} value={u.id}>
                        {u.name || `(not set up · token …${u.token_last4 ?? '????'})`}{has ? ` — replaces ${has.handle || 'their sheet'}` : ''}
                      </option>
                    )
                  })}
                </select>
              </label>
            )}
            {isNew && playerId && (
              <p className="hint">They'll skip character creation and land on the board with this sheet.</p>
            )}
            {mode === 'pdf' ? (
              <div className="import-pdf">
                <p className="hint">A filled-in Cyberpunk RED sheet (fillable or printed). Anything uncertain gets outlined for checking.</p>
                <button className="import-file" onClick={() => fileRef.current?.click()}>
                  {file ? file.name : 'choose a PDF…'}
                </button>
                <input ref={fileRef} type="file" accept="application/pdf" hidden
                  onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ''; setError('') }} />
              </div>
            ) : (
              <div className="import-json">
                <p className="hint">
                  {sheet ? "Sheet JSON: the sections you include replace the sheet's; the rest stays as it is."
                    : 'Sheet JSON: anything left out starts blank. HP, Humanity and Luck start full unless given.'}
                </p>
                <textarea className="import-json-text" value={text} spellCheck={false} placeholder={JSON_HINT}
                  onChange={(e) => { setText(e.target.value); setError('') }} />
              </div>
            )}
            {error && <div className="alert alert-error">✕ {error}</div>}
            <div className="import-actions">
              <span className="hint">{sheet ? 'overwrites this sheet · undoable from its history' : 'creates a new PC sheet'}</span>
              <button className="btn-cyan import-go" disabled={!ready || busy} onClick={run}>
                {busy ? 'importing…' : 'IMPORT ▸'}
              </button>
            </div>
          </div>
        </DoubleFrame>
      </div>
    </div>
  )
}
