import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { CharacterSummary, Me, Sheet, User } from '../types'
import { DoubleFrame, PRESET_COLORS } from '../theme/primitives'
import ImportDialog from './ImportDialog'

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

/** A handle you can edit in place: saves on Enter or leaving the field, Escape puts it back. */
function NameField({ u, onSave }: { u: User; onSave: (name: string) => Promise<unknown> }) {
  const [draft, setDraft] = useState(u.name)
  useEffect(() => setDraft(u.name), [u.name])
  const save = () => {
    const name = draft.trim()
    if (!name) setDraft(u.name)
    else if (name !== u.name) onSave(name).catch(() => setDraft(u.name))
  }
  return (
    <input className="crew-name crew-name-input" style={{ color: u.color }} value={draft} maxLength={40}
      placeholder="(not set up)" aria-label={`${u.name || 'Unnamed user'}'s handle`} title="rename"
      onChange={(e) => setDraft(e.target.value)} onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') { e.stopPropagation(); setDraft(u.name); requestAnimationFrame(() => (e.target as HTMLInputElement).blur()) }
      }} />
  )
}

/** A player's colour: preset swatches or a hex code (saved on Enter or leaving the field). */
function ColorField({ u, onSave }: { u: User; onSave: (color: string) => Promise<unknown> }) {
  const hex = u.color.slice(1).toUpperCase()
  const [draft, setDraft] = useState(hex)
  useEffect(() => setDraft(hex), [hex])
  const save = () => {
    const color = `#${draft.toLowerCase()}`
    if (draft.length !== 6) setDraft(hex)
    else if (color !== u.color) onSave(color).catch(() => setDraft(hex))
  }
  return (
    <span className="crew-color swatches" role="group" aria-label={`${u.name || 'This user'}'s colour`}>
      <span className="hint">colour</span>
      {PRESET_COLORS.map((c) => (
        <button key={c} type="button" className={`swatch ${u.color === c ? 'swatch-on' : ''}`} style={{ background: c }}
          aria-label={`Colour ${c}`} aria-pressed={u.color === c} onClick={() => u.color !== c && onSave(c)} />
      ))}
      <label className="hint">#
        <input className="hex-input crew-color-hex" value={draft} maxLength={6} aria-label={`${u.name || 'This user'}'s colour hex code`}
          style={{ color: u.color }}
          onChange={(e) => setDraft(e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 6))} onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            else if (e.key === 'Escape') { e.stopPropagation(); setDraft(hex); requestAnimationFrame(() => (e.target as HTMLInputElement).blur()) }
          }} />
      </label>
    </span>
  )
}

