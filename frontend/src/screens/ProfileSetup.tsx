import { useState } from 'react'
import { api } from '../api'
import type { Me } from '../types'
import { PRESET_COLORS, SlantButton, timeHM } from '../theme/primitives'
import OnboardShell from './OnboardShell'

const MAX_HANDLE = 20

/** Handle + colour with a live preview. Also reused from the main screen to edit your profile. */
export function ProfileForm({ me, onDone, submitLabel = 'CONTINUE ▸' }: {
  me: Me
  onDone: (me: Me) => void
  submitLabel?: string
}) {
  const [name, setName] = useState(me.name)
  const [color, setColor] = useState(me.color && me.color !== '#00ff9f' ? me.color : PRESET_COLORS[0])
  const [hexText, setHexText] = useState(color.slice(1).toUpperCase())
  const [error, setError] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      onDone(await api.updateMe({ name: name.trim(), color }))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const pick = (hex: string) => {
    setColor(hex)
    setHexText(hex.slice(1).toUpperCase())
  }

  return (
    <form className="profile-form" onSubmit={submit}>
      <label htmlFor="handle" className="field-label">HANDLE</label>
      <input id="handle" className="handle-input" value={name} onChange={(e) => setName(e.target.value.slice(0, MAX_HANDLE))}
        maxLength={MAX_HANDLE} autoFocus />
      <div className="field-label">COLOUR <span className="hint">· your ink, your name in the log, your token on the map</span></div>
      <div className="swatches">
        {PRESET_COLORS.map((hex) => (
          <button key={hex} type="button" className={`swatch ${color === hex ? 'swatch-on' : ''}`} style={{ background: hex }}
            aria-label={`Colour ${hex}`} aria-pressed={color === hex} onClick={() => pick(hex)} />
        ))}
        <label htmlFor="hex" className="hint">#</label>
        <input id="hex" className="hex-input" value={hexText} maxLength={6}
          onChange={(e) => {
            const v = e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 6)
            setHexText(v)
            if (v.length === 6) setColor(`#${v.toLowerCase()}`)
          }} />
      </div>
      <div className="color-preview">
        <span className="token-square" style={{ borderColor: color }} aria-hidden="true" />
        <span className="color-preview-line">
          <span className="log-time">{timeHM(Date.now() / 1000)}</span>{' '}
          <span style={{ color }}>{name.trim() || 'anon'}</span>{' '}
          <span className="muted">Interface 1d10+12 [7]</span>
        </span>
        <span className="color-preview-result">19</span>
      </div>
      {error && <div className="alert alert-error">✕ {error}</div>}
      <SlantButton type="submit" disabled={!name.trim()}>{submitLabel}</SlantButton>
    </form>
  )
}

export default function ProfileSetup({ me, onDone, onLogout }: { me: Me; onDone: (me: Me) => void; onLogout: () => void }) {
  return (
    <OnboardShell title="▸ WHO ARE YOU" footer={<button className="link-btn" onClick={onLogout}>‹ log out</button>}>
      <div className="alert-ok">✓ token accepted — first time here. Set up your handle.</div>
      <ProfileForm me={me} onDone={onDone} />
    </OnboardShell>
  )
}
