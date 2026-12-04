import { useState } from 'react'
import { api } from '../api'
import type { CharacterSummary, Me, User } from '../types'
import { DoubleFrame } from '../theme/primitives'

function lastSeen(u: User, me: Me) {
  if (u.id === me.id) return 'you'
  if (u.online) return 'online'
  if (!u.last_seen_at) return 'never'
  const s = Date.now() / 1000 - u.last_seen_at
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} days ago`
}

/**
 * DM only: the crew, their access tokens, re-issue and new tokens. Tokens are stored hashed, so a
 * token is only visible right after it was created or re-issued (in this dialog, until closed).
 */
export default function CrewDialog({ me, users, characters, onClose }: {
  me: Me
  users: User[]
  characters: CharacterSummary[]
  onClose: () => void
}) {
  const [issued, setIssued] = useState<Record<string, string>>({})
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState('')

  const run = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const fresh = (id: string, token: string) => {
    setIssued((t) => ({ ...t, [id]: token }))
    setShown((s) => ({ ...s, [id]: true }))
  }

  const create = (is_dm: boolean) => run(async () => {
    const r = await api.createUser({ is_dm })
    fresh(r.user.id, r.token)
  })

  const masked = (u: User) => {
    const t = issued[u.id]
    if (t) return shown[u.id] ? t : `${t.slice(0, 4)}-••••-••••-${t.slice(-4)}`
    return `••••-••••-••••-${u.token_last4 ?? '••••'}`
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <DoubleFrame
          className="crew-dialog"
          accent="var(--yellow)"
          title="CREW & ACCESS TOKENS"
          right={<button className="frame-close" onClick={onClose} aria-label="Close">✕</button>}
        >
          <div className="crew-body" role="dialog" aria-label="Crew and access tokens">
            <div className="crew-row crew-head"><span>HANDLE</span><span>TOKEN</span><span>LAST SEEN</span><span /></div>
            {users.map((u) => (
              <div key={u.id} className={`crew-entry ${open === u.id ? 'open' : ''}`}>
                <div className="crew-row">
                  <span className="crew-name" style={{ color: u.color }}>{u.is_dm ? '◆ ' : ''}{u.name || '(not set up)'}</span>
                  <span className={`crew-token ${issued[u.id] ? 'crew-token-fresh' : ''}`}>{masked(u)}</span>
                  <span className={`crew-seen ${u.online ? 'online' : ''}`}>{issued[u.id] ? 'new token' : lastSeen(u, me)}</span>
                  <span className="crew-actions">
                    {issued[u.id] && (
                      <>
                        <button className="btn-cyan" onClick={() => setShown((s) => ({ ...s, [u.id]: !s[u.id] }))}>{shown[u.id] ? 'hide' : 'show'}</button>
                        <button className="btn-cyan" onClick={() => navigator.clipboard?.writeText(issued[u.id])}>copy</button>
                      </>
                    )}
                    <button className="btn-danger"
                      onClick={() => confirm(`Re-issue ${u.name || 'this user'}'s token? The old one stops working at once.`) &&
                        run(async () => fresh(u.id, (await api.reissueToken(u.id)).token))}>
                      re-issue
                    </button>
                    <button aria-label="More" aria-expanded={open === u.id} onClick={() => setOpen(open === u.id ? null : u.id)}>⋯</button>
                  </span>
                </div>
                {open === u.id && (
                  <div className="crew-more">
                    {!u.is_dm && (
                      <label>sheet{' '}
                        <select value={u.character_id ?? ''} onChange={(e) => {
                          const cid = e.target.value
                          const holder = users.find((o) => o.id !== u.id && o.character_id === cid)
                          if (!cid || !holder || confirm(`This is ${holder.name}'s character right now. Give it to ${u.name}? ${holder.name} goes back to character creation (no sheet is deleted).`))
                            run(() => api.editUser(u.id, { character_id: cid || null }))
                        }}>
                          <option value="">—</option>
                          {characters.filter((c) => !c.draft || c.owner_id === u.id).map((c) => (
                            <option key={c.id} value={c.id}>{c.kind === 'npc' ? '[NPC] ' : ''}{c.handle || '(unnamed)'}{c.draft ? ' [draft]' : ''}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label>
                      <input type="checkbox" checked={u.is_dm} disabled={u.id === me.id}
                        onChange={(e) => run(() => api.editUser(u.id, { is_dm: e.target.checked }))} /> DM
                    </label>
                    {u.id !== me.id && (
                      <button className="btn-danger" onClick={() => confirm(`Delete ${u.name || 'this user'}? Their sheet stays.`) && run(() => api.deleteUser(u.id))}>
                        delete user
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
            <p className="hint crew-note">
              Re-issuing kills the old token immediately. The player keeps their handle, colour and sheet — tokens
              aren't user IDs. A token is only shown here right after it's made: send it to them privately.
            </p>
            {error && <div className="alert alert-error">✕ {error}</div>}
            <div className="crew-new">
              <button className="btn-green" onClick={() => create(false)}>+ NEW PLAYER TOKEN</button>
              <button className="link-btn" onClick={() => create(true)}>+ DM token</button>
            </div>
          </div>
        </DoubleFrame>
      </div>
    </div>
  )
}
