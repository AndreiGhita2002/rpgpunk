import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../api'
import type { Rules, Sheet, SheetEdit, User } from '../../types'
import { SegBar, timeHM } from '../../theme/primitives'
import { TOKEN_MIME } from '../Board'
import { type Commit, Field, FlagContext, num, Stepper, usePending } from './fields'
import { BioTab, CyberTab, type Ctx, GearTab, NotesTab, PortraitInput, type RollRequest, StatsTab } from './tabs'

export type { RollRequest } from './tabs'

const TABS = ['STATS', 'CYBER', 'GEAR', 'BIO', 'NOTES'] as const
export type Tab = (typeof TABS)[number]

/** Which tab a sheet path lives on (for the "needs a look" dots); null = the header. */
export function tabOf(path: string): Tab | null {
  const top = path.split('.')[0]
  if (['stats', 'skills', 'multi_skills', 'luck_current', 'critical_injuries', 'addictions', 'death_save_penalty'].includes(top)) return 'STATS'
  if (['cyberware', 'deck'].includes(top)) return 'CYBER'
  if (['weapons', 'armor', 'gear', 'cash', 'ammunition', 'fashion', 'housing', 'rent', 'lifestyle'].includes(top)) return 'GEAR'
  if (['lifepath', 'people', 'role_lifepath', 'aliases', 'backstory'].includes(top)) return 'BIO'
  if (['notes', 'reputation', 'reputation_events', 'improvement_points', 'leads', 'extra', 'dm_notes'].includes(top)) return 'NOTES'
  return null
}

