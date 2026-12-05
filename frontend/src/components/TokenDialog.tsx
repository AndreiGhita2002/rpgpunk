import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api'
import type { TokenPreset } from '../types'
import { DoubleFrame } from '../theme/primitives'

const COLORS = ['#ff2a6d', '#ffd319', '#00f0ff', '#05ffa1', '#ff87d7', '#b967ff', '#ff8c1a', '#e6e1f0']
const QUICK = ['☠', '💀', '👹', '🤖', '🛸', '🐀', '🐺', '🕷', '👮', '🥷', '🧟', '👁', '⚡', '🔥', '💣', '⚙', '🚗', '📦', '★', '✚']

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
const IS_WIN = /Win/.test(navigator.platform || navigator.userAgent)
const PICKER_KEYS = IS_MAC ? '⌃⌘Space (or fn / 🌐 E)' : IS_WIN ? 'Win + .' : null

/** The last character the user typed or picked: one grapheme, so ZWJ emoji and flags stay whole. */
function lastGrapheme(s: string): string {
  const parts = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s.trim()), (g) => g.segment)
  return parts[parts.length - 1] ?? ''
}

/**
 * DM: make (or edit) a reusable NPC token for the NPCS tray: a name, any unicode glyph as its
 * icon (the OS emoji picker works in the icon box) and a colour. Placed tokens copy the look.
 */
export default function TokenDialog({ preset, onClose }: { preset?: TokenPreset; onClose: () => void }) {
  const [label, setLabel] = useState(preset?.label ?? '')
  const [icon, setIcon] = useState(preset?.icon ?? '')
  const [color, setColor] = useState(preset?.color ?? COLORS[0])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const iconRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    iconRef.current?.focus()
    iconRef.current?.select()
  }, [])

  const save = async () => {
    if (!icon) return
    setBusy(true)
    setError('')
    try {
      const fields = { label: label.trim(), icon, color }
      if (preset) await api.editTokenPreset(preset.id, fields)
      else await api.createTokenPreset(fields)
      onClose()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  // portalled: the dock it opens from would trap a fixed backdrop
  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <DoubleFrame
          className="token-dialog"
          accent="var(--yellow)"
          title={preset ? `EDIT TOKEN ${preset.label || preset.icon}` : 'NEW NPC TOKEN'}
          right={<button className="frame-close" onClick={onClose} aria-label="Close">✕</button>}
        >
          <form className="token-dialog-body" role="dialog" aria-label="NPC token"
            onSubmit={(e) => { e.preventDefault(); save() }}
            onKeyDown={(e) => e.key === 'Escape' && onClose()}>
            <div className="token-dialog-top">
              <div className="token token-enemy token-dialog-preview" style={{ borderColor: color, color }} aria-hidden="true">
                {icon || '?'}
              </div>
              <div className="token-dialog-fields">
                <label className="token-dialog-field">
                  <span>icon</span>
                  <input ref={iconRef} className="token-dialog-icon" value={icon} aria-label="Token icon"
                    placeholder="☠" autoComplete="off" spellCheck={false}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => setIcon(lastGrapheme(e.target.value))} />
                </label>
                <p className="hint token-dialog-hint">
                  {PICKER_KEYS ? <>any unicode — <kbd>{PICKER_KEYS}</kbd> opens the emoji picker here</> : 'any unicode — type or paste one'}
                </p>
                <label className="token-dialog-field">
                  <span>name</span>
                  <input value={label} maxLength={40} placeholder="ganger" onChange={(e) => setLabel(e.target.value)} />
                </label>
              </div>
            </div>
            <div className="token-dialog-quick" role="group" aria-label="Quick icons">
              {QUICK.map((q) => (
                <button key={q} type="button" className={`token-dialog-glyph ${icon === q ? 'on' : ''}`} aria-pressed={icon === q}
                  onClick={() => setIcon(q)}>{q}</button>
              ))}
            </div>
            <div className="token-dialog-colors" role="group" aria-label="Token colour">
              {COLORS.map((c) => (
                <button key={c} type="button" className={`ink ${color === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Colour ${c}`}
                  aria-pressed={color === c} onClick={() => setColor(c)} />
              ))}
              <label className={`ink ink-custom ${COLORS.includes(color) ? '' : 'on'}`} title="any colour"
                style={COLORS.includes(color) ? undefined : { background: color }}>
                <span className="sr-only">Custom token colour</span>
                <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
              </label>
              <span className="dock-ink-hex">{color}</span>
            </div>
            {error && <div className="alert alert-error">✕ {error}</div>}
            <div className="token-dialog-actions">
              <span className="hint">{preset ? 'tokens already on the board keep their old look' : 'lands in the NPCS tray: drag it onto the board'}</span>
              <button type="submit" className="btn-cyan" disabled={!icon || busy}>{busy ? 'saving…' : preset ? 'SAVE ▸' : 'ADD ▸'}</button>
            </div>
          </form>
        </DoubleFrame>
      </div>
    </div>,
    document.body,
  )
}
