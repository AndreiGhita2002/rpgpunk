import { useState } from 'react'
import { api } from '../api'
import type { Me } from '../types'

/** Name + colour picker. Also reused from the main screen to edit your profile. */
export function ProfileForm({ me, onDone, submitLabel = 'continue' }: {
  me: Me
  onDone: (me: Me) => void
  submitLabel?: string
}) {
  const [name, setName] = useState(me.name)
  const [color, setColor] = useState(me.color || '#00ff9f')
  const [error, setError] = useState('')
  const validHex = /^#[0-9a-fA-F]{6}$/.test(color)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      onDone(await api.updateMe({ name: name.trim(), color }))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <form className="profile-form" onSubmit={submit}>
      <label>
        name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus />
      </label>
      <label>
        colour
        <span className="color-inputs">
          <input type="color" value={validHex ? color : '#000000'} onChange={(e) => setColor(e.target.value)} />
          <input value={color} onChange={(e) => setColor(e.target.value)} maxLength={7} className="hex-input" />
        </span>
      </label>
      <div className="color-preview" style={{ color: validHex ? color : undefined }}>{name || 'preview'}</div>
      <button type="submit" disabled={!name.trim() || !validHex}>{submitLabel}</button>
      {error && <p className="error">{error}</p>}
    </form>
  )
}

export default function ProfileSetup({ me, onDone }: { me: Me; onDone: (me: Me) => void }) {
  return (
    <div className="screen screen-profile">
      <h1>who are you, choom?</h1>
      <ProfileForm me={me} onDone={onDone} />
    </div>
  )
}