/**
 * DM only: the crew (rename / recolour them, hand players a sheet), their access tokens, re-issue and new tokens. Tokens are stored hashed, so a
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
      throw e
    }
  }
  const tryRun = (fn: () => Promise<unknown>) => run(fn).catch(() => { /* shown in the dialog */ })

  // A sheet is one player's character at a time: picking someone else's moves it (after a confirm).
  const assign = (u: User, cid: string) => {
    const holder = users.find((o) => o.id !== u.id && o.character_id === cid)
    if (!cid || !holder || confirm(`This is ${holder.name}'s character right now. Give it to ${u.name || 'this player'}? ${holder.name} goes back to character creation (no sheet is deleted).`))
      tryRun(() => api.editUser(u.id, { character_id: cid || null }))
  }
  const holderOf = (cid: string) => users.find((o) => o.character_id === cid)

  // + new: for a player with no sheet (or one still in character creation), a blank sheet straight into
  // the import dialog. It's only handed over once an import succeeds (then they skip character
  // creation); cancelling deletes it, so a player mid-creation isn't disturbed.
  const [importFor, setImportFor] = useState<{ user: User; sheet: Sheet } | null>(null)
  const imported = useRef(false)
  const sheetless = (u: User) => !u.character_id || !!characters.find((c) => c.id === u.character_id)?.draft
  const newSheet = (u: User) => tryRun(async () => {
    const sheet = await api.createCharacter({ kind: 'npc' }) // becomes their PC on assignment
    imported.current = false
    setImportFor({ user: u, sheet })
  })

  const fresh = (id: string, token: string) => {
    setIssued((t) => ({ ...t, [id]: token }))
    setShown((s) => ({ ...s, [id]: true }))
  }

  const create = (is_dm: boolean) => tryRun(async () => {
    const r = await api.createUser({ is_dm })
    fresh(r.user.id, r.token)
  })

  const masked = (u: User) => {
    const t = issued[u.id]
    if (t) return shown[u.id] ? t : `${t.slice(0, 4)}-••••-••••-${t.slice(-4)}`
    return `••••-••••-••••-${u.token_last4 ?? '••••'}`
  }

  return (
    <>
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <DoubleFrame
          className="crew-dialog"
          accent="var(--yellow)"
          title="CREW & ACCESS TOKENS"
          right={<button className="frame-close" onClick={onClose} aria-label="Close">✕</button>}
        >
          <div className="crew-body" role="dialog" aria-label="Crew and access tokens">
            <div className="crew-row crew-head"><span>HANDLE</span><span>SHEET</span><span>TOKEN</span><span>LAST SEEN</span><span /></div>
            {users.map((u) => (
              <div key={u.id} className={`crew-entry ${open === u.id ? 'open' : ''}`}>
                <div className="crew-row">
                  <span className="crew-handle">
                    {u.is_dm && <span className="crew-dm-mark" style={{ color: u.color }} title="DM">◆</span>}
                    <NameField u={u} onSave={(name) => run(() => api.editUser(u.id, { name }))} />
                  </span>
                  {u.is_dm ? <span className="crew-sheet muted">—</span> : (
                    <span className="crew-sheet-cell">
                    <select className="crew-sheet" value={u.character_id ?? ''} aria-label={`${u.name || 'This player'}'s sheet`}
                      title="their character: picking a sheet hands it to them (they skip character creation)"
                      onChange={(e) => assign(u, e.target.value)}>
                      <option value="">— no sheet —</option>
                      {characters.filter((c) => !c.draft || c.owner_id === u.id).map((c) => {
                        const holder = holderOf(c.id)
                        return (
                          <option key={c.id} value={c.id}>
                            {c.kind === 'npc' ? '[NPC] ' : ''}{c.handle || '(unnamed)'}{c.draft ? ' [draft]' : ''}
                            {holder && holder.id !== u.id ? ` · ${holder.name}'s` : ''}
                          </option>
                        )
                      })}
                    </select>
                    {sheetless(u) && (
                      <button className="btn-cyan crew-new-sheet" title={`a new sheet for ${u.name || 'this player'}, filled from a PDF or sheet JSON`}
                        aria-label={`New sheet for ${u.name || 'this player'} from an import`} onClick={() => newSheet(u)}>+ new ⇪</button>
                    )}
                    </span>
                  )}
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
                        tryRun(async () => fresh(u.id, (await api.reissueToken(u.id)).token))}>
                      re-issue
                    </button>
                    <button aria-label="More" aria-expanded={open === u.id} onClick={() => setOpen(open === u.id ? null : u.id)}>⋯</button>
                  </span>
                </div>
                {open === u.id && (
                  <div className="crew-more">
                    <ColorField u={u} onSave={(color) => run(() => api.editUser(u.id, { color }))} />
                    <label>
                      <input type="checkbox" checked={u.is_dm} disabled={u.id === me.id}
                        onChange={(e) => tryRun(() => api.editUser(u.id, { is_dm: e.target.checked }))} /> DM
                    </label>
                    {u.id !== me.id && (
                      <button className="btn-danger" onClick={() => confirm(`Delete ${u.name || 'this user'}? Their sheet stays.`) && tryRun(() => api.deleteUser(u.id))}>
                        delete user
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
            <p className="hint crew-note">
              Click a handle to rename; ⋯ has their colour, DM rights and delete. Picking a sheet makes it that player's character: they skip character
              creation, and an NPC sheet becomes a PC. Re-issuing kills the old token immediately. The player keeps their handle, colour and sheet — tokens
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
    {importFor && (
      <ImportDialog sheet={importFor.sheet} title={`NEW SHEET FOR ${(importFor.user.name || 'this player').toUpperCase()}`}
        onDone={(s) => {
          imported.current = true
          tryRun(() => api.editUser(importFor.user.id, { character_id: s.id }))
        }}
        onClose={() => {
          if (!imported.current) tryRun(() => api.deleteCharacter(importFor.sheet.id))
          setImportFor(null)
        }} />
    )}
    </>
  )
}
