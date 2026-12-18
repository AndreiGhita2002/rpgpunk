import { useEffect, useRef, useState } from 'react'
import { api, type Change } from '../../api'
import type { NpcInfo, Rules, Sheet, Threat, User } from '../../types'
import { SegBar } from '../../theme/primitives'
import { TOKEN_MIME } from '../Board'
import { AutoText, Field, num, Stepper, usePending } from '../sheet/fields'
import { type Ctx, PortraitInput, type RollRequest, WeaponList } from '../sheet/tabs'

export const THREAT_NAMES: Record<Threat, string> = { mook: 'MOOK', lieutenant: 'LIEUTENANT', miniboss: 'MINI-BOSS', boss: 'BOSS' }
const CARD_STATS = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'MOVE', 'BODY', 'EMP'] as const
const ROLL_STATS = new Set(['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'BODY', 'EMP'])

/** A number input that commits on blur / Enter (Field's number type can't be empty: initiative can). */
function NumInput({ value, onCommit, label, placeholder, className = '' }: {
  value: number | null
  onCommit: (v: number | null) => void
  label: string
  placeholder?: string
  className?: string
}) {
  const [draft, setDraft] = useState(value == null ? '' : String(value))
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setDraft(value == null ? '' : String(value))
  }, [value])
  const save = () => {
    focused.current = false
    const next = draft.trim() === '' ? null : parseInt(draft, 10)
    if (next !== null && !Number.isFinite(next)) return setDraft(value == null ? '' : String(value))
    if (next !== value) onCommit(next)
  }
  return (
    <input className={`field field-number ${className}`} type="number" aria-label={label} placeholder={placeholder} value={draft}
      onFocus={() => { focused.current = true }} onChange={(e) => setDraft(e.target.value)} onBlur={save}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
  )
}

/**
 * One NPC as a small card in the NPC list: at a glance its face, name, type, threat, initiative, HP,
 * armour and weapons (they work like a PC's); its stats and the skills it has fold away below.
 * ✎ turns the card into its editor (its owner and the DM).
 */
