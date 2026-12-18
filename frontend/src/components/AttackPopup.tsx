import { useState } from 'react'
import { api, type AimRequest } from '../api'
import type { AttackPreview } from '../types'

const pct = (p: number) => `${Math.round(p * 100)}%`
const skillName = (k: string) => k.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')

/**
 * An attack waiting to be confirmed: everyone sees the odds, only its shooter can change the
 * options (aimed shot / autofire) or confirm / cancel it.
 */
export default function AttackPopup({ preview: p, mine }: { preview: AttackPreview; mine: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const reaim = (opts: { aimed?: boolean; autofire?: boolean }) => {
    const target: AimRequest['target'] = p.target.element_id ? { element_id: p.target.element_id } : { cell: p.target.cell }
    run(() => api.aim({
      character_id: p.character_id, weapon: p.weapon_index, from_element: p.from_element, target,
      modifier: p.modifier, aimed: p.aimed, autofire: p.autofire, ...opts,
    }))
  }

  const verb = p.kind === 'melee' ? 'strikes at' : p.kind === 'thrown' ? 'throws at' : 'aims at'
  return (
    <div className={`attack-popup ${mine ? 'is-mine' : ''} ${p.can_fire ? '' : 'cannot-fire'}`} role="dialog"
      aria-label={`${p.handle} ${verb} ${p.target.name}`} style={{ '--shooter': p.user_color } as React.CSSProperties}
      onPointerDown={(e) => e.stopPropagation()}>
      <div className="ap-head">
        <span className="ap-who">{p.handle}</span> <span className="muted">{verb}</span> <span className="ap-target">{p.target.name}</span>
      </div>
      <div className="ap-weapon">
        {p.weapon} <span className="muted small">· {p.type_name}</span>
      </div>
      <div className="ap-grid">
        <span className="ap-k">distance</span><span>{p.squares} sq · {p.metres} m</span>
        <span className="ap-k">to hit</span>
        <span title="stat + skill, with any modifiers">{skillName(p.skill)} {p.base} + 1d10{p.seriously_wounded ? ' (−2 seriously wounded)' : ''}{p.aimed ? ' (−8 aimed)' : ''}</span>
        <span className="ap-k">against</span><span>{p.defence}</span>
        {p.damage && <><span className="ap-k">damage</span><span>{p.damage.expr} · {p.damage.min}–{p.damage.max}</span></>}
        {p.ammo.cost > 0 && <><span className="ap-k">ammo</span><span>{p.ammo.left} left · uses {p.ammo.cost}</span></>}
      </div>
      <div className="ap-chance">
        {p.can_fire ? <><span className="ap-pct">{pct(p.chance)}</span> <span className="muted">chance to hit</span></> : <span className="ap-reason">{p.reason}</span>}
      </div>
      {p.notes.length > 0 && <ul className="ap-notes">{p.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      {(p.allowed.aimed || p.allowed.autofire) && (
        <div className="ap-options">
          {p.allowed.aimed && (
            <label className={p.aimed ? 'on' : ''}>
              <input type="checkbox" checked={p.aimed} disabled={!mine || busy}
                onChange={(e) => reaim({ aimed: e.target.checked, autofire: e.target.checked ? false : p.autofire })} /> aimed shot (head, −8)
            </label>
          )}
          {p.allowed.autofire && (
            <label className={p.autofire ? 'on' : ''}>
              <input type="checkbox" checked={p.autofire} disabled={!mine || busy}
                onChange={(e) => reaim({ autofire: e.target.checked, aimed: e.target.checked ? false : p.aimed })} /> autofire (10 rounds)
            </label>
          )}
        </div>
      )}
      {error && <div className="ap-error">✕ {error}</div>}
      {mine ? (
        <div className="ap-actions">
          <button className="ap-cancel" disabled={busy} onClick={() => run(() => api.cancelAim())}>Cancel</button>
          <button className="ap-confirm" disabled={busy || !p.can_fire} onClick={() => run(() => api.confirmAttack())}>Confirm</button>
        </div>
      ) : (
        <div className="ap-waiting muted small">waiting for {p.user_name}…</div>
      )}
    </div>
  )
}
