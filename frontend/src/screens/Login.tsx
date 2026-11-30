import { useState } from 'react'
import { api } from '../api'
import type { Me } from '../types'

export default function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [token, setToken] = useState('')
  const [error, setError] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      onLogin(await api.login(token.trim()))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <div className="screen screen-login">
      <form className="login-form" onSubmit={submit}>
        <h1>RPGpunk</h1>
        <label>
          access token
          <input
            value={token}
            onChange={(e) => setToken(e.target.value)}
            maxLength={32}
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <button type="submit" disabled={!token.trim()}>jack in</button>
        {error && <p className="error">{error}</p>}
      </form>
    </div>
  )
}
