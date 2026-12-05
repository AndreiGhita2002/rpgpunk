import { useRef, useState } from 'react'
import { api } from '../api'
import type { Sheet } from '../types'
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
 * Overwrite a sheet from a filled-in PDF or from pasted sheet JSON (same shape as the sheet; only
 * the sections present are replaced). Either way it's one undoable edit.
 */
export default function ImportDialog({ sheet, onDone, onClose }: {
  sheet: Sheet
  onDone: (s: Sheet) => void
  onClose: () => void
}) {
  const [mode, setMode] = useState<Mode>('pdf')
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
      onDone(mode === 'pdf' ? (await api.importPdf(sheet.id, file!)).sheet : await api.importJson(sheet.id, doc))
      onClose()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const ready = mode === 'pdf' ? !!file : !!text.trim()
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <DoubleFrame
          className="import-dialog"
          accent="var(--cyan)"
          title={`IMPORT INTO ${sheet.handle || '(unnamed)'}`}
          right={<button className="frame-close" onClick={onClose} aria-label="Close">✕</button>}
        >
          <div className="import-body" role="dialog" aria-label="Import a character sheet">
            <div className="import-modes" role="tablist">
              <button role="tab" aria-selected={mode === 'pdf'} className={`import-mode ${mode === 'pdf' ? 'on' : ''}`}
                onClick={() => { setMode('pdf'); setError('') }}>⇪ PDF</button>
              <button role="tab" aria-selected={mode === 'json'} className={`import-mode ${mode === 'json' ? 'on' : ''}`}
                onClick={() => { setMode('json'); setError('') }}>{'{ }'} JSON</button>
            </div>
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
                <p className="hint">Sheet JSON: the sections you include replace the sheet's; the rest stays as it is.</p>
                <textarea className="import-json-text" value={text} spellCheck={false} placeholder={JSON_HINT}
                  onChange={(e) => { setText(e.target.value); setError('') }} />
              </div>
            )}
            {error && <div className="alert alert-error">✕ {error}</div>}
            <div className="import-actions">
              <span className="hint">overwrites this sheet · undoable from its history</span>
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
