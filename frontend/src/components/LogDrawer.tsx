import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { AttackResult, CheckRoll, LogMessage, Me, RollResult } from '../types'
import { timeHM } from '../theme/primitives'

const DICE = [4, 6, 8, 10, 12, 20, 100]
const dieName = (n: number) => (n === 100 ? 'd%' : `d${n}`)
export const PAGE = 100

/**
 * Right drawer: the game log (GameLog in the design canvas). One input does chat and rolls:
 * "/r 2d10+5" rolls, "/clear" (DM) moves the log into an archive, anything else is chat. Dice
 * chips fill the input; clicking the same chip again adds a die.
 */
export default function LogDrawer({ me, messages, hidden, onLoadOlder }: {
  me: Me
  messages: LogMessage[]
  hidden: boolean
  /** fetch the page before the oldest entry; resolves to how many came back */
  onLoadOlder: () => Promise<number>
}) {
  const [text, setText] = useState('')
  const [die, setDie] = useState<number | null>(null)
  const [count, setCount] = useState(1)
  const [hiddenRoll, setHiddenRoll] = useState(false)
  const [error, setError] = useState('')
  const [shake, setShake] = useState(false)
  const [more, setMore] = useState(true)
  const listRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const loadingOlder = useRef(false)
  const prevHeight = useRef<number | null>(null)

  // keep pinned to the bottom unless the user scrolled up; keep position when older pages load
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    if (prevHeight.current != null) {
      el.scrollTop += el.scrollHeight - prevHeight.current
      prevHeight.current = null
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [messages])
  useEffect(() => {
    if (!hidden && listRef.current && atBottom.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [hidden])

  const onScroll = async () => {
    const el = listRef.current
    if (!el) return
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    if (el.scrollTop < 30 && more && !loadingOlder.current && messages.length >= PAGE) {
      loadingOlder.current = true
      prevHeight.current = el.scrollHeight
      try {
        const n = await onLoadOlder()
        if (n < PAGE) setMore(false)
        if (n === 0) prevHeight.current = null
      } finally {
        loadingOlder.current = false
      }
    }
  }

  const trimmed = text.trim()
  const isRoll = !trimmed || /^\/r(oll)?\b/i.test(trimmed)
  const isClear = /^\/clear$/i.test(trimmed)

  const fail = (msg: string) => {
    setError(msg)
    setShake(true)
  }

  const send = async () => {
    setError('')
    if (isClear) {
      if (!me.is_dm) return fail('only the DM can /clear the log')
      setText('')
      try {
        await api.clearLog()
      } catch (e) {
        setText((cur) => cur || text)
        fail((e as Error).message)
      }
      return
    }
    const m = trimmed.match(/^\/r(?:oll)?\s*(.*)$/i)
    const expr = !trimmed ? (die ? `${count}${dieName(die)}` : '') : m ? m[1].trim() : null
    if (expr === '') return fail("can't read that roll — pick a die or type /r 2d10+5")
    setText('') // clear now so anything typed while sending isn't wiped; restore on failure
    atBottom.current = true
    try {
      if (expr !== null) await api.roll(expr, { hidden: me.is_dm && hiddenRoll })
      else await api.chat(trimmed)
      setDie(null)
      setCount(1)
    } catch (e) {
      setText((cur) => cur || text)
      fail(expr !== null ? `can't read that roll — ${(e as Error).message}` : (e as Error).message)
    }
  }

  const pickDie = (n: number) => {
    const c = die === n ? count + 1 : 1
    setDie(n)
    setCount(c)
    setText(`/r ${c}${dieName(n)}`)
    setError('')
  }

  return (
    <aside className={`drawer drawer-right log-drawer ${hidden ? 'drawer-hidden' : ''}`}>
      <header className="frame-title log-title"><span>▸ GAME LOG</span><span>{me.is_dm ? 'DM' : '⇥'}</span></header>
      <div className="log-messages" ref={listRef} onScroll={onScroll} role="log" aria-live="polite">
        {!more && <div className="hint log-start">— start of the log —</div>}
        {messages.map((m) => (m.type === 'attack' && m.attack ? <AttackEntry key={m.id} m={m} a={m.attack} me={me} /> : <LogEntry key={m.id} m={m} />))}
        {!messages.length && <div className="hint">nothing yet — say hi, or roll something</div>}
      </div>
      <div className="log-input">
        <div className="dice-chips">
          {DICE.map((n) => (
            <button key={n} className={`dice-chip ${die === n ? 'on' : ''}`} onClick={() => pickDie(n)}
              aria-label={`Add a ${dieName(n)}`}>
              {die === n && count > 1 ? count : ''}{dieName(n)}
            </button>
          ))}
        </div>
        <form className={`chat-form ${shake ? 'shake' : ''}`} onAnimationEnd={() => setShake(false)} onSubmit={(e) => { e.preventDefault(); send() }}>
          <label htmlFor="log-in" className="sr-only">Chat, or roll with /r</label>
          <input id="log-in" value={text} onChange={(e) => { setText(e.target.value); setError('') }}
            placeholder={me.is_dm ? '› chat, /r 2d10+5 or /clear' : '› chat, or /r 2d10+5'} maxLength={2000} autoComplete="off" />
          <button type="submit" className="send-btn">{isClear ? 'CLEAR' : isRoll ? 'ROLL' : 'SEND'}</button>
        </form>
        {error && <div className="log-error">{error}</div>}
        {me.is_dm && (
          <button className={`hidden-toggle ${hiddenRoll ? 'on' : ''}`} aria-pressed={hiddenRoll} onClick={() => setHiddenRoll((h) => !h)}>
            {hiddenRoll ? '◐ HIDDEN ROLL — only you see the result' : '○ public roll · tap to hide'}
          </button>
        )}
      </div>
    </aside>
  )
}

/** "Interface 1d10+12 [10↯4]" */
export function rollText(r: RollResult) {
  const label = r.label ? `${r.label} ` : ''
  if (r.check) {
    const c = r.check
    const die = c.crit === 'success' ? `10↯${c.crit_roll}` : c.crit === 'failure' ? `1↓${c.crit_roll}` : `${c.d10}`
    return `${label}${r.expr} [${die}]`
  }
  const dice = (r.terms ?? []).filter((t) => t.rolls).map((t) => {
    if (t.crit === 'success') return `10↯${t.crit_roll}`
    if (t.crit === 'failure') return `1↓${t.crit_roll}`
    return t.rolls!.join(' ')
  })
  return `${label}${r.expr}${dice.length ? ` [${dice.join(' | ')}]` : ''}`
}

function isCrit(r: RollResult) {
  return r.check?.crit === 'success' || (r.terms ?? []).some((t) => t.crit === 'success')
}

function LogEntry({ m }: { m: LogMessage }) {
  if (m.type === 'system') {
    return (
      <div className="log-entry log-system">
        <span className="log-time">{timeHM(m.ts)}</span>
        <span className="log-text">— {m.text} —</span>
      </div>
    )
  }
  const veiled = m.hidden && !m.roll
  const cls = ['log-entry', `log-${m.type}`, m.hidden ? 'log-hidden' : '', m.roll && isCrit(m.roll) ? 'log-crit' : ''].join(' ')
  return (
    <div className={cls}>
      <span className="log-time">{timeHM(m.ts)}</span>
      <span className="log-user" style={{ color: m.user_color }}>{m.user_name}</span>
      <span className="log-text">
        {m.type === 'chat' ? m.text : veiled ? 'rolled in the dark ▒▒▒' : `${m.hidden ? '◐ ' : ''}${rollText(m.roll!)}`}
      </span>
      {m.roll && <span className="log-result">{m.roll.total}</span>}
    </div>
  )
}

const die = (r: CheckRoll) => (r.crit === 'success' ? `10↯${r.crit_roll}` : r.crit === 'failure' ? `1↓${r.crit_roll}` : `${r.d10}`)
const checkText = (r: CheckRoll) => `${r.base} + [${die(r)}] = ${r.total}`

/** An attack from the board: the roll against the defence, then what it did to each target. */
function AttackEntry({ m, a, me }: { m: LogMessage; a: AttackResult; me: Me }) {
  const [error, setError] = useState('')
  const p = a.preview
  const cls = ['log-entry', 'log-attack', a.hit ? 'attack-hit' : 'attack-miss', a.cancelled ? 'is-cancelled' : '', m.hidden ? 'log-hidden' : ''].join(' ')
  const mode = p.autofire ? ' · autofire' : p.aimed ? ' · aimed (head)' : ''
  return (
    <div className={cls}>
      <span className="log-time">{timeHM(m.ts)}</span>
      <span className="log-user" style={{ color: m.user_color }}>{m.user_name}</span>
      <span className="log-text">⌖ {p.handle} → {p.target.name} · {p.weapon}{mode}</span>
      <span className="log-result">{a.hit ? 'HIT' : 'MISS'}</span>
      <div className="attack-body">
        <div>{p.metres} m · {checkText(a.attack)} vs {p.dv != null ? `DV ${p.dv}` : ''}{a.dodge ? `${p.dv != null ? ' / ' : ''}dodge ${checkText(a.dodge)}` : ''}</div>
        {a.damage && (
          <div>
            damage {a.damage.expr} [{a.damage.rolls.join(' ')}]{a.damage.multiplier ? ` × ${a.damage.multiplier}` : ''} = {a.damage.total}
            {a.damage.crit && <span className="attack-crit"> · CRITICAL INJURY (+5, roll on the table)</span>}
          </div>
        )}
        {a.targets.filter((t) => t.hit || t.escaped || t.resist).map((t, i) => (
          <div key={i} className="attack-target">
            ▸ {t.name}:{' '}
            {t.escaped && <>dodged out of it ({checkText(t.dodge!)})</>}
            {t.resist && <>Resist Torture/Drugs {checkText(t.resist.roll)} vs DV{t.resist.dv}: {t.resist.passed ? 'resisted' : <b>{t.resist.fail}</b>}</>}
            {t.hit && (t.hit.through > 0 || t.hit.crit
              ? <>{t.hit.effective_sp ? `SP ${t.hit.effective_sp}${t.hit.effective_sp !== t.hit.sp ? ` (half of ${t.hit.sp})` : ''}, ` : ''}<b>−{t.hit.hp_loss} HP</b>{t.hit.doubled ? ' (head ×2)' : ''}{t.hit.ablate ? ` · ${t.hit.loc} armour −1` : ''}</>
              : <>stopped by SP {t.hit.effective_sp}</>)}
            {me.is_dm && t.hp_after !== undefined && <span className="muted"> ({t.hp_after} HP left)</span>}
          </div>
        ))}
        {a.notes.filter((n) => n.startsWith('missed')).map((n) => <div key={n} className="muted">{n}</div>)}
        {a.ammo_left !== undefined && <div className="muted">{a.ammo_left} left</div>}
        {a.cancelled
          ? <div className="attack-cancelled">✕ cancelled by {a.cancelled_by ?? 'the DM'}</div>
          : me.is_dm && (
            <button className="attack-undo" onClick={() => api.undoAttack(m.id).catch((e) => setError((e as Error).message))}
              title="cancel this attack: HP, armour and ammo go back">⟲ undo</button>
          )}
        {error && <div className="log-error">{error}</div>}
      </div>
    </div>
  )
}