export default function NpcCard({ sheet, rules, users, isDm, focused, onChange, onRoll, onAttack, onDeleted }: {
  sheet: Sheet
  rules: Rules
  users: User[]
  isDm: boolean
  /** opened from the board or the tray: scroll to it and unfold it */
  focused: boolean
  onChange: (s: Sheet) => void
  onRoll: (s: Sheet, r: RollRequest | { other: true }) => void
  onAttack: (s: Sheet, weaponIndex: number) => void
  onDeleted: (id: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState(focused)
  const [error, setError] = useState('')
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!focused) return
    setOpen(true)
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [focused])

  const commit = async (changes: Change[]) => {
    setError('')
    try {
      onChange(await api.editCharacter(sheet.id, changes))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const pending = usePending(commit)
  const npc: NpcInfo = sheet.npc ?? { type: '', threat: 'mook', template_id: null, active: true, initiative: null, hp_max: null, skills: [], other: 0 }
  const d = sheet.derived
  const canEdit = !!sheet.can_edit
  const ed = editing && canEdit
  const owner = users.find((u) => u.id === sheet.owner_id)
  const color = owner?.color ?? 'var(--magenta)'
  const ctx: Ctx = {
    sheet, rules, ed, canEdit, isDm, commit, pending, color, playerName: owner?.name ?? 'NPC',
    roll: (r) => onRoll(sheet, r), attack: (i) => onAttack(sheet, i),
  }

  const hp = pending.value('hp_current', num(sheet.hp_current))
  const hpState = hp <= 0 ? 'hp-down' : hp < d.seriously_wounded_threshold ? 'hp-hurt' : 'hp-ok'
  const armor = (loc: string) => sheet.armor?.[loc] ?? {}
  const sp = (loc: string) => num(armor(loc).sp_current ?? armor(loc).sp)
  const skillName = (k: string) => rules.skills.find((s) => s.key === k)?.name ?? k
  const multi = rules.multi_skills.flatMap((ms) => ((sheet.multi_skills?.[ms.key] ?? []) as { name: string; level: number }[])
    .map((e, i) => ({ ms, e, i, base: d.multi_skill_base[ms.key]?.[i] ?? 0 }))
    .filter(({ e }) => e?.name))
  const roleAbility = sheet.role_ability && num(sheet.role_ability_rank) > 0 ? `${sheet.role_ability} ${num(sheet.role_ability_rank)}` : ''

  return (
    <article ref={ref} className={`npc-card ${npc.active ? '' : 'is-retired'} ${focused ? 'is-focused' : ''} ${ed ? 'is-editing' : ''}`}
      style={{ '--npc': color } as React.CSSProperties} data-character-id={sheet.id}>
      <header className="npc-head">
        <div className="npc-face" style={{ borderColor: color, color }}>
          {sheet.image ? <img src={sheet.image} alt="" /> : (sheet.handle || '?').charAt(0).toUpperCase()}
        </div>
        <div className="npc-ident">
          <div className="npc-name" style={{ color }}>{sheet.handle || '(unnamed)'}</div>
          <div className="npc-sub">
            {npc.type && npc.type !== sheet.handle && <span className="npc-type">{npc.type}</span>}
            <span className={`npc-threat threat-${npc.threat}`}>{THREAT_NAMES[npc.threat] ?? npc.threat}</span>
            {owner && <span className="npc-owner" style={{ color: owner.color }}>◈ {owner.name}</span>}
            {!npc.active && <span className="npc-retired-tag">RETIRED</span>}
          </div>
        </div>
        <div className="npc-init" title="initiative">
          <span>INIT</span>
          {ed ? <NumInput value={npc.initiative} label="Initiative" placeholder="—" className="tiny" onCommit={(v) => commit([{ path: 'npc.initiative', value: v }])} />
            : <b>{npc.initiative ?? '—'}</b>}
        </div>
        {isDm && (
          <button className="npc-drag" draggable aria-label={`Drag a token of ${sheet.handle} onto the board`} title="drag onto the board as a token"
            onDragStart={(e) => {
              e.dataTransfer.setData(TOKEN_MIME, JSON.stringify({ kind: 'sheet', character_id: sheet.id }))
              e.dataTransfer.effectAllowed = 'copy'
            }}>⇲</button>
        )}
        {ed && isDm && (
          <button className="npc-delete-btn btn-danger" aria-label={`Delete ${sheet.handle}`} title="delete this NPC and its tokens"
            onClick={async () => {
              if (!confirm(`Delete ${sheet.handle || 'this NPC'} permanently? Its tokens go too. (Retiring keeps it.)`)) return
              try {
                await api.deleteCharacter(sheet.id)
                onDeleted(sheet.id)
              } catch (e) {
                setError((e as Error).message)
              }
            }}>🗑</button>
        )}
        {canEdit && (
          <button className={`npc-edit-btn ${ed ? 'on' : ''}`} aria-pressed={ed} aria-label={ed ? `Done editing ${sheet.handle}` : `Edit ${sheet.handle}`}
            onClick={() => setEditing((x) => !x)}>{ed ? '✓' : '✎'}</button>
        )}
      </header>

      <div className="npc-vitals">
        <div className={`npc-hp ${hpState}`}>
          <span className="npc-vital-key">HP</span>
          <SegBar value={hp} max={d.hp_max} color="var(--magenta)" className="npc-hp-bar" />
          <span className="npc-vital-num"><b>{hp}</b>/{d.hp_max}</span>
          {canEdit && <Stepper path="hp_current" current={num(sheet.hp_current)} pending={pending} label={`${sheet.handle} HP`} min={-99} max={d.hp_max} className="npc-step" />}
        </div>
        <div className="npc-sp" title={armor('body').name || armor('head').name || 'armour'}>
          <span className="npc-vital-key">SP</span>
          <span>H <b>{sp('head')}</b>{num(armor('head').sp) !== sp('head') && <span className="muted">/{num(armor('head').sp)}</span>}</span>
          <span>B <b>{sp('body')}</b>{num(armor('body').sp) !== sp('body') && <span className="muted">/{num(armor('body').sp)}</span>}</span>
        </div>
        {hp < d.seriously_wounded_threshold && (
          <div className={`npc-wound ${hpState}`}>{hp <= 0 ? 'MORTALLY WOUNDED' : 'SERIOUSLY WOUNDED'}</div>
        )}
      </div>

      {error && <div className="alert alert-error">✕ {error}</div>}

      {ed ? <NpcEditor sheet={sheet} rules={rules} users={users} isDm={isDm} ctx={ctx} commit={commit} onChange={onChange} setError={setError} />
        : (
          <>
            <WeaponList {...ctx} title={false} compact />
            <details className="npc-more" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
              <summary>STATS & SKILLS</summary>
              <div className="npc-stats">
                {CARD_STATS.map((k) => {
                  const v = num(sheet.stats?.[k])
                  return ROLL_STATS.has(k)
                    ? <button key={k} className="npc-stat" title={`roll 1d10 + ${k}`} onClick={() => onRoll(sheet, { stat: k })}><span>{k}</span><b>{v}</b></button>
                    : <div key={k} className="npc-stat"><span>{k}</span><b>{v}</b></div>
                })}
              </div>
              {roleAbility && <div className="npc-role">{sheet.role ? `${sheet.role} · ` : ''}{roleAbility}</div>}
              <div className="npc-skills">
                {npc.skills.map((k) => (
                  <button key={k} className="npc-skill" title={`roll 1d10 + ${d.skill_base[k] ?? 0}`} onClick={() => onRoll(sheet, { skill: k })}>
                    {skillName(k)} <b>{d.skill_base[k] ?? 0}</b>
                  </button>
                ))}
                {multi.map(({ ms, e, i, base }) => (
                  <button key={`${ms.key}.${i}`} className="npc-skill" title={`roll 1d10 + ${base}`} onClick={() => onRoll(sheet, { multi_skill: { key: ms.key, index: i } })}>
                    {ms.name} ({e.name}) <b>{base}</b>
                  </button>
                ))}
                <button className="npc-skill npc-skill-other" title={`any other skill: 1d10 + ${num(npc.other)}`} onClick={() => onRoll(sheet, { other: true })}>
                  Other <b>{num(npc.other)}</b>
                </button>
              </div>
              <div className="npc-death muted small">death save {d.death_save} · seriously wounded below {d.seriously_wounded_threshold}</div>
              {sheet.notes && <div className="npc-notes">{sheet.notes}</div>}
            </details>
          </>
        )}
    </article>
  )
}

/** The card's edit mode: everything on it, plus (DM) who owns it, retiring it, and saving it as a template. */
function NpcEditor({ sheet, rules, users, isDm, ctx, commit, onChange, setError }: {
  sheet: Sheet
  rules: Rules
  users: User[]
  isDm: boolean
  ctx: Ctx
  commit: (c: Change[]) => Promise<void>
  onChange: (s: Sheet) => void
  setError: (e: string) => void
}) {
  const npc: NpcInfo = sheet.npc
  const d = sheet.derived
  const [saved, setSaved] = useState('')
  const statOf = (key: string) => rules.skills.find((s) => s.key === key)?.stat ?? 'INT'
  const statVal = (stat: string) => (stat === 'EMP' ? d.emp_current : num(sheet.stats?.[stat]))
  const spare = rules.skills.filter((s) => !npc.skills.includes(s.key))
  const players = users.filter((u) => !u.is_dm && u.name)
  const setSp = (loc: string, v: number | null) => commit([
    { path: `armor.${loc}.sp`, value: v ?? 0 }, { path: `armor.${loc}.sp_current`, value: v ?? 0 },
  ])
  const act = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="npc-editor">
      <div className="npc-edit-grid">
        <label>NAME <Field path="handle" sheet={sheet} commit={commit} placeholder="name" /></label>
        <label>TYPE <Field path="npc.type" sheet={sheet} commit={commit} placeholder="Bodyguard" /></label>
        <label>THREAT{' '}
          <select value={npc.threat} onChange={(e) => commit([{ path: 'npc.threat', value: e.target.value }])}>
            {(Object.keys(THREAT_NAMES) as Threat[]).map((t) => <option key={t} value={t}>{THREAT_NAMES[t]}</option>)}
          </select>
        </label>
        <label>HP <Field path="hp_current" sheet={sheet} commit={commit} type="number" className="tiny" />
          {' / '}<NumInput value={npc.hp_max} label="Max HP" placeholder={String(d.hp_max)} className="tiny"
            onCommit={(v) => commit([{ path: 'npc.hp_max', value: v }])} /></label>
        <label>ARMOUR <Field path="armor.body.name" sheet={sheet} commit={commit} placeholder="Kevlar" /></label>
        <label>SP head <NumInput value={num(sheet.armor?.head?.sp)} label="Head SP" className="tiny" onCommit={(v) => setSp('head', v)} />
          {' '}body <NumInput value={num(sheet.armor?.body?.sp)} label="Body SP" className="tiny" onCommit={(v) => setSp('body', v)} /></label>
        <label>ROLE ABILITY <Field path="role_ability" sheet={sheet} commit={commit} placeholder="—" />
          <Field path="role_ability_rank" sheet={sheet} commit={commit} type="number" className="tiny" label="Role ability rank" /></label>
        <PortraitInput sheet={sheet} commit={commit} />
      </div>

      <div className="npc-edit-stats">
        {CARD_STATS.map((k) => (
          <label key={k}>{k} <Field path={`stats.${k}`} sheet={sheet} commit={commit} type="number" className="tiny" /></label>
        ))}
      </div>

      <div className="npc-edit-skills">
        <div className="npc-edit-label">SKILLS <span className="muted small">(base = STAT + level)</span></div>
        {npc.skills.map((k) => {
          const stat = statOf(k)
          return (
            <div key={k} className="npc-edit-skill">
              <span>{rules.skills.find((s) => s.key === k)?.name ?? k}</span>
              <span className="muted small">{stat}</span>
              <NumInput value={d.skill_base[k] ?? 0} label={`${k} base`} className="tiny"
                onCommit={(v) => commit([{ path: `skills.${k}`, value: (v ?? 0) - statVal(stat) }])} />
              <button className="row-x" aria-label={`Remove ${k}`}
                onClick={() => commit([{ path: 'npc.skills', value: npc.skills.filter((x) => x !== k) }, { path: `skills.${k}`, value: 0 }])}>✕</button>
            </div>
          )
        })}
        {rules.multi_skills.map((ms) => ((sheet.multi_skills?.[ms.key] ?? []) as { name: string }[]).map((e, i) => e?.name ? (
          <div key={`${ms.key}.${i}`} className="npc-edit-skill">
            <span>{ms.name} (<Field path={`multi_skills.${ms.key}.${i}.name`} sheet={sheet} commit={commit} className="npc-multi-name" />)</span>
            <span className="muted small">{ms.stat}</span>
            <NumInput value={d.multi_skill_base[ms.key]?.[i] ?? 0} label={`${ms.name} ${e.name} base`} className="tiny"
              onCommit={(v) => commit([{ path: `multi_skills.${ms.key}.${i}.level`, value: (v ?? 0) - num(sheet.stats?.[ms.stat]) }])} />
            <button className="row-x" aria-label={`Remove ${ms.name} ${e.name}`}
              onClick={() => commit([{ path: `multi_skills.${ms.key}.${i}`, value: { name: '', level: 0 } }])}>✕</button>
          </div>
        ) : null))}
        <div className="npc-edit-skill npc-edit-add">
          <select value="" aria-label="Add a skill" onChange={(e) => {
            const v = e.target.value
            if (!v) return
            if (v.startsWith('multi:')) {
              const key = v.slice(6)
              const list = (sheet.multi_skills?.[key] ?? []) as { name: string }[]
              const free = list.findIndex((x) => !x?.name)
              const name = prompt(`${rules.multi_skills.find((m) => m.key === key)?.name} of what?`)
              if (name) commit([{ path: `multi_skills.${key}.${free < 0 ? list.length : free}`, value: { name, level: 0 } }])
            } else commit([{ path: 'npc.skills', value: [...npc.skills, v] }])
          }}>
            <option value="">+ skill…</option>
            {spare.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            {rules.multi_skills.map((m) => <option key={m.key} value={`multi:${m.key}`}>{m.name} (…)</option>)}
          </select>
          <label className="npc-edit-other">Other <Field path="npc.other" sheet={sheet} commit={commit} type="number" className="tiny" label="Other skill base" /></label>
        </div>
      </div>

      <WeaponList {...ctx} title="WEAPONS" hideEmpty />
      <AutoText path="notes" sheet={sheet} commit={commit} rows={3} label="Notes and gear" />

      {isDm && (
        <div className="npc-dm">
          <label>OWNER{' '}
            <select value={sheet.owner_id ?? ''} onChange={(e) => act(async () => onChange(await api.setNpcOwner(sheet.id, e.target.value || null)))}>
              <option value="">— the DM —</option>
              {players.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </label>
          <label className="npc-active">
            <input type="checkbox" checked={npc.active} onChange={(e) => commit([{ path: 'npc.active', value: e.target.checked }])} /> active
          </label>
          <button className="npc-save-template" onClick={() => {
            const name = prompt('Save as a template named', npc.type || sheet.handle)
            if (name) act(async () => { await api.saveNpcTemplate(sheet.id, name); setSaved(name) })
          }}>⧉ save as template</button>
          {saved && <span className="hint" role="status">saved “{saved}” to the NPC Box</span>}
        </div>
      )}
    </div>
  )
}
