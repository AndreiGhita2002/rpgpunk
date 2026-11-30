import { useState } from 'react'
import { api } from '../api'
import type { CharacterSummary, Me, User } from '../types'

/** DM-only: create players, (re)issue access tokens, assign characters. */
export default function AdminPanel({ me, users, characters, onClose }: {
  me: Me
  users: User[]
  characters: CharacterSummary[]
  onClose: () => void
}) {
  const [shownToken, setShownToken] = useState<{ name: string; token: string } | null>(null)
  const [newName, setNewName] = useState('')
  const [newIsDm, setNewIsDm] = useState(false)
  const [error, setError] = useState('')

  const run = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const create = () =>
    run(async () => {
      const r = await api.createUser({ name: newName.trim() || undefined, is_dm: newIsDm })
      setShownToken({ name: newName || 'new user', token: r.token })
      setNewName('')
      setNewIsDm(false)
    })

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal admin-panel" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>players</h2>
          <button onClick={onClose}>close</button>
        </header>
        {error && <p className="error">{error}</p>}
        {shownToken && (
          <div className="token-display">
            token for <strong>{shownToken.name}</strong>: <code>{shownToken.token}</code>
            <button onClick={() => navigator.clipboard?.writeText(shownToken.token)}>copy</button>
            <p className="hint">shown once — send it to them privately.</p>
          </div>
        )}
        <table className="user-table">
          <thead><tr><th>name</th><th>DM</th><th>character</th><th /></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td style={{ color: u.color }}>{u.name || '(not set up yet)'}</td>
                <td>
                  <input type="checkbox" checked={u.is_dm} disabled={u.id === me.id}
                    onChange={(e) => run(() => api.editUser(u.id, { is_dm: e.target.checked }))} />
                </td>
                <td>
                  {!u.is_dm && (
                    <select value={u.character_id ?? ''} onChange={(e) => run(() => api.editUser(u.id, { character_id: e.target.value || null }))}>
                      <option value="">—</option>
                      {characters.map((c) => <option key={c.id} value={c.id}>{c.kind === 'npc' ? '[NPC] ' : ''}{c.handle || '(unnamed)'}</option>)}
                    </select>
                  )}
                </td>
                <td>
                  <button onClick={() => run(async () => setShownToken({ name: u.name, token: (await api.reissueToken(u.id)).token }))}>
                    reissue token
                  </button>
                  {u.id !== me.id && (
                    <button onClick={() => confirm(`Delete ${u.name}?`) && run(() => api.deleteUser(u.id))}>delete</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="new-user">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="name (optional, they can set it)" />
          <label><input type="checkbox" checked={newIsDm} onChange={(e) => setNewIsDm(e.target.checked)} /> DM</label>
          <button onClick={create}>+ add user</button>
        </div>
      </div>
    </div>
  )
}
