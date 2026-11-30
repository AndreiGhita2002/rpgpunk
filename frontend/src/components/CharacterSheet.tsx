import { useEffect, useState } from 'react'
import { api, type Change } from '../api'
import type { Rules, Sheet, SheetEdit } from '../types'

// The character sheet, modelled on the official RTG fillable sheet (3 pages: core, lifepath,
// cyberware) plus an edit-history tab. Every input commits its own dot-path on blur/Enter.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getPath(obj: any, path: string): any {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

type Commit = (changes: Change[]) => void

interface FieldProps {
  path: string
  sheet: Sheet
  editable: boolean
  commit: Commit
  type?: 'text' | 'number' | 'textarea'
  className?: string
  placeholder?: string
}

function Field({ path, sheet, editable, commit, type = 'text', className, placeholder }: FieldProps) {
  const value = getPath(sheet, path)
  const shown = value ?? ''
  const [draft, setDraft] = useState<string>(String(shown))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setDraft(String(shown))
  }, [shown, focused])

  const save = () => {
    setFocused(false)
    const next = type === 'number' ? (draft.trim() === '' ? 0 : parseInt(draft, 10) || 0) : draft
    if (next !== value) commit([{ path, value: next }])
  }

  const cls = `field field-${type} ${className ?? ''}`
  if (!editable) return <span className={`${cls} field-readonly`} data-path={path}>{String(shown)}</span>

  const common = {
    className: cls,
    value: draft,
    placeholder,
    'data-path': path,
    onFocus: () => setFocused(true),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: save,
  }
  if (type === 'textarea') return <textarea {...common} rows={3} />
  return (
    <input
      {...common}
      type={type === 'number' ? 'number' : 'text'}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

function Checkbox({ path, sheet, editable, commit }: Omit<FieldProps, 'type'>) {
  const checked = !!getPath(sheet, path)
  return (
    <input
      type="checkbox"
      className="field field-checkbox"
      checked={checked}
      disabled={!editable}
      onChange={(e) => commit([{ path, value: e.target.checked }])}
    />
  )
}

type Tab = 'core' | 'lifepath' | 'cyberware' | 'history'

export interface RollRequest {
  skill?: string
  multi_skill?: { key: string; index: number }
  stat?: string
}

export default function CharacterSheet({ sheet, rules, onChange, onRoll, editable: editableProp }: {
  sheet: Sheet
  rules: Rules
  onChange: (s: Sheet) => void
  /** If given, roll buttons appear next to stats and skills. */
  onRoll?: (r: RollRequest) => void
  editable?: boolean
}) {
  const editable = editableProp ?? sheet.can_edit ?? true
  const [tab, setTab] = useState<Tab>('core')
  const [error, setError] = useState('')

  const commit: Commit = async (changes) => {
    setError('')
    try {
      onChange({ ...(await api.editCharacter(sheet.id, changes)), can_edit: sheet.can_edit })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const undo = async () => {
    try {
      onChange({ ...(await api.undo(sheet.id)), can_edit: sheet.can_edit })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const f = { sheet, editable, commit }

  return (
    <div className={`character-sheet sheet-${sheet.kind}`} data-character-id={sheet.id}>
      <nav className="sheet-tabs">
        {(['core', 'lifepath', 'cyberware'] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>
        ))}
        {editable && <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>history</button>}
        {editable && <button onClick={undo} title="undo last edit">undo</button>}
      </nav>
      {error && <p className="error">{error}</p>}
      {tab === 'core' && <CorePage {...f} rules={rules} onRoll={onRoll} />}
      {tab === 'lifepath' && <LifepathPage {...f} rules={rules} />}
      {tab === 'cyberware' && <CyberwarePage {...f} rules={rules} />}
      {tab === 'history' && <HistoryPage sheet={sheet} onChange={onChange} />}
    </div>
  )
}

interface PageProps {
  sheet: Sheet
  editable: boolean
  commit: Commit
  rules: Rules
}

function PortraitUpload({ sheet, editable, commit }: Omit<PageProps, 'rules'>) {
  const upload = async (file: File) => {
    const r = await api.upload(file, `${sheet.handle || 'portrait'}`)
    commit([{ path: 'image', value: r.url }])
  }
  return (
    <div className="portrait">
      {sheet.image ? <img src={sheet.image} alt="portrait" /> : <div className="portrait-empty">no image</div>}
      {editable && (
        <input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      )}
    </div>
  )
}

function CorePage({ sheet, editable, commit, rules, onRoll }: PageProps & { onRoll?: (r: RollRequest) => void }) {
  const f = { sheet, editable, commit }
  const d = sheet.derived
  const roleInfo = rules.roles.find((r) => r.name === sheet.role)

  const setRole = (role: string) => {
    const ability = rules.roles.find((r) => r.name === role)?.ability ?? ''
    commit([{ path: 'role', value: role }, { path: 'role_ability', value: ability }])
  }

  const RollBtn = ({ req }: { req: RollRequest }) =>
    onRoll ? <button className="roll-btn" onClick={() => onRoll(req)} title="roll 1d10 + base">⚄</button> : null

  return (
    <div className="sheet-page sheet-page-core">
      <section className="sheet-identity">
        <PortraitUpload {...f} />
        <label>handle <Field path="handle" {...f} /></label>
        <label>
          role
          {editable ? (
            <select value={sheet.role} onChange={(e) => setRole(e.target.value)}>
              <option value="">—</option>
              {rules.roles.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
              {sheet.role && !roleInfo && <option value={sheet.role}>{sheet.role}</option>}
            </select>
          ) : <span className="field-readonly">{sheet.role}</span>}
        </label>
        <label>role ability <Field path="role_ability" {...f} /></label>
        <label>rank <Field path="role_ability_rank" type="number" {...f} /></label>
        <label className="notes">notes <Field path="notes" type="textarea" {...f} /></label>
      </section>

      <section className="sheet-stats">
        <h3>stats</h3>
        {rules.stats.map((s) => (
          <div key={s} className={`stat stat-${s}`}>
            <span className="stat-name">{s}</span>
            {s === 'LUCK' ? (
              <><Field path="luck_current" type="number" {...f} /> / <Field path="stats.LUCK" type="number" {...f} /></>
            ) : s === 'EMP' ? (
              <><span className="derived">{d.emp_current}</span> / <Field path="stats.EMP" type="number" {...f} /></>
            ) : (
              <Field path={`stats.${s}`} type="number" {...f} />
            )}
            {s !== 'MOVE' && s !== 'LUCK' && <RollBtn req={{ stat: s }} />}
          </div>
        ))}
      </section>

      <section className="sheet-vitals">
        <h3>vitals</h3>
        <div className="vital">
          hit points <Field path="hp_current" type="number" {...f} /> / <span className="derived">{d.hp_max}</span>
        </div>
        <div className={`vital ${d.is_seriously_wounded ? 'warn' : ''}`}>
          seriously wounded at &lt; <span className="derived">{d.seriously_wounded_threshold}</span>
          {d.is_seriously_wounded && <strong> — SERIOUSLY WOUNDED (-2 to all actions)</strong>}
          {d.is_mortally_wounded && <strong> — MORTALLY WOUNDED</strong>}
        </div>
        <div className="vital">
          death save <span className="derived">{d.death_save}</span> (penalty <Field path="death_save_penalty" type="number" {...f} />)
        </div>
        <div className="vital">
          humanity <Field path="humanity.current" type="number" {...f} /> / <Field path="humanity.max" type="number" {...f} />
          <span className="hint"> (EMP × 10 = {d.humanity_from_emp})</span>
        </div>
        <label>critical injuries <Field path="critical_injuries" type="textarea" {...f} /></label>
        <label>addictions <Field path="addictions" type="textarea" {...f} /></label>
      </section>

      <section className="sheet-skills">
        <h3>skills</h3>
        {rules.skill_categories.map((cat) => (
          <table key={cat} className="skill-table">
            <thead>
              <tr><th>{cat} skills</th><th>lvl</th><th>stat</th><th>base</th><th /></tr>
            </thead>
            <tbody>
              {rules.skills.filter((s) => s.category === cat).map((s) => (
                <tr key={s.key} className={s.basic ? 'skill-basic' : ''}>
                  <td>{s.name}{s.x2 && ' (x2)'} <span className="skill-stat">({s.stat})</span></td>
                  <td><Field path={`skills.${s.key}`} type="number" {...f} /></td>
                  <td className="derived">{s.stat === 'EMP' ? d.emp_current : sheet.stats[s.stat]}</td>
                  <td className="derived">{d.skill_base[s.key]}</td>
                  <td><RollBtn req={{ skill: s.key }} /></td>
                </tr>
              ))}
              {rules.multi_skills.filter((m) => m.category === cat).map((m) => (
                <MultiSkillRows key={m.key} ms={m} {...f} RollBtn={RollBtn} />
              ))}
            </tbody>
          </table>
        ))}
      </section>

      <section className="sheet-armor">
        <h3>armor</h3>
        <table>
          <thead><tr><th /><th>name</th><th>SP</th><th>penalty</th></tr></thead>
          <tbody>
            {rules.armor_locations.map((loc) => (
              <tr key={loc}>
                <td>{loc}</td>
                <td><Field path={`armor.${loc}.name`} {...f} /></td>
                <td><Field path={`armor.${loc}.sp`} type="number" {...f} /></td>
                <td><Field path={`armor.${loc}.penalty`} type="number" {...f} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">armor penalty {d.armor_penalty} applies to REF, DEX &amp; MOVE</p>
      </section>

      <section className="sheet-weapons">
        <h3>weapons</h3>
        <table>
          <thead><tr><th>weapon</th><th>dmg</th><th>ammo</th><th>ROF</th><th>notes</th></tr></thead>
          <tbody>
            {(sheet.weapons as unknown[]).map((_, i) => (
              <tr key={i}>
                {['name', 'dmg', 'ammo', 'rof', 'notes'].map((k) => (
                  <td key={k}><Field path={`weapons.${i}.${k}`} {...f} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {editable && (
          <button onClick={() => commit([{ path: `weapons.${sheet.weapons.length}`, value: { name: '', dmg: '', ammo: '', rof: '', notes: '' } }])}>
            + weapon
          </button>
        )}
      </section>
    </div>
  )
}

function MultiSkillRows({ ms, sheet, editable, commit, RollBtn }: {
  ms: Rules['multi_skills'][number]
  sheet: Sheet
  editable: boolean
  commit: Commit
  RollBtn: (p: { req: RollRequest }) => React.ReactNode
}) {
  const f = { sheet, editable, commit }
  const entries: { name: string; level: number }[] = sheet.multi_skills?.[ms.key] ?? []
  return (
    <>
      {entries.map((_, i) => (
        <tr key={`${ms.key}-${i}`} className="skill-multi">
          <td>{ms.name}: <Field path={`multi_skills.${ms.key}.${i}.name`} {...f} placeholder="specialisation" /></td>
          <td><Field path={`multi_skills.${ms.key}.${i}.level`} type="number" {...f} /></td>
          <td className="derived">{sheet.stats[ms.stat]}</td>
          <td className="derived">{sheet.derived.multi_skill_base[ms.key]?.[i]}</td>
          <td>
            <RollBtn req={{ multi_skill: { key: ms.key, index: i } }} />
            {editable && (
              <button className="remove-btn" onClick={() => commit([{ path: `multi_skills.${ms.key}.${i}`, delete: true }])}>×</button>
            )}
          </td>
        </tr>
      ))}
      {editable && (
        <tr>
          <td colSpan={5}>
            <button onClick={() => commit([{ path: `multi_skills.${ms.key}.${entries.length}`, value: { name: '', level: 0 } }])}>
              + {ms.name}
            </button>
          </td>
        </tr>
      )}
    </>
  )
}

function LifepathPage({ sheet, editable, commit, rules }: PageProps) {
  const f = { sheet, editable, commit }
  return (
    <div className="sheet-page sheet-page-lifepath">
      <section className="sheet-meta">
        <label>aliases <Field path="aliases" {...f} /></label>
        <label>improvement points <Field path="improvement_points.current" type="number" {...f} /> / <Field path="improvement_points.total" type="number" {...f} /></label>
        <label>reputation <Field path="reputation" type="number" {...f} /></label>
        <label>reputation events <Field path="reputation_events" type="textarea" {...f} /></label>
      </section>

      <section className="sheet-lifepath">
        <h3>lifepath</h3>
        {rules.lifepath_fields.map((lf) => (
          <label key={lf.key}>{lf.name} <Field path={`lifepath.${lf.key}`} type="textarea" {...f} /></label>
        ))}
        <h4>friends</h4>
        {(sheet.friends as string[]).map((_, i) => <Field key={i} path={`friends.${i}`} {...f} />)}
        <h4>tragic love affairs</h4>
        {(sheet.love_affairs as string[]).map((_, i) => <Field key={i} path={`love_affairs.${i}`} {...f} />)}
        <h4>enemies</h4>
        <table>
          <thead><tr><th>who?</th><th>what caused it?</th><th>what can they throw at you?</th><th>what's gonna happen?</th></tr></thead>
          <tbody>
            {(sheet.enemies as unknown[]).map((_, i) => (
              <tr key={i}>
                {['who', 'cause', 'throw_at_you', 'whats_gonna_happen'].map((k) => (
                  <td key={k}><Field path={`enemies.${i}.${k}`} {...f} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="sheet-gear">
        <h3>gear</h3>
        <table>
          <thead><tr><th>gear</th><th>notes</th></tr></thead>
          <tbody>
            {(sheet.gear as unknown[]).map((_, i) => (
              <tr key={i}>
                <td><Field path={`gear.${i}.name`} {...f} /></td>
                <td><Field path={`gear.${i}.notes`} {...f} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {editable && <button onClick={() => commit([{ path: `gear.${sheet.gear.length}`, value: { name: '', notes: '' } }])}>+ gear</button>}
        <label>ammunition <Field path="ammunition" {...f} /></label>
        <label>cash <Field path="cash" {...f} /></label>
      </section>

      <section className="sheet-living">
        <label>fashion <Field path="fashion" type="textarea" {...f} /></label>
        <label>housing <Field path="housing" {...f} /></label>
        <label>rent <Field path="rent" {...f} /></label>
        <label>lifestyle <Field path="lifestyle" {...f} /></label>
        <label>role specific lifepath <Field path="role_lifepath" type="textarea" {...f} /></label>
      </section>
    </div>
  )
}

function CyberwarePage({ sheet, editable, commit, rules }: PageProps) {
  const f = { sheet, editable, commit }
  return (
    <div className="sheet-page sheet-page-cyberware">
      {rules.cyberware_sections.map((sec) => {
        const slots: unknown[] = sheet.cyberware?.[sec.key]?.slots ?? []
        return (
          <section key={sec.key} className={`cyberware-section cyberware-${sec.key}`}>
            <h3>
              {sec.name} {sec.foundational && <Checkbox path={`cyberware.${sec.key}.installed`} {...f} />}
            </h3>
            <table>
              <thead><tr><th>{sec.foundational ? 'option' : 'cyberware'}</th><th>data</th></tr></thead>
              <tbody>
                {slots.map((_, i) => (
                  <tr key={i}>
                    <td><Field path={`cyberware.${sec.key}.slots.${i}.name`} {...f} /></td>
                    <td><Field path={`cyberware.${sec.key}.slots.${i}.data`} {...f} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {editable && (
              <button onClick={() => commit([{ path: `cyberware.${sec.key}.slots.${slots.length}`, value: { name: '', data: '' } }])}>
                + slot
              </button>
            )}
          </section>
        )
      })}
    </div>
  )
}

function HistoryPage({ sheet, onChange }: { sheet: Sheet; onChange: (s: Sheet) => void }) {
  const [edits, setEdits] = useState<SheetEdit[]>([])
  const [error, setError] = useState('')
  const load = () => api.history(sheet.id).then(setEdits).catch((e) => setError(e.message))
  // Reload whenever the sheet changes (new edits).
  useEffect(() => {
    load()
  }, [sheet.updated_at]) // eslint-disable-line react-hooks/exhaustive-deps

  const undo = async (id: string) => {
    try {
      onChange({ ...(await api.undo(sheet.id, id)), can_edit: sheet.can_edit })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const fmt = (v: unknown) => (typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''))

  return (
    <div className="sheet-page sheet-page-history">
      {error && <p className="error">{error}</p>}
      <ul className="edit-list">
        {edits.map((e) => (
          <li key={e.id} className={`edit edit-${e.source} ${e.undone ? 'edit-undone' : ''}`}>
            <span className="edit-meta">
              {new Date(e.ts * 1000).toLocaleString()} · {e.user_name} · {e.source}
              {e.undone && ' (undone)'}
            </span>
            {!e.undone && <button onClick={() => undo(e.id)}>undo</button>}
            <ul>
              {e.changes.slice(0, 8).map((c, i) => (
                <li key={i}><code>{c.path}</code>: {fmt(c.old).slice(0, 40)} → {fmt(c.new).slice(0, 40)}</li>
              ))}
              {e.changes.length > 8 && <li>… {e.changes.length - 8} more</li>}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  )
}
