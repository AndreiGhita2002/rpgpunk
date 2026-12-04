import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { Change } from '../../api'
import type { Sheet } from '../../types'

export type Commit = (changes: Change[]) => Promise<void> | void

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getPath(obj: any, path: string): any {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

export const num = (v: unknown) => {
  const n = parseInt(String(v ?? ''), 10)
  return Number.isFinite(n) ? n : 0
}

/** Sheet paths a PDF import wasn't sure about; every Field on one of them outlines itself. */
export const FlagContext = createContext<Set<string>>(new Set())

/** Text / number input bound to a sheet path; commits on blur or Enter. */
export function Field({ path, sheet, commit, type = 'text', placeholder, className = '', label }: {
  path: string
  sheet: Sheet
  commit: Commit
  type?: 'text' | 'number' | 'textarea'
  placeholder?: string
  className?: string
  label?: string
}) {
  const value = getPath(sheet, path)
  const shown = value ?? ''
  const flagged = useContext(FlagContext).has(path)
  const [draft, setDraft] = useState(String(shown))
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setDraft(String(shown))
  }, [shown, focused])

  const save = () => {
    setFocused(false)
    const next = type === 'number' ? (draft.trim() === '' ? 0 : parseInt(draft, 10) || 0) : draft
    if (next !== value && !(value == null && next === '')) commit([{ path, value: next }])
  }
  const common = {
    className: `field field-${type} ${className}${flagged ? ' flagged' : ''}`,
    'aria-invalid': flagged || undefined,
    title: flagged ? 'read from the PDF — check this' : undefined,
    value: draft,
    placeholder,
    'aria-label': label ?? placeholder ?? path,
    'data-path': path,
    onFocus: () => setFocused(true),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: save,
  }
  if (type === 'textarea') return <textarea {...common} rows={3} />
  return (
    <input {...common} type={type === 'number' ? 'number' : 'text'}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
  )
}

/** Textarea that saves itself 1s after you stop typing (and on blur). */
export function AutoText({ id, path, sheet, commit, rows = 6, label, readOnly }: {
  id?: string
  path: string
  sheet: Sheet
  commit: Commit
  rows?: number
  label: string
  readOnly?: boolean
}) {
  const value = String(getPath(sheet, path) ?? '')
  const flagged = useContext(FlagContext).has(path)
  const [draft, setDraft] = useState(value)
  const [dirty, setDirty] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!dirty) setDraft(value)
  }, [value, dirty])
  const save = (text: string) => {
    window.clearTimeout(timer.current)
    setDirty(false)
    if (text !== value) commit([{ path, value: text }])
  }
  return (
    <textarea id={id} className={`field field-textarea autotext${flagged ? ' flagged' : ''}`} rows={rows} value={draft} aria-label={label} data-path={path}
      readOnly={readOnly}
      onChange={(e) => {
        const t = e.target.value
        setDraft(t)
        setDirty(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => save(t), 1000)
      }}
      onBlur={() => dirty && save(draft)} />
  )
}

/**
 * −/+ steppers that show the new value at once but write one edit 400ms after the last click
 * (clicking + five times = one PATCH, one edit-log row).
 */
export function usePending(commit: Commit) {
  const [pending, setPending] = useState<Record<string, number>>({})
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const timers = useRef<Record<string, number>>({})
  useEffect(() => () => Object.values(timers.current).forEach((t) => window.clearTimeout(t)), [])

  const value = (path: string, current: number) => pending[path] ?? current
  const bump = (path: string, current: number, delta: number, min = -999, max = 999) => {
    const next = Math.max(min, Math.min(max, (pendingRef.current[path] ?? current) + delta))
    pendingRef.current = { ...pendingRef.current, [path]: next }
    setPending(pendingRef.current)
    window.clearTimeout(timers.current[path])
    timers.current[path] = window.setTimeout(async () => {
      try {
        if (next !== current) await commit([{ path, value: next }])
      } finally {
        const { [path]: _, ...rest } = pendingRef.current // eslint-disable-line @typescript-eslint/no-unused-vars
        pendingRef.current = rest
        setPending(rest)
      }
    }, 400)
  }
  return { value, bump }
}

export type Pending = ReturnType<typeof usePending>

export function Stepper({ path, current, pending, label, min = 0, max = 999, className = '' }: {
  path: string
  current: number
  pending: Pending
  label: string
  min?: number
  max?: number
  className?: string
}) {
  return (
    <span className={`stepper ${className}`}>
      <button type="button" aria-label={`Decrease ${label}`} onClick={() => pending.bump(path, current, -1, min, max)}>−</button>
      <button type="button" aria-label={`Increase ${label}`} onClick={() => pending.bump(path, current, 1, min, max)}>+</button>
    </span>
  )
}

/** "+ add" / "✕" helpers for list sections. */
export function addRow(commit: Commit, path: string, list: unknown[] | undefined, row: unknown) {
  return commit([{ path: `${path}.${list?.length ?? 0}`, value: row }])
}
export function removeRow(commit: Commit, path: string, index: number) {
  return commit([{ path: `${path}.${index}`, delete: true }])
}
