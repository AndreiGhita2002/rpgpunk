/**
 * Frame primitives of the Netrunner HUD look. Styling lives in theme/hud.css under the class
 * names used here, so they can be restyled without touching components.
 */
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react'

/** `═ TITLE ═════…` section heading; the trailing rule fills the width. */
export function SectionRule({ title, right, className = '' }: { title: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={`section-rule ${className}`}>
      <span className="section-rule-title">═ {title} </span>
      <span className="section-rule-line" aria-hidden="true" />
      {right != null && <span className="section-rule-right">{right}</span>}
    </div>
  )
}

/** N equal segments, the first `filled` in `color`, the rest empty. */
export function SegBar({ value, max, segments = 10, color, className = '' }: {
  value: number
  max: number
  segments?: number
  color?: string
  className?: string
}) {
  const filled = max > 0 ? Math.round((Math.max(0, Math.min(value, max)) / max) * segments) : 0
  return (
    <div className={`seg-bar ${className}`} style={{ gridTemplateColumns: `repeat(${segments}, minmax(0, 1fr))` }}
      role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      {Array.from({ length: segments }, (_, i) => (
        <span key={i} className={i < filled ? 'seg seg-on' : 'seg'} style={i < filled && color ? { background: color } : undefined} />
      ))}
    </div>
  )
}

/** 8×10 blocks for ammo and armour SP. */
export function Pips({ value, max, color, limit = 30 }: { value: number; max: number; color?: string; limit?: number }) {
  const n = Math.max(0, Math.min(max, limit))
  return (
    <span className="pips" aria-label={`${value} of ${max}`}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={i < value ? 'pip pip-on' : 'pip'} style={i < value && color ? { background: color } : undefined} />
      ))}
    </span>
  )
}

/** Primary action with the slanted (parallelogram) cut: JACK IN, ROLL, CONTINUE. */
export function SlantButton({ className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...rest} className={`slant-btn ${className}`} />
}

/** A panel framed with a 3px double rule and an optional solid title bar. */
export function DoubleFrame({ title, right, accent, cut, className = '', style, children }: {
  title?: ReactNode
  right?: ReactNode
  accent?: string
  /** cut two opposite corners off (login panel) */
  cut?: boolean
  className?: string
  style?: CSSProperties
  children: ReactNode
}) {
  const s = accent ? ({ ...style, '--frame': accent } as CSSProperties) : style
  return (
    <section className={`double-frame ${cut ? 'cut-corners' : ''} ${className}`} style={s}>
      {title != null && (
        <header className="frame-title">
          <span>{title}</span>
          {right != null && <span>{right}</span>}
        </header>
      )}
      {children}
    </section>
  )
}

/** The RPG//PUNK wordmark. */
export function Wordmark({ big }: { big?: boolean }) {
  return <span className={`wordmark ${big ? 'wordmark-big' : ''}`}>RPG//PUNK</span>
}

/** Format a raw token as XXXX-XXXX-XXXX-XXXX (keeps the typed case; the server ignores case). */
export function formatToken(raw: string) {
  const t = raw.replace(/[^A-Za-z0-9]/g, '').slice(0, 16)
  return t.match(/.{1,4}/g)?.join('-') ?? ''
}

export const PRESET_COLORS = ['#ff87d7', '#87d7ff', '#d7ff87', '#ffd319', '#ff2a6d', '#00f0ff', '#05ffa1', '#b48cff']

export function timeHM(ts: number) {
  const d = new Date(ts * 1000)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