/** Everything the sheet tabs need to read and edit a sheet; shared by SheetPanel and the wizard. */
export function useSheetCtx({ sheet, rules, users, isDm, ed, onChange, onRoll, onAttack, flagged, setError }: {
  sheet: Sheet
  rules: Rules
  users: User[]
  isDm: boolean
  ed: boolean
  onChange: (s: Sheet) => void
  onRoll?: (r: RollRequest) => void
  onAttack?: (weaponIndex: number) => void
  flagged: Set<string>
  setError: (e: string) => void
}) {
  const commit: Commit = useCallback(async (changes) => {
    setError('')
    try {
      onChange(await api.editCharacter(sheet.id, changes))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [sheet.id, onChange, setError])
  const pending = usePending(commit)
  const owner = users.find((u) => u.id === sheet.owner_id)
  const color = sheet.kind === 'npc' ? 'var(--magenta)' : owner?.color ?? 'var(--pink)'
  const playerName = sheet.kind === 'npc' ? 'NPC' : owner?.name ?? ''
  const ctx: Ctx = { sheet, rules, ed, canEdit: !!sheet.can_edit, isDm, commit, pending, roll: onRoll, attack: onAttack, color, playerName, flagged }
  return ctx
}

const NO_FLAGS = new Set<string>()

function fmt(v: unknown) {
  if (v == null || v === '') return '∅'
  if (typeof v === 'object') return Array.isArray(v) ? `[${v.length}]` : '{…}'
  const s = String(v)
  return s.length > 24 ? `${s.slice(0, 23)}…` : s
}

function describe(e: SheetEdit) {
  if (e.source === 'pdf') return 'imported PDF'
  if (e.source === 'attack') return `⌖ ${e.changes.map((c) => `${c.path.replace(/^hp_current$/, 'HP').replace(/^weapons\.\d+\.ammo$/, 'ammo').replace(/^armor\.(\w+)\.sp_current$/, '$1 SP')} ${fmt(c.old)}→${fmt(c.new)}`).join(' · ')}`
  const first = e.changes[0]
  if (!first) return '—'
  const field = first.path.replace(/^stats\./, '').replace(/^hp_current$/, 'HP').replace(/^humanity\.current$/, 'HUM')
  const more = e.changes.length > 1 ? ` +${e.changes.length - 1}` : ''
  return `${e.source === 'undo' ? '⟲ ' : ''}${field} ${fmt(first.old)}→${fmt(first.new)}${more}`
}

/**
 * The character sheet (SheetPanel in the design canvas): read-only by default, ✎ EDIT turns
 * on edit controls for this viewer only. Every change is one PATCH and one edit-log row.
 */
export default function SheetPanel({ sheet, rules, users, isDm, onChange, onRoll, onAttack, onDelete, forceEdit, flagged }: {
  sheet: Sheet
  rules: Rules
  users: User[]
  isDm: boolean
  onChange: (s: Sheet) => void
  onRoll?: (r: RollRequest) => void
  /** SHOOT / STRIKE / THROW: pick a target on the board for this weapon row */
  onAttack?: (weaponIndex: number) => void
  /** shown as a delete button in edit mode */
  onDelete?: () => void
  /** always in edit mode (character creation) */
  forceEdit?: boolean
  flagged?: Set<string>
}) {
  const canEdit = !!sheet.can_edit
  const [editing, setEditing] = useState(false)
  const ed = canEdit && (editing || !!forceEdit)
  const [tab, setTab] = useState<Tab>('STATS')
  const [error, setError] = useState('')
  const [edits, setEdits] = useState<SheetEdit[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const reviewKey = (sheet.review ?? []).join('|')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const flags = useMemo(() => flagged ?? (canEdit && sheet.review?.length ? new Set(sheet.review) : NO_FLAGS), [flagged, canEdit, reviewKey])
  const ctx = useSheetCtx({ sheet, rules, users, isDm, ed, onChange, onRoll, onAttack, flagged: flags, setError })
  const { commit, pending, color, playerName } = ctx

  // the edit log (only for people who can edit this sheet)
  useEffect(() => {
    if (!canEdit) return
    api.history(sheet.id).then(setEdits).catch(() => setEdits([]))
  }, [sheet.id, sheet.updated_at, canEdit])

  const undo = async (id: string) => {
    setError('')
    try {
      onChange(await api.undo(sheet.id, id))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const clearReview = async () => {
    setError('')
    try {
      onChange(await api.clearReview(sheet.id))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const d = sheet.derived
  const hp = pending.value('hp_current', num(sheet.hp_current))
  const hum = pending.value('humanity.current', num(sheet.humanity?.current))
  const humMax = num(sheet.humanity?.max) || d.humanity_from_emp
  const sp = rules.armor_locations
    .filter((l) => sheet.armor?.[l]?.name || num(sheet.armor?.[l]?.sp))
    .map((l) => `${l} ${num(sheet.armor[l].sp_current ?? sheet.armor[l].sp)}`)
  const hpNote = hp <= 0 ? 'MORTALLY WOUNDED' : hp < d.seriously_wounded_threshold ? 'SERIOUSLY WOUNDED' : `seriously wounded < ${d.seriously_wounded_threshold}`
  const hpBad = hp < d.seriously_wounded_threshold

  const setRole = (role: string) => {
    const ability = rules.roles.find((r) => r.name === role)?.ability ?? ''
    commit([{ path: 'role', value: role }, { path: 'role_ability', value: ability }])
  }

  const last = edits[0]
  const flaggedTabs = new Set([...flags].map(tabOf))

  return (
    <FlagContext.Provider value={flags}>
    <div className={`sheet-panel sheet-${sheet.kind} ${ed ? 'sheet-editing' : ''}`} data-character-id={sheet.id}>
      <div className="sp-head">
        <div className="sp-portrait" style={{ borderColor: color, color }}>
          {sheet.image ? <img src={sheet.image} alt="" /> : '[ IMG ]'}
        </div>
        <div className="sp-ident">
          {ed ? <Field path="handle" sheet={sheet} commit={commit} placeholder="handle" className="sp-name-input" />
            : <div className="sp-name" style={{ color }}>{sheet.handle || '(unnamed)'}</div>}
          {ed ? (
            <div className="sp-ident-edit">
              <select value={sheet.role} aria-label="Role" onChange={(e) => setRole(e.target.value)}>
                <option value="">— role —</option>
                {rules.roles.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
                {sheet.role && !rules.roles.some((r) => r.name === sheet.role) && <option value={sheet.role}>{sheet.role}</option>}
              </select>
              <label>rank <Field path="role_ability_rank" sheet={sheet} commit={commit} type="number" className="tiny" /></label>
              <PortraitInput sheet={sheet} commit={commit} />
            </div>
          ) : (
            <div className="sp-sub">
              {(sheet.role || 'no role').toUpperCase()} · RANK {num(sheet.role_ability_rank)}{playerName && <> · <span className="sp-player">{playerName}</span></>}
            </div>
          )}
        </div>
        {canEdit && !forceEdit && (
          <button className={`sp-edit ${ed ? 'on' : ''}`} aria-pressed={ed} onClick={() => setEditing((x) => !x)}>
            {ed ? '✓ DONE' : '✎ EDIT'}
          </button>
        )}
        {ed && !forceEdit && onDelete && (
          <button className="sp-delete btn-danger" onClick={onDelete}>delete</button>
        )}
        {isDm && !sheet.draft && (
          // Drops a map token for this sheet (portrait + health bar); the dock still places the full sheet card.
          <button className="sp-drag" draggable aria-label="Drag a token of this character onto the board"
            title="Drag onto the board as a token"
            onDragStart={(e) => {
              e.dataTransfer.setData(TOKEN_MIME, JSON.stringify({ kind: 'sheet', character_id: sheet.id }))
              e.dataTransfer.effectAllowed = 'copy'
            }}>⇲</button>
        )}
      </div>

      <div className="sp-vitals">
        <div className={`vital vital-hp${flags.has('hp_current') ? ' flagged' : ''}`}>
          <div className="vital-top">
            <span>HP</span>
            <span className="vital-num">
              {ed ? <Field path="hp_current" sheet={sheet} commit={commit} type="number" className="vital-input" label="HP" />
                : <b>{hp}</b>} / {d.hp_max}
            </span>
          </div>
          <SegBar value={hp} max={d.hp_max} color="var(--magenta)" />
          <div className={`vital-note ${hpBad ? 'bad' : 'warn'}`}>{hpNote}</div>
        </div>
        <div className={`vital vital-hum${flags.has('humanity.max') || flags.has('humanity.current') ? ' flagged' : ''}`}>
          <div className="vital-top">
            <span>HUMANITY</span>
            <span className="vital-num">
              {ed && <Stepper path="humanity.current" current={num(sheet.humanity?.current)} pending={pending} label="Humanity" max={humMax} className="vital-step" />}
              <b>{hum}</b> / {humMax}
            </span>
          </div>
          <SegBar value={hum} max={humMax} color="var(--green)" />
          <div className="vital-note muted">{sp.length ? `SP ${sp.join(' · ')} · ` : ''}death {d.death_save}</div>
        </div>
      </div>

      {flags.size > 0 && !flagged && (
        <div className="sp-review" role="status">
          <span>⚠ {flags.size} value{flags.size === 1 ? '' : 's'} from the PDF need{flags.size === 1 ? 's' : ''} a look — outlined in yellow{ed ? '' : ' in edit mode'}</span>
          <span className="sp-review-actions">
            {!ed && <button onClick={() => setEditing(true)}>✎ CHECK</button>}
            <button onClick={clearReview}>✓ LOOKS RIGHT</button>
          </span>
        </div>
      )}

      <nav className="sp-tabs" aria-label="Sheet sections">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? 'active' : ''} aria-current={tab === t} onClick={() => setTab(t)}>
            {t}{flaggedTabs.has(t) && <span className="tab-flag" aria-label="(has values to check)"> •</span>}
          </button>
        ))}
      </nav>

      {error && <div className="alert alert-error sp-error">✕ {error}</div>}

      <div className={`sp-body sp-tab-${tab.toLowerCase()}`}>
        {tab === 'STATS' && <StatsTab {...ctx} />}
        {tab === 'CYBER' && <CyberTab {...ctx} />}
        {tab === 'GEAR' && <GearTab {...ctx} />}
        {tab === 'BIO' && <BioTab {...ctx} />}
        {tab === 'NOTES' && <NotesTab {...ctx} />}
      </div>

      {canEdit && (ed || historyOpen ? (
        <div className="sp-editlog">
          <div className="sp-editlog-head">
            <span>EDIT LOG{playerName ? ` · ${playerName}` : ''}</span>
            {!ed && <button className="link-btn" onClick={() => setHistoryOpen(false)}>close ✕</button>}
          </div>
          {edits.slice(0, 30).map((e) => (
            <div key={e.id} className={`editlog-row ${e.undone ? 'undone' : ''}`}>
              <span className="log-time">{timeHM(e.ts)}</span>
              <span className="editlog-text">{e.user_name} · {describe(e)}</span>
              {!e.undone && <button aria-label="Undo this edit" title="undo" onClick={() => undo(e.id)}>⟲</button>}
            </div>
          ))}
          {!edits.length && <span className="hint">no edits yet — use − / + to change a value, ✓ DONE to go back to reading</span>}
        </div>
      ) : (
        <div className="sp-footer">
          <span>last edit · {last ? `${last.user_name} · ${describe(last)} · ${timeHM(last.ts)}` : 'none'}</span>
          <button onClick={() => setHistoryOpen(true)}>⟲ history</button>
        </div>
      ))}
    </div>
    </FlagContext.Provider>
  )
}
