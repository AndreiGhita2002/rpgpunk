import { useEffect, useState } from 'react'
import { INKS } from './grid'

/** Colour swatches plus a hex field (the map maker's inks, or any other set of swatches). */
export default function InkPicker({ value, onChange, swatches = INKS, label = 'Ink' }: {
  value: string
  onChange: (c: string) => void
  swatches?: string[]
  label?: string
}) {
  const [hex, setHex] = useState(value.slice(1).toUpperCase())
  useEffect(() => setHex(value.slice(1).toUpperCase()), [value])
  return (
    <>
      <div className="mm-inks">
        {swatches.map((c) => (
          <button key={c} className={`ink ${value === c ? 'on' : ''}`} style={{ background: c }} aria-label={`${label} ${c}`} aria-pressed={value === c}
            onClick={() => onChange(c)} />
        ))}
      </div>
      <label className="mm-hex"><span className="muted">#</span>
        <input value={hex} maxLength={6} aria-label={`${label} hex colour`} onChange={(e) => {
          const v = e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 6)
          setHex(v.toUpperCase())
          if (v.length === 6) onChange(`#${v.toLowerCase()}`)
        }} />
      </label>
    </>
  )
}
