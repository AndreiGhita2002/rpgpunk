import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { LogMessage, Me, RollResult } from '../types'

const DICE = [4, 6, 8, 10, 12, 20, 100]

/** Right drawer: chat + dice. Typing "/r 2d6+1" (or "/roll") in chat rolls dice. */
export default function LogDrawer({ me, messages, hidden }: { me: Me; messages: LogMessage[]; hidden: boolean }) {
  const [text, setText] = useState('')
  const [count, setCount] = useState(1)
  const [sides, setSides] = useState(10)
  const [mod, setMod] = useState(0)
  const [hiddenRoll, setHiddenRoll] = useState(false)
  const [error, setError] = useState('')
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length])

  const run = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    }
  }

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    const t = text.trim()
    if (!t) return
    const m = t.match(/^\/r(?:oll)?\s+(.+)$/i)
    setText('') // clear now so anything typed while sending isn't wiped; restore on failure
    const ok = await run(() => (m ? api.roll(m[1], { hidden: me.is_dm && hiddenRoll }) : api.chat(t)))
    if (!ok) setText((cur) => cur || t)
  }

  const builderExpr = `${count}d${sides}${mod > 0 ? `+${mod}` : mod < 0 ? mod : ''}`

  return (
    <aside className={`drawer drawer-right log-drawer ${hidden ? 'drawer-hidden' : ''}`}>
      <ol className="log-messages">
        {messages.map((m) => <LogEntry key={m.id} m={m} />)}
        <div ref={endRef} />
      </ol>

      <div className="dice-builder">
        <input type="number" min={1} max={100} value={count} onChange={(e) => setCount(Math.max(1, +e.target.value || 1))} />
        <select value={sides} onChange={(e) => setSides(+e.target.value)}>
          {DICE.map((d) => <option key={d} value={d}>d{d}</option>)}
        </select>
        <input type="number" value={mod} onChange={(e) => setMod(parseInt(e.target.value) || 0)} title="modifier" />
        <button onClick={() => run(() => api.roll(builderExpr, { hidden: me.is_dm && hiddenRoll }))}>roll {builderExpr}</button>
        {me.is_dm && (
          <label><input type="checkbox" checked={hiddenRoll} onChange={(e) => setHiddenRoll(e.target.checked)} /> hidden</label>
        )}
      </div>

      <form className="chat-form" onSubmit={send}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="message, or /r 2d6+1" maxLength={2000} />
        <button type="submit">send</button>
      </form>
      {error && <p className="error">{error}</p>}
    </aside>
  )
}

function LogEntry({ m }: { m: LogMessage }) {
  const time = new Date(m.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return (
    <li className={`log-entry log-${m.type} ${m.hidden ? 'log-hidden' : ''}`}>
      <span className="log-time">{time}</span>{' '}
      <span className="log-user" style={{ color: m.user_color }}>{m.user_name}</span>{' '}
      {m.type === 'chat' && <span className="log-text">{m.text}</span>}
      {m.type === 'roll' && (m.roll ? <RollView r={m.roll} hidden={m.hidden} /> : <span className="log-text">made a hidden roll</span>)}
    </li>
  )
}

function RollView({ r, hidden }: { r: RollResult; hidden: boolean }) {
  const detail = r.check
    ? `d10 ${r.check.d10}${r.check.crit_roll != null ? ` ${r.check.crit === 'success' ? '+' : '−'} ${r.check.crit_roll}` : ''} + ${r.check.base}`
    : (r.terms ?? [])
        .map((t, i) => `${i === 0 ? (t.sign < 0 ? '−' : '') : t.sign < 0 ? ' − ' : ' + '}${t.rolls ? `[${t.rolls.join(', ')}]` : t.constant}`)
        .join('')
  return (
    <span className="log-roll">
      {hidden && <span className="log-hidden-tag">(hidden) </span>}
      {r.label && <span className="roll-label">{r.label} </span>}
      <span className="roll-expr">{r.expr}</span>: <span className="roll-detail">{detail}</span> = <strong className="roll-total">{r.total}</strong>
      {r.check?.crit && <span className={`roll-crit crit-${r.check.crit}`}> critical {r.check.crit}!</span>}
    </span>
  )
}
