import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../../api'
import type { NpcBox as NpcBoxData, NpcTemplate, Sheet, Threat } from '../../types'
import { DoubleFrame, timeHM } from '../../theme/primitives'
import { THREAT_NAMES } from './NpcCard'

const ORDER: Threat[] = ['mook', 'lieutenant', 'miniboss', 'boss']
type Sort = 'threat' | 'recent' | 'name'
const SORT_KEY = 'rpgpunk.npcBoxSort'

function ago(ts: number | null) {
  if (!ts) return 'never used'
  const days = Math.floor((Date.now() / 1000 - ts) / 86400)
  return days < 1 ? `used ${timeHM(ts)}` : days === 1 ? 'used yesterday' : `used ${days} days ago`
}

/**
 * The NPC Box (DM): every NPC template, from the book or saved by the DM. Click one to bring a new
 * NPC of it into the world (into the NPC list and the NPCS tray, ready to drag onto the board).
 */
export default function NpcBox({ version, onClose, onSpawned }: {
  /** bumps when templates change (someone saved, renamed or used one) */
  version: number
  onClose: () => void
  onSpawned: (s: Sheet) => void
}) {
  const [data, setData] = useState<NpcBoxData | null>(null)
  const [tab, setTab] = useState<'book' | 'dm'>('book')
  const [sort, setSort] = useState<Sort>(() => {
    try { return (localStorage.getItem(SORT_KEY) as Sort) || 'threat' } catch { return 'threat' }
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  useEffect(() => {
    api.npcTemplates().then(setData).catch((e) => setError(e.message))
  }, [version])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const setSortSaved = (s: Sort) => {
    setSort(s)
    try { localStorage.setItem(SORT_KEY, s) } catch { /* ignore */ }
  }

  const list = useMemo(() => {
    const ts = (data?.templates ?? []).filter((t) => t.source === tab)
    const byName = (a: NpcTemplate, b: NpcTemplate) => a.name.localeCompare(b.name)
    if (sort === 'name') return [...ts].sort(byName)
    if (sort === 'recent') return [...ts].sort((a, b) => (b.last_used ?? 0) - (a.last_used ?? 0) || byName(a, b))
    return [...ts].sort((a, b) => ORDER.indexOf(a.threat) - ORDER.indexOf(b.threat) || a.hp - b.hp || byName(a, b))
  }, [data, tab, sort])

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setError('')
    setBusy(key)
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const spawn = (id?: string) => run(id ?? 'blank', async () => onSpawned(await api.spawnNpc(id)))
  const saved = (data?.templates ?? []).filter((t) => t.source === 'dm').length

  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <DoubleFrame className="npc-box" accent="var(--magenta)" title="NPC BOX"
          right={<button className="frame-close" onClick={onClose} aria-label="Close">✕</button>}>
          <div className="npc-box-body" role="dialog" aria-label="NPC Box">
            <div className="npc-box-bar">
              <div className="npc-box-tabs" role="tablist">
                <button role="tab" aria-selected={tab === 'book'} className={tab === 'book' ? 'on' : ''} onClick={() => setTab('book')}>FROM THE BOOK</button>
                <button role="tab" aria-selected={tab === 'dm'} className={tab === 'dm' ? 'on' : ''} onClick={() => setTab('dm')}>SAVED{saved ? ` · ${saved}` : ''}</button>
              </div>
              <label className="npc-box-sort">sort{' '}
                <select value={sort} onChange={(e) => setSortSaved(e.target.value as Sort)}>
                  <option value="threat">threat level</option>
                  <option value="recent">last used</option>
                  <option value="name">name</option>
                </select>
              </label>
            </div>
            {error && <div className="alert alert-error">✕ {error}</div>}
            <ul className="npc-box-list">
              {list.map((t) => (
                <li key={t.id} className={`npc-tpl threat-${t.threat}`}>
                  <button className="npc-tpl-main" disabled={!!busy} onClick={() => spawn(t.id)} title={`bring a new ${t.name} into the world`}>
                    <span className="npc-tpl-face">{t.image ? <img src={t.image} alt="" /> : t.name.charAt(0)}</span>
                    <span className="npc-tpl-ident">
                      <span className="npc-tpl-name">{t.name}{busy === t.id ? ' …' : ''}</span>
                      <span className="npc-tpl-sub">
                        <span className={`npc-threat threat-${t.threat}`}>{THREAT_NAMES[t.threat]}</span>
                        {t.type !== t.name && <span>{t.type}</span>}
                        <span>HP {t.hp}</span>
                        <span>SP {t.sp.head}/{t.sp.body}{t.armor ? ` ${t.armor}` : ''}</span>
                      </span>
                      <span className="npc-tpl-weapons">{t.weapons.join(' · ') || 'unarmed'}</span>
                    </span>
                    <span className="npc-tpl-used">{t.page ? `p.${t.page} · ` : ''}{ago(t.last_used)}{t.uses ? ` · ×${t.uses}` : ''}</span>
                  </button>
                  {t.source === 'dm' && (
                    <span className="npc-tpl-actions">
                      <button aria-label={`Rename ${t.name}`} title="rename" onClick={() => {
                        const n = prompt('Rename template', t.name)
                        if (n) run(t.id, () => api.renameNpcTemplate(t.id, n))
                      }}>✎</button>
                      <button className="danger" aria-label={`Delete ${t.name}`} title="delete the template (NPCs made from it stay)"
                        onClick={() => confirm(`Delete the ${t.name} template? NPCs made from it stay.`) && run(t.id, () => api.deleteNpcTemplate(t.id))}>✕</button>
                    </span>
                  )}
                </li>
              ))}
              {data && !list.length && (
                <li className="hint">{tab === 'dm' ? 'nothing saved yet: ✎ an NPC card and press ⧉ save as template' : 'no templates'}</li>
              )}
            </ul>
            <div className="npc-box-foot">
              <button className="npc-box-blank" disabled={!!busy} onClick={() => spawn()}>+ BLANK NPC</button>
              <span className="hint">click a template to add a new NPC to the list; drag it onto the board from its card or the NPCS tray</span>
            </div>
          </div>
        </DoubleFrame>
      </div>
    </div>,
    document.body,
  )
}
