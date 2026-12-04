import { useState } from 'react'
import type { Me, Rules, Sheet } from '../../types'
import { SectionRule, SlantButton } from '../../theme/primitives'
import { Field, FlagContext, num } from './fields'
import SheetPanel, { useSheetCtx } from './SheetPanel'
import { BioTab, type Ctx, CyberTab, GearTab, PortraitInput, StatsTab } from './tabs'

const STEPS = ['ROLE', 'STATS', 'SKILLS', 'CYBER', 'GEAR', 'LIFEPATH', 'REVIEW'] as const

const HINTS: Record<(typeof STEPS)[number], string> = {
  ROLE: 'Your handle, role and role ability rank. A portrait is optional.',
  STATS: 'Copy the ten STATs from your sheet with − / +. HP, Humanity and Death Save are worked out from them.',
  SKILLS: 'Skill levels only: BASE = STAT + level is worked out for you. Add languages and other specialised skills at the bottom.',
  CYBER: 'Tick the foundational pieces you have (cybereye, neural link …), then fill in what is slotted into them.',
  GEAR: 'Weapons (pick the skill each one uses for its attack), armor SP, gear and cash.',
  LIFEPATH: 'Load the book prompts or write your own, then the people in your life.',
  REVIEW: 'This is how your sheet reads at the table. Anything can still be changed later from ✎ EDIT.',
}

/** FILL IN BY HAND: the sheet in seven short steps (Role, Stats, Skills, Cyber, Gear, Lifepath, Review). */
export default function SheetWizard({ me, rules, sheet, onChange, onFinish, onBack }: {
  me: Me
  rules: Rules
  sheet: Sheet
  onChange: (s: Sheet) => void
  onFinish: () => void
  onBack: () => void
}) {
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const flags = new Set(sheet.review ?? [])
  const ctx = useSheetCtx({ sheet, rules, users: [me], isDm: false, ed: true, onChange, flagged: flags, setError })
  const name = STEPS[step]
  const last = step === STEPS.length - 1
  const blocked = name === 'ROLE' && !sheet.handle

  return (
    <FlagContext.Provider value={flags}>
      <div className="wizard">
        <ol className="wizard-steps">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}
                disabled={!sheet.handle && i > 0} onClick={() => setStep(i)}>
                <span className="wizard-n">{i < step ? '✓' : i + 1}</span> {s}
              </button>
            </li>
          ))}
        </ol>
        <p className="wizard-hint">{HINTS[name]}</p>
        {error && <div className="alert alert-error">✕ {error}</div>}

        {name === 'REVIEW' ? (
          <SheetPanel sheet={sheet} rules={rules} users={[me]} isDm={false} onChange={onChange} />
        ) : (
          <div className={`wizard-body sheet-panel sheet-editing sheet-${sheet.kind}`}>
            <div className={`sp-body sp-tab-${name.toLowerCase()}`}>
              {name === 'ROLE' && <RoleStep {...ctx} />}
              {name === 'STATS' && <StatsTab {...ctx} part="stats" />}
              {name === 'SKILLS' && <StatsTab {...ctx} part="skills" />}
              {name === 'CYBER' && <CyberTab {...ctx} />}
              {name === 'GEAR' && <GearTab {...ctx} />}
              {name === 'LIFEPATH' && <BioTab {...ctx} />}
            </div>
          </div>
        )}

        <div className="wizard-nav">
          <button className="link-btn" onClick={() => (step ? setStep(step - 1) : onBack())}>‹ {step ? STEPS[step - 1] : 'back'}</button>
          <span className="hint">step {step + 1} / {STEPS.length} · saves as you go</span>
          {last
            ? <SlantButton onClick={onFinish}>JACK IN ▸</SlantButton>
            : <SlantButton onClick={() => setStep(step + 1)} disabled={blocked}>{STEPS[step + 1]} ▸</SlantButton>}
        </div>
        {blocked && <div className="hint wizard-blocked">give your character a handle to continue</div>}
      </div>
    </FlagContext.Provider>
  )
}

function RoleStep(c: Ctx) {
  const { sheet, rules, commit } = c
  const setRole = (role: string) => {
    const ability = rules.roles.find((r) => r.name === role)?.ability ?? ''
    commit([{ path: 'role', value: role }, { path: 'role_ability', value: ability }])
  }
  return (
    <>
      <div className="wizard-ident">
        <label className="wizard-field">HANDLE <Field path="handle" sheet={sheet} commit={commit} placeholder="what the street calls you" /></label>
        <label className="wizard-field wizard-rank">RANK <Field path="role_ability_rank" sheet={sheet} commit={commit} type="number" /></label>
      </div>
      <div>
        <SectionRule title="ROLE" right={sheet.role ? `${sheet.role_ability} · rank ${num(sheet.role_ability_rank)}` : 'pick one'} />
        <div className="role-cards">
          {rules.roles.map((r) => (
            <button key={r.name} className={`role-card ${sheet.role === r.name ? 'on' : ''}`} aria-pressed={sheet.role === r.name} onClick={() => setRole(r.name)}>
              <span className="role-name">{r.name.toUpperCase()}</span>
              <span className="role-ability">★ {r.ability}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="wizard-portrait">
        <SectionRule title="PORTRAIT" right="optional" />
        <PortraitInput sheet={sheet} commit={commit} />
      </div>
    </>
  )
}
