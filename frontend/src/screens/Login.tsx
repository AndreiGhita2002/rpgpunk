import { useState } from 'react'
import { api } from '../api'
import type { Me } from '../types'
import { formatToken, SlantButton } from '../theme/primitives'
import OnboardShell from './OnboardShell'

export default function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  // Letters and digits only; the typed case is kept (older tokens are case-sensitive) and the
  // input just displays it upper case.
  const [raw, setRaw] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (raw.length < 16) {
      setError(`token is ${raw.length}/16 characters`)
      return
    }
    setError('')
    setBusy(true)
    try {
      onLogin(await api.login(raw))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <OnboardShell title="▸ JACK IN">
      <form className="login-form" onSubmit={submit}>
        <label htmlFor="token" className="field-label">ACCESS TOKEN · 16 characters, from your DM</label>
        <input
          id="token"
          className="token-input"
          value={formatToken(raw)}
          onChange={(e) => {
            setRaw(e.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 16))
            setError('')
          }}
          placeholder="XXXX-XXXX-XXXX-XXXX"
          maxLength={19}
          autoFocus
          autoComplete="off"
          spellCheck={false}
        />
        <div className={`token-cells ${error ? 'token-cells-error' : ''}`} aria-hidden="true">
          {Array.from({ length: 16 }, (_, i) => <span key={i} className={i < raw.length ? 'on' : ''} />)}
        </div>
        {error && <div className="alert alert-error">✕ ACCESS DENIED — {error}</div>}
        <div className="login-actions">
          <SlantButton type="submit" className="slant-big" disabled={busy}>JACK IN ▸</SlantButton>
          <span className="hint">lost your token? ask the DM to re-issue it</span>
        </div>
      </form>
    </OnboardShell>
  )
}
