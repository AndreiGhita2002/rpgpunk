import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { LogMessage, Me, RollResult } from '../types'
import { timeHM } from '../theme/primitives'

const DICE = [4, 6, 8, 10, 12, 20, 100]
const dieName = (n: number) => (n === 100 ? 'd%' : `d${n}`)
export const PAGE = 100

/**
 * Right drawer: the game log (GameLog in the design canvas). One input does chat and rolls:
 * "/r 2d10+5" rolls, anything else is chat. Dice chips fill the input; clicking the same chip
 * again adds a die.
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

  const fail = (msg: string) => {
    setError(msg)
    setShake(true)
  }

  const send = async () => {
    setError('')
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
        {messages.map((m) => <LogEntry key={m.id} m={m} />)}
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
            placeholder="› chat, or /r 2d10+5" maxLength={2000} autoComplete="off" />
          <button type="submit" className="send-btn">{isRoll ? 'ROLL' : 'SEND'}</button>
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
