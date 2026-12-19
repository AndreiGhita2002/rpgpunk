import { useEffect, useRef, useState } from 'react'
import type { Resource } from '../types'
import { SectionRule } from '../theme/primitives'
import { FLOORS, INKS, type MapKind } from './grid'
import InkPicker from './InkPicker'

/** dark grounds for a floor's background */
const GROUNDS = [...new Set(Object.values(FLOORS).map((f) => f.bg))]

/** A small square showing how a floor / prop type looks (palette swatches and the editor's preview). */
export function KindSwatch({ kind }: { kind: Pick<MapKind, 'layer' | 'glyph' | 'fg' | 'bg' | 'image'> }) {
  const image = kind.image ? `url(/api/files/${kind.image})` : undefined
  if (kind.layer === 'floor') {
    return (
      <span className="mm-floor-sw" style={{ backgroundColor: kind.bg, backgroundImage: image, backgroundSize: 'cover', color: kind.fg, borderColor: kind.fg }}>
        {kind.glyph}
      </span>
    )
  }
  return <span className="mm-prop-sw" style={{ color: kind.fg, backgroundImage: image, backgroundSize: 'contain', backgroundRepeat: 'no-repeat', backgroundPosition: 'center' }}>{kind.glyph}</span>
}

/**
 * Make or change one of the DM's own floor / prop types (shared by every map): a name, a glyph and its colours, a
 * library picture drawn over the cell, and (props) whether it blocks like a crate.
 */
export default function KindEditor({ kind, isNew, uses, otherMaps, images, onSave, onCancel, onDelete }: {
  kind: MapKind
  isNew: boolean
  /** cells painted with it on this map */
  uses: number
  /** other saved maps that use it */
  otherMaps: number
  /** the library's images */
  images: Resource[]
  onSave: (k: MapKind) => void | Promise<void>
  onCancel: () => void
  onDelete: () => void
}) {
  const [draft, setDraft] = useState<MapKind>(kind)
  const box = useRef<HTMLDivElement>(null)
  // (a block: scrollIntoView returns a promise in newer browsers, which React would take for a cleanup)
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  const set = (patch: Partial<MapKind>) => setDraft((d) => ({ ...d, ...patch }))
  const floor = draft.layer === 'floor'
  const what = floor ? 'floor' : 'prop'
  return (
    <div ref={box} className={`mm-selected mm-kind-editor mm-kind-editor-${what}`} role="group" aria-label={`${isNew ? 'New' : 'Edit'} ${what} type`}>
      <div className="mm-selected-head mm-kind-editor-head">
        <KindSwatch kind={draft} />
        <span>{isNew ? `NEW ${what.toUpperCase()} TYPE` : `EDIT · ${kind.label}`}</span>
      </div>
      <label className="mm-field">
        <span className="hint">name</span>
        <input value={draft.label} maxLength={40} autoFocus aria-label="Type name" placeholder={floor ? 'e.g. Toxic sludge' : 'e.g. Van'}
          onChange={(e) => set({ label: e.target.value })} />
      </label>
      <label className="mm-field mm-kind-glyph">
        <span className="hint">glyph <span className="muted">· a character or two, or an emoji; can be empty</span></span>
        <input value={draft.glyph} maxLength={4} aria-label="Glyph" onChange={(e) => set({ glyph: e.target.value.replace(/\s/g, '') })} />
      </label>
      {floor && (
        <>
          <SectionRule title="GROUND" />
          <InkPicker value={draft.bg ?? GROUNDS[0]} swatches={GROUNDS} label="Ground" onChange={(c) => set({ bg: c })} />
        </>
      )}
      <SectionRule title={floor ? 'GLYPH COLOUR' : 'COLOUR'} />
      <InkPicker value={draft.fg} swatches={[...INKS, '#a79fbf']} label="Glyph" onChange={(c) => set({ fg: c })} />
      <label className="mm-field mm-kind-image">
        <span className="hint">picture <span className="muted">· {floor ? 'fills the cell' : 'drawn in the cell'}, under the glyph</span></span>
        <select value={draft.image ?? ''} aria-label="Picture" onChange={(e) => set({ image: e.target.value || undefined })}>
          <option value="">— none —</option>
          {images.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          {draft.image && !images.some((r) => r.id === draft.image) && <option value={draft.image}>(not in the library)</option>}
        </select>
      </label>
      {!floor && (
        <label className={`mm-check mm-kind-solid ${draft.solid ? 'on' : ''}`} title="blocks movement, and gives cover to a shot over it">
          <input type="checkbox" checked={!!draft.solid} onChange={(e) => set({ solid: e.target.checked })} />
          {draft.solid ? 'solid · blocks, gives cover' : 'flat · walk over it'}
        </label>
      )}
      {!isNew && otherMaps > 0 && (
        <p className="hint mm-kind-shared">Shared: {otherMaps} other map{otherMaps === 1 ? ' uses' : 's use'} it. Saving changes it there too, on the board as well.</p>
      )}
      <div className="mm-text-actions mm-kind-actions">
        <button className="mm-kind-save" onClick={() => onSave({ ...draft, label: draft.label.trim() || 'Custom' })}>✓ {isNew ? 'add' : 'save'}</button>
        <button onClick={onCancel}>cancel</button>
        {!isNew && (
          <button className="btn-danger mm-kind-delete" title="removes it from the library and clears its cells on every map"
            onClick={() => {
              const where = [uses && `${uses} cell${uses === 1 ? '' : 's'} on this map`, otherMaps && `${otherMaps} other saved map${otherMaps === 1 ? '' : 's'}`].filter(Boolean)
              const msg = `Delete ${kind.label} from your tile types?` + (where.length ? ` It's used on ${where.join(' and ')}; those cells will be cleared.` : '') + ' This can\'t be undone.'
              if (confirm(msg)) onDelete()
            }}>⌫ delete</button>
        )}
      </div>
    </div>
  )
}
