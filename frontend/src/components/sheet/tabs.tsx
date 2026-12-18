import { useState } from 'react'
import { api } from '../../api'
import type { Rules, Sheet } from '../../types'
import { Pips, SectionRule } from '../../theme/primitives'
import { attackVerb } from '../../combat'
import { addRow, AutoText, type Commit, Field, num, type Pending, removeRow, Stepper } from './fields'

export interface RollRequest {
  skill?: string
  multi_skill?: { key: string; index: number }
  stat?: string
  /** plain dice (weapon damage) */
  dice?: { expr: string; label: string }
}

export interface Ctx {
  sheet: Sheet
  rules: Rules
  /** edit mode is on (and the viewer may edit) */
  ed: boolean
  canEdit: boolean
  isDm: boolean
  commit: Commit
  pending: Pending
  roll?: (r: RollRequest) => void
  /** SHOOT / STRIKE / THROW with weapon row i (pick a target on the board) */
  attack?: (weaponIndex: number) => void
  color: string
  playerName: string
  /** paths to outline (uncertain PDF import values) */
  flagged?: Set<string>
  /** STATS tab split in two (the hand-fill wizard shows stats and skills as separate steps) */
  part?: 'stats' | 'skills'
}

const flag = (c: Ctx, path: string) => (c.flagged?.has(path) ? ' flagged' : '')
const ROLL_STATS = new Set(['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'BODY', 'EMP'])
const DICE_RE = /^\s*\d*d\d+\s*([+-]\s*\d+)?\s*$/i

// ------------------------------------------------------------------------------------------ STATS

export function StatsTab(c: Ctx) {
  const { sheet, rules, ed, pending, roll } = c
  const d = sheet.derived
  const [showAll, setShowAll] = useState(false)
  const skills = rules.skills.filter((s) => showAll || ed || num(sheet.skills?.[s.key]) > 0)

  return (
    <>
      {c.part !== 'skills' && <div className="stat-grid">
        {rules.stats.map((k) => {
          const path = `stats.${k}`
          const v = pending.value(path, num(sheet.stats?.[k]))
          const shown = k === 'EMP' && d.emp_current !== v ? d.emp_current : v
          const rollable = ROLL_STATS.has(k) && !!roll
          const body = (
            <>
              <span className="stat-key">{k}</span>
              <span className="stat-val">{shown}</span>
              {k === 'EMP' && d.emp_current !== v && <span className="stat-sub">of {v}</span>}
              {k === 'LUCK' && <span className="stat-sub">pool {pending.value('luck_current', num(sheet.luck_current))}</span>}
            </>
          )
          return (
            <div key={k} className={`stat-wrap${flag(c, path)}`}>
              {rollable
                ? <button className={`stat-cell ${ed ? 'editing' : ''}`} title={`Roll 1d10 + ${k}`} onClick={() => roll!({ stat: k })}>{body}</button>
                : <div className={`stat-cell ${ed ? 'editing' : ''}`}>{body}</div>}
              {ed && <Stepper path={path} current={num(sheet.stats?.[k])} pending={pending} label={k} max={20} className="stat-stepper" />}
              {ed && k === 'LUCK' && (
                <Stepper path="luck_current" current={num(sheet.luck_current)} pending={pending} label="luck pool" max={20} className="stat-stepper" />
              )}
            </div>
          )
        })}
      </div>}
      {roll && c.part !== 'skills' && <div className="hint">tap a stat, skill or weapon to roll 1d10 + it</div>}

      {c.part !== 'stats' && <div>
        <SectionRule title="SKILLS" right={!ed && (
          <button className="link-btn" onClick={() => setShowAll((x) => !x)}>
            {skills.length} of {rules.skills.length} · {showAll ? 'only mine ▴' : 'show all ▾'}
          </button>
        )} />
        <div className="skill-row skill-head"><span>SKILL</span><span>STAT</span><span>LVL</span><span>BASE</span></div>
        {sheet.role_ability && (
          <div className="skill-row role-ability-row">
            <span>★ {sheet.role_ability}</span><span>ROLE</span><span>{num(sheet.role_ability_rank)}</span><span />
          </div>
        )}
        {skills.map((s) => {
          const path = `skills.${s.key}`
          const lvl = pending.value(path, num(sheet.skills?.[s.key]))
          const base = d.skill_base[s.key] + (lvl - num(sheet.skills?.[s.key]))
          const cells = (
            <>
              <span className={s.basic ? 'skill-basic' : ''}>{s.name}{s.x2 ? ' ×2' : ''}</span>
              <span className="muted">{s.stat}</span>
              <span>+{lvl}</span>
              <span className="skill-base">{base}</span>
            </>
          )
          return ed ? (
            <div key={s.key} className={`skill-row editing${flag(c, path)}`}>
              {cells}
              <Stepper path={path} current={num(sheet.skills?.[s.key])} pending={pending} label={s.name} max={10} />
            </div>
          ) : (
            <button key={s.key} className={`skill-row${flag(c, path)}`} disabled={!roll} onClick={() => roll?.({ skill: s.key })}>{cells}</button>
          )
        })}
        <MultiSkills {...c} />
      </div>}

      {!c.part && <div>
        <SectionRule title="CONDITION" />
        <div className="kv-grid">
          <span className="muted">death save</span>
          <span>{d.death_save}{num(sheet.death_save_penalty) ? ` (−${sheet.death_save_penalty})` : ''}
            {ed && <Stepper path="death_save_penalty" current={num(sheet.death_save_penalty)} pending={c.pending} label="death save penalty" />}</span>
          <span className="muted">critical injuries</span>
          {ed ? <Field path="critical_injuries" sheet={sheet} commit={c.commit} type="textarea" /> : <span>{sheet.critical_injuries || '—'}</span>}
          <span className="muted">addictions</span>
          {ed ? <Field path="addictions" sheet={sheet} commit={c.commit} /> : <span>{sheet.addictions || '—'}</span>}
          {d.armor_penalty > 0 && <><span className="muted">armor penalty</span><span className="warn">−{d.armor_penalty} REF · DEX · MOVE</span></>}
        </div>
      </div>}
    </>
  )
}

function MultiSkills(c: Ctx) {
  const { sheet, rules, ed, pending, roll, commit } = c
  return (
    <>
      {rules.multi_skills.map((ms) => {
        const list: { name: string; level: number }[] = sheet.multi_skills?.[ms.key] ?? []
        const base = sheet.derived.multi_skill_base[ms.key] ?? []
        const rows = list.map((e, i) => ({ e, i })).filter(({ e }) => ed || (e.name && num(e.level) > 0))
        if (!rows.length && !ed) return null
        return (
          <div key={ms.key} className="multi-skill">
            {rows.map(({ e, i }) => {
              const path = `multi_skills.${ms.key}.${i}.level`
              const lvl = pending.value(path, num(e.level))
              return ed ? (
                <div key={i} className="skill-row editing">
                  <span className="multi-name">{ms.name}: <Field path={`multi_skills.${ms.key}.${i}.name`} sheet={sheet} commit={commit} placeholder="which?" /></span>
                  <span className="muted">{ms.stat}</span>
                  <span>+{lvl}</span>
                  <span className="skill-base">{(base[i] ?? 0) + lvl - num(e.level)}</span>
                  <Stepper path={path} current={num(e.level)} pending={pending} label={`${ms.name} ${e.name}`} max={10} />
                  <button className="row-x" aria-label={`Remove ${ms.name} ${e.name}`} onClick={() => removeRow(commit, `multi_skills.${ms.key}`, i)}>✕</button>
                </div>
              ) : (
                <button key={i} className="skill-row" disabled={!roll} onClick={() => roll?.({ multi_skill: { key: ms.key, index: i } })}>
                  <span>{ms.name}: {e.name}</span><span className="muted">{ms.stat}</span><span>+{lvl}</span>
                  <span className="skill-base">{base[i]}</span>
                </button>
              )
            })}
            {ed && (
              <button className="add-btn" onClick={() => addRow(commit, `multi_skills.${ms.key}`, list, { name: '', level: 0 })}>
                + {ms.name.toUpperCase()}
              </button>
            )}
          </div>
        )
      })}
    </>
  )
}

// ------------------------------------------------------------------------------------------ CYBER

export function CyberTab(c: Ctx) {
  const { sheet, rules, ed, commit, color } = c
  const d = sheet.derived
  const deck = sheet.deck ?? { slots: 0, programs: [] }
  const deckSlots = Math.max(num(deck.slots), deck.programs?.length ?? 0)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sections = rules.cyberware_sections.map((sec) => ({ sec, data: (sheet.cyberware?.[sec.key] ?? { slots: [] }) as any }))
  const shown = sections.filter(({ data }) => ed || data.installed || data.slots.some((x: { name: string }) => x.name))

  return (
    <>
      <div className="cyber-totals">
        <div className="total-box total-green"><div className="total-label">HUMANITY LOSS</div><div className="total-val">−{d.humanity_loss}</div></div>
        <div className="total-box total-cyan">
          <div className="total-label">EMP (HUM ÷ 10)</div>
          <div className="total-val">{d.emp_current} <span className="total-of">of {num(sheet.stats?.EMP)}</span></div>
        </div>
      </div>
      {ed && (
        <div className="kv-grid">
          <span className="muted">humanity max</span><Field path="humanity.max" sheet={sheet} commit={commit} type="number" />
        </div>
      )}
      {!shown.length && <div className="hint">no cyberware installed</div>}
      {shown.map(({ sec, data }) => {
        const filled = data.slots.filter((x: { name: string }) => x.name).length
        return (
          <div key={sec.key} className="cyber-section">
            <SectionRule title={sec.name.toUpperCase()} right={
              <>
                {sec.foundational && (ed
                  ? <label><input type="checkbox" checked={!!data.installed} onChange={(e) => commit([{ path: `cyberware.${sec.key}.installed`, value: e.target.checked }])} /> installed · </label>
                  : data.installed ? 'installed · ' : '')}
                {filled} / {sec.slots} {sec.foundational ? 'option slots' : ''}
              </>
            } />
            <div className="card-list">
              {data.slots.map((x: { name: string; data: string; hl: number }, i: number) => {
                const base = `cyberware.${sec.key}.slots.${i}`
                if (ed) {
                  return (
                    <div key={i} className={`cyber-item editing${flag(c, `${base}.name`)}`}>
                      <Field path={`${base}.name`} sheet={sheet} commit={commit} placeholder="name" />
                      <Field path={`${base}.data`} sheet={sheet} commit={commit} placeholder="what it does" />
                      <label className="hl-input">HL <Field path={`${base}.hl`} sheet={sheet} commit={commit} type="number" /></label>
                    </div>
                  )
                }
                if (!x.name) return null
                return (
                  <div key={i} className="cyber-item">
                    <div className="cyber-item-text"><div style={{ color }}>{x.name}</div>{x.data && <div className="muted small">{x.data}</div>}</div>
                    {num(x.hl) > 0 && <div className="cyber-hl">HL {x.hl}</div>}
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}

      {(deckSlots > 0 || ed) && (
        <div>
          <SectionRule title="CYBERDECK · PROGRAMS" right={ed && (
            <label>slots <Field path="deck.slots" sheet={sheet} commit={commit} type="number" className="tiny" /></label>
          )} />
          <div className="deck-grid">
            {Array.from({ length: deckSlots }, (_, i) => {
              const p = deck.programs?.[i] ?? ''
              return ed
                ? <Field key={i} path={`deck.programs.${i}`} sheet={sheet} commit={commit} placeholder="· empty ·" className="deck-slot" />
                : <div key={i} className={`deck-slot ${p ? 'on' : ''}`}>{p || '· empty ·'}</div>
            })}
          </div>
          {sheet.role === 'Netrunner' && num(sheet.role_ability_rank) > 0 && (
            <div className="hint">Interface {sheet.role_ability_rank}</div>
          )}
        </div>
      )}
    </>
  )
}

// ------------------------------------------------------------------------------------------- GEAR

interface Weapon { name: string; dmg: string; ammo: string; mag: string; rof: string; skill: string; notes: string }

/** The weapon cards: ATK / DMG rolls, ammo, SHOOT / STRIKE / THROW; in edit mode, their fields. */
export function WeaponList(c: Ctx & { title?: string | false; compact?: boolean; hideEmpty?: boolean }) {
  const { sheet, rules, ed, commit, pending, roll } = c
  const weapons: Weapon[] = sheet.weapons ?? []
  const weaponSkills = rules.skills.filter((s) => s.category === 'Fighting' || s.category === 'Ranged Weapon')
  return (
      <div>
        {c.title !== false && <SectionRule title={c.title ?? 'WEAPONS'} />}
        <div className="card-list">
          {weapons.map((w, i) => {
            const base = `weapons.${i}`
            // hideEmpty (NPC editor): only the first empty row, to fill in
            if (ed && c.hideEmpty && !w.name && weapons.findIndex((x) => !x.name) !== i) return null
            if (ed) {
              return (
                <div key={i} className={`weapon-card editing${flag(c, `${base}.name`)}`}>
                  <div className="weapon-edit-row">
                    <Field path={`${base}.name`} sheet={sheet} commit={commit} placeholder="weapon" />
                    <button className="row-x" aria-label={`Remove weapon ${w.name}`} onClick={() => removeRow(commit, 'weapons', i)}>✕</button>
                  </div>
                  <div className="weapon-edit-grid">
                    <label>DMG <Field path={`${base}.dmg`} sheet={sheet} commit={commit} placeholder="3d6" /></label>
                    <label>ROF <Field path={`${base}.rof`} sheet={sheet} commit={commit} /></label>
                    <label>AMMO <Field path={`${base}.ammo`} sheet={sheet} commit={commit} /></label>
                    <label>MAG <Field path={`${base}.mag`} sheet={sheet} commit={commit} /></label>
                    <label className="span-2">SKILL{' '}
                      <select value={w.skill ?? ''} onChange={(e) => commit([{ path: `${base}.skill`, value: e.target.value }])}>
                        <option value="">—</option>
                        {weaponSkills.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
                      </select>
                    </label>
                  </div>
                  <Field path={`${base}.notes`} sheet={sheet} commit={commit} placeholder="notes" />
                </div>
              )
            }
            if (!w.name) return null
            const mag = num(w.mag)
            const ammo = pending.value(`${base}.ammo`, num(w.ammo))
            const atk = w.skill ? sheet.derived.skill_base[w.skill] : undefined
            const meta = [w.dmg, w.rof && `ROF ${w.rof}`, mag && `mag ${mag}`].filter(Boolean).join(' · ')
            const typeKey = sheet.derived.weapon_types?.[i] ?? null
            const wtype = typeKey ? rules.combat.weapon_types[typeKey] : undefined
            if (c.compact) {
              // one line (NPC cards): attacks spend the ammo, so no −1 here
              return (
                <div key={i} className="weapon-row-compact">
                  <span className="wr-name" title={[w.name, meta, w.notes].filter(Boolean).join(' · ')}>{w.name}</span>
                  {mag > 0 && <span className="wr-ammo" title="rounds left">{ammo}/{mag}</span>}
                  {mag > 0 && c.canEdit && ammo < mag && (
                    <button className="ammo-btn reload-btn" title={`reload: back to ${mag}`} aria-label={`Reload ${w.name}`}
                      onClick={() => pending.bump(`${base}.ammo`, num(w.ammo), mag, 0, mag)}>⟳</button>
                  )}
                  <button className="atk-btn" disabled={!roll || atk === undefined} aria-label={`${w.name} attack roll`}
                    title={atk === undefined ? 'set the weapon skill in edit mode' : `1d10 + ${atk}`}
                    onClick={() => roll?.({ skill: w.skill })}>{atk !== undefined ? `+${atk}` : 'ATK'}</button>
                  <button className="dmg-btn" disabled={!roll || !DICE_RE.test(w.dmg ?? '')} aria-label={`${w.name} damage roll`}
                    onClick={() => roll?.({ dice: { expr: w.dmg.trim(), label: `${w.name} DMG` } })}>{w.dmg || 'DMG'}</button>
                  {c.attack && c.canEdit && (
                    <button className={`attack-btn attack-${wtype?.kind ?? 'unknown'}`} disabled={!wtype}
                      title={wtype ? `${wtype.name}: pick a target on the board` : `don't know what kind of weapon "${w.name}" is (rename it to its book type, e.g. Heavy Pistol)`}
                      onClick={() => c.attack!(i)}>⌖ {wtype ? attackVerb(wtype) : 'SHOOT'}</button>
                  )}
                </div>
              )
            }
            return (
              <div key={i} className="weapon-card">
                <div className="weapon-top"><span>{w.name}</span><span className="muted small">{meta}</span></div>
                {w.notes && <div className="muted small">{w.notes}</div>}
                <div className="weapon-actions">
                  <span className="muted small">{mag ? `${ammo}/${mag}` : w.ammo || 'melee'}</span>
                  <span className="weapon-pips">{mag > 0 && <Pips value={ammo} max={mag} />}</span>
                  {mag > 0 && c.canEdit && (
                    <>
                      <button className="ammo-btn" title="spend one round" aria-label={`Spend one round of ${w.name}`}
                        onClick={() => pending.bump(`${base}.ammo`, num(w.ammo), -1, 0, mag)}>−1</button>
                      {/* back to a full magazine (spare ammo is free text, so it's not counted down) */}
                      <button className="ammo-btn reload-btn" disabled={ammo >= mag} title={`reload: back to ${mag}`} aria-label={`Reload ${w.name}`}
                        onClick={() => pending.bump(`${base}.ammo`, num(w.ammo), mag, 0, mag)}>⟳ reload</button>
                    </>
                  )}
                  <button className="atk-btn" disabled={!roll || atk === undefined}
                    title={atk === undefined ? 'set the weapon skill in edit mode' : `1d10 + ${atk}`}
                    onClick={() => roll?.({ skill: w.skill })}>ATK {atk !== undefined ? `+${atk}` : ''}</button>
                  <button className="dmg-btn" disabled={!roll || !DICE_RE.test(w.dmg ?? '')}
                    onClick={() => roll?.({ dice: { expr: w.dmg.trim(), label: `${w.name} DMG` } })}>DMG {w.dmg}</button>
                  {c.attack && c.canEdit && (
                    <button className={`attack-btn attack-${wtype?.kind ?? 'unknown'}`} disabled={!wtype}
                      title={wtype ? `${wtype.name}: pick a target on the board` : `don't know what kind of weapon "${w.name}" is (rename it to its book type, e.g. Heavy Pistol)`}
                      onClick={() => c.attack!(i)}>⌖ {wtype ? attackVerb(wtype) : 'SHOOT'}</button>
                  )}
                </div>
              </div>
            )
          })}
          {!ed && !weapons.some((w) => w.name) && <div className="hint">no weapons</div>}
          {ed && <button className="add-btn" onClick={() => addRow(commit, 'weapons', weapons, { name: '', dmg: '', ammo: '', mag: '', rof: '', skill: '', notes: '' })}>+ WEAPON</button>}
        </div>
      </div>
  )
}

export function GearTab(c: Ctx) {
  const { sheet, rules, ed, commit, pending } = c
  const gear: { name: string; qty: string; notes: string }[] = sheet.gear ?? []

  return (
    <>
      <WeaponList {...c} />
      <div>
        <SectionRule title="ARMOR" />
        <div className="armor-list">
          {rules.armor_locations.map((loc) => {
            const a = sheet.armor?.[loc] ?? {}
            const base = `armor.${loc}`
            const sp = num(a.sp)
            const cur = pending.value(`${base}.sp_current`, num(a.sp_current ?? a.sp))
            if (ed) {
              return (
                <div key={loc} className={`armor-row editing${flag(c, `${base}.sp`)}`}>
                  <span className="armor-loc">{loc.toUpperCase()}</span>
                  <Field path={`${base}.name`} sheet={sheet} commit={commit} placeholder="armor" />
                  <label>SP <Field path={`${base}.sp`} sheet={sheet} commit={commit} type="number" className="tiny" /></label>
                  <label>pen <Field path={`${base}.penalty`} sheet={sheet} commit={commit} type="number" className="tiny" /></label>
                  <span>now {cur}<Stepper path={`${base}.sp_current`} current={num(a.sp_current ?? a.sp)} pending={pending} label={`${loc} SP`} max={sp} /></span>
                </div>
              )
            }
            if (!a.name && !sp) return null
            return (
              <div key={loc} className="armor-row">
                <div>
                  <div>{loc.toUpperCase()} · {a.name || '—'}</div>
                  <Pips value={cur} max={sp} />
                </div>
                <span className="armor-sp">SP {cur}/{sp}</span>
                {c.canEdit && sp > 0 && (
                  <button className="ammo-btn" title="ablate 1 SP" aria-label={`Ablate ${loc} armor`}
                    onClick={() => pending.bump(`${base}.sp_current`, num(a.sp_current ?? a.sp), -1, 0, sp)}>−1</button>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div>
        <SectionRule title="GEAR" right={sheet.cash ? <span className="ok">{sheet.cash} eb</span> : null} />
        {ed ? (
          <div className="card-list">
            <label className="inline-field">eddies <Field path="cash" sheet={sheet} commit={commit} /></label>
            {gear.map((g, i) => (
              <div key={i} className="gear-row editing">
                <Field path={`gear.${i}.name`} sheet={sheet} commit={commit} placeholder="item" />
                <Field path={`gear.${i}.qty`} sheet={sheet} commit={commit} placeholder="qty" className="tiny" />
                <Field path={`gear.${i}.notes`} sheet={sheet} commit={commit} placeholder="notes" />
                <button className="row-x" aria-label={`Remove ${g.name}`} onClick={() => removeRow(commit, 'gear', i)}>✕</button>
              </div>
            ))}
            <button className="add-btn" onClick={() => addRow(commit, 'gear', gear, { name: '', qty: '', notes: '' })}>+ ITEM</button>
          </div>
        ) : (
          <div className="gear-list">
            {gear.filter((g) => g.name).map((g, i) => (
              <div key={i} className="gear-row"><span>{g.name}{g.notes && <span className="muted small"> — {g.notes}</span>}</span><span className="muted">{g.qty ? `×${g.qty}` : ''}</span></div>
            ))}
            {!gear.some((g) => g.name) && <div className="hint">no gear</div>}
          </div>
        )}
        <div className="kv-grid gear-misc">
          {(['ammunition', 'fashion', 'housing', 'rent', 'lifestyle'] as const).map((k) =>
            ed ? (
              <label key={k} className="contents"><span className="muted">{k}</span><Field path={k} sheet={sheet} commit={commit} /></label>
            ) : sheet[k] ? (
              <span key={k} className="contents"><span className="muted">{k}</span><span>{sheet[k]}</span></span>
            ) : null,
          )}
        </div>
      </div>
    </>
  )
}

// -------------------------------------------------------------------------------------------- BIO

const TAG_CLASS: Record<string, string> = { FRIEND: 'tag-friend', ENEMY: 'tag-enemy', ROMANCE: 'tag-romance' }

export function BioTab(c: Ctx) {
  const { sheet, rules, ed, commit, color } = c
  const lifepath: { prompt: string; answer: string }[] = Array.isArray(sheet.lifepath) ? sheet.lifepath : []
  const people: { tag: string; name: string; note: string }[] = sheet.people ?? []
  const custom = lifepath.some((l) => !rules.book_prompts.includes(l.prompt))
  const loadBook = () => {
    const have = new Set(lifepath.map((l) => l.prompt))
    const missing = rules.book_prompts.filter((p) => !have.has(p))
    return commit(missing.map((p, i) => ({ path: `lifepath.${lifepath.length + i}`, value: { prompt: p, answer: '' } })))
  }

  return (
    <>
      <div>
        <SectionRule title="LIFEPATH" right={`${custom ? 'custom prompts' : 'book prompts'} · ${lifepath.length}`} />
        {ed ? (
          <div className="lifepath-edit">
            {lifepath.map((l, i) => (
              <div key={i} className={`lifepath-row editing${flag(c, `lifepath.${i}.answer`)}`}>
                <Field path={`lifepath.${i}.prompt`} sheet={sheet} commit={commit} label="Prompt" className="lp-prompt" />
                <Field path={`lifepath.${i}.answer`} sheet={sheet} commit={commit} label={`Answer to ${l.prompt}`} />
                <button className="row-x" aria-label={`Remove prompt ${l.prompt}`} onClick={() => removeRow(commit, 'lifepath', i)}>✕</button>
              </div>
            ))}
            <div className="row-actions">
              <button className="add-btn" onClick={() => addRow(commit, 'lifepath', lifepath, { prompt: 'New prompt', answer: '' })}>+ ADD PROMPT</button>
              <button onClick={loadBook} disabled={rules.book_prompts.every((p) => lifepath.some((l) => l.prompt === p))}>load book prompts</button>
            </div>
          </div>
        ) : (
          <div className="lifepath-grid">
            {lifepath.map((l, i) => (
              <span key={i} className="contents"><span className="muted small">{l.prompt}</span><span>{l.answer || '—'}</span></span>
            ))}
          </div>
        )}
      </div>

      <div>
        <SectionRule title="PEOPLE" />
        <div className="card-list">
          {people.map((p, i) => ed ? (
            <div key={i} className="person-row editing">
              <select value={p.tag} aria-label="Tag" onChange={(e) => commit([{ path: `people.${i}.tag`, value: e.target.value }])}>
                {rules.people_tags.map((t) => <option key={t}>{t}</option>)}
              </select>
              <Field path={`people.${i}.name`} sheet={sheet} commit={commit} placeholder="name" />
              <Field path={`people.${i}.note`} sheet={sheet} commit={commit} placeholder="note" />
              <button className="row-x" aria-label={`Remove ${p.name}`} onClick={() => removeRow(commit, 'people', i)}>✕</button>
            </div>
          ) : (
            <div key={i} className="person-row">
              <span className={`person-tag ${TAG_CLASS[p.tag] ?? ''}`}>{p.tag}</span>
              <span className="person-text">{p.name}{p.note && <span className="muted small"> — {p.note}</span>}</span>
            </div>
          ))}
          {!people.length && !ed && <div className="hint">nobody yet</div>}
          {ed && <button className="add-btn" onClick={() => addRow(commit, 'people', people, { tag: 'FRIEND', name: '', note: '' })}>+ PERSON</button>}
        </div>
      </div>

      <div>
        <SectionRule title={`ROLE LIFEPATH${sheet.role ? ` · ${sheet.role.toUpperCase()}` : ''}`} />
        {ed ? <Field path="role_lifepath" sheet={sheet} commit={commit} type="textarea" /> : <p className="prose">{sheet.role_lifepath || '—'}</p>}
      </div>
      <div>
        <SectionRule title="BACKSTORY" />
        {ed ? <Field path="backstory" sheet={sheet} commit={commit} type="textarea" />
          : <p className="prose backstory" style={{ borderColor: color }}>{sheet.backstory || '—'}</p>}
      </div>
      {(ed || sheet.aliases) && (
        <div>
          <SectionRule title="ALIASES" />
          {ed ? <Field path="aliases" sheet={sheet} commit={commit} /> : <p className="prose">{sheet.aliases}</p>}
        </div>
      )}
    </>
  )
}

// ------------------------------------------------------------------------------------------ NOTES

export function NotesTab(c: Ctx) {
  const { sheet, ed, commit, pending, isDm, canEdit, playerName } = c
  const ip = sheet.improvement_points ?? { current: 0, total: 0 }
  const leads: string[] = sheet.leads ?? []
  const extra = Object.entries((sheet.extra ?? {}) as Record<string, unknown>)
  const cur = pending.value('improvement_points.current', num(ip.current))
  const rep = pending.value('reputation', num(sheet.reputation))

  return (
    <>
      <div className="progress-grid">
        <div className="total-box total-cyan">
          <div className="total-label">REPUTATION</div><div className="total-val">{rep}</div>
          {ed && <Stepper path="reputation" current={num(sheet.reputation)} pending={pending} label="reputation" max={10} />}
        </div>
        <div className="total-box total-cyan">
          <div className="total-label">IP UNSPENT</div><div className="total-val">{cur}</div>
          {ed && <Stepper path="improvement_points.current" current={num(ip.current)} pending={pending} label="unspent IP" max={9999} />}
        </div>
        <div className="total-box total-cyan">
          <div className="total-label">IP SPENT</div><div className="total-val">{Math.max(0, num(ip.total) - cur)}</div>
          {ed && <label className="small">total <Field path="improvement_points.total" sheet={sheet} commit={commit} type="number" className="tiny" /></label>}
        </div>
      </div>

      <div>
        <label htmlFor={`notes-${sheet.id}`} className="section-label">═ SESSION NOTES</label>
        <AutoText id={`notes-${sheet.id}`} path="notes" sheet={sheet} commit={commit} label="Session notes" readOnly={!canEdit} />
        <div className="hint">{isDm ? `visible to ${playerName || 'the owner'} and you` : 'visible to you and the DM'}</div>
      </div>

      {(ed || sheet.reputation_events) && (
        <div>
          <SectionRule title="REPUTATION EVENTS" />
          {ed ? <Field path="reputation_events" sheet={sheet} commit={commit} type="textarea" /> : <p className="prose">{sheet.reputation_events}</p>}
        </div>
      )}

      <div>
        <SectionRule title="CONTACTS & LEADS" />
        <div className="leads">
          {leads.map((l, i) => ed ? (
            <div key={i} className="lead-row editing">
              <Field path={`leads.${i}`} sheet={sheet} commit={commit} />
              <button className="row-x" aria-label="Remove lead" onClick={() => removeRow(commit, 'leads', i)}>✕</button>
            </div>
          ) : <span key={i}>› {l}</span>)}
          {!leads.length && !ed && <div className="hint">no leads yet</div>}
          {ed && <button className="add-btn" onClick={() => addRow(commit, 'leads', leads, '')}>+ LEAD</button>}
        </div>
      </div>

      {extra.length > 0 && (
        <div>
          <SectionRule title="OTHER" />
          <div className="kv-grid">
            {extra.map(([k, v]) => <span key={k} className="contents"><span className="muted">{k}</span><span>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span></span>)}
          </div>
        </div>
      )}

      {isDm && (
        <div className="dm-notes">
          <label htmlFor={`dm-notes-${sheet.id}`} className="dm-notes-label">DM ONLY · hidden from {playerName || 'players'}</label>
          <AutoText id={`dm-notes-${sheet.id}`} path="dm_notes" sheet={sheet} commit={commit} rows={4} label="DM notes" />
        </div>
      )}
    </>
  )
}

/** Portrait upload (edit mode). */
export function PortraitInput({ sheet, commit }: { sheet: Sheet; commit: Commit }) {
  const upload = async (file: File) => {
    const r = await api.upload(file, { name: sheet.handle || 'portrait' })
    commit([{ path: 'image', value: r.url }])
  }
  return (
    <label className="portrait-upload">
      ⇪ portrait
      <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
    </label>
  )
}
