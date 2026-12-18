import { useState } from 'react'
import { api } from '../api'
import { DoubleFrame } from '../theme/primitives'
import type { BoardSettings, CharacterSummary, Me, User } from '../types'
import CrewPanel from './CrewPanel'

type Tab = 'CLIENT' | 'DM'

/**
 * SETTINGS (everyone): client options are this browser's own; DM options are the table's rules
 * (everyone plays by them) and the crew & access tokens.
 */
export default function SettingsDialog({ me, users, characters, settings, setSettings, showGrid, setShowGrid, onClose }: {
  me: Me
  users: User[]
  characters: CharacterSummary[]
  settings: BoardSettings
  setSettings: (s: BoardSettings) => void
  showGrid: boolean
  setShowGrid: (v: boolean) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<Tab>('CLIENT')
  const [error, setError] = useState('')
  const save = (fields: Partial<BoardSettings>) => {
    setError('')
    api.boardSettings(fields).then(setSettings).catch((e) => setError((e as Error).message))
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <DoubleFrame className="settings-dialog" accent="var(--yellow)" title="SETTINGS"
          right={<button className="frame-close" onClick={onClose} aria-label="Close">✕</button>}>
          <div className="settings-body" role="dialog" aria-label="Settings">
            {me.is_dm && (
              <div className="settings-tabs" role="tablist">
                {(['CLIENT', 'DM'] as Tab[]).map((t) => (
                  <button key={t} role="tab" aria-selected={tab === t} className={`settings-tab ${tab === t ? 'on' : ''}`} onClick={() => setTab(t)}>
                    {t === 'CLIENT' ? 'CLIENT OPTIONS' : 'DM OPTIONS'}
                  </button>
                ))}
              </div>
            )}

            {tab === 'CLIENT' && (
              <section className="settings-section settings-client">
                {!me.is_dm && <h3 className="settings-heading">CLIENT OPTIONS</h3>}
                <p className="hint">Just for you, on this browser.</p>
                <label className="settings-option">
                  <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />
                  <span>board grid<span className="hint"> · the faint grid lines on the board (snapping applies either way)</span></span>
                </label>
              </section>
            )}

            {tab === 'DM' && me.is_dm && (
              <>
                <section className="settings-section settings-dm">
                  <p className="hint">The table's rules: they apply to everyone.</p>
                  <label className="settings-option">
                    <input type="checkbox" checked={settings.snap_tokens} onChange={(e) => save({ snap_tokens: e.target.checked })} />
                    <span>snap tokens to map<span className="hint"> · tokens dropped on a map land in the centre of a cell</span></span>
                  </label>
                  <label className="settings-option">
                    <input type="checkbox" checked={settings.diagonal_sqrt2} onChange={(e) => save({ diagonal_sqrt2: e.target.checked })} />
                    <span>diagonals cost √2<span className="hint"> · a diagonal step is 1.41 squares when moving and measuring range (off: 1, by the book)</span></span>
                  </label>
                  <label className="settings-option">
                    <span className="settings-number">
                      −<input type="number" min={0} max={10} value={settings.cover_penalty}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          if (Number.isInteger(v) && v >= 0 && v <= 10) save({ cover_penalty: v })
                        }} />
                    </span>
                    <span>cover penalty<span className="hint"> · taken off a shot through cover (low walls, crates, cars...)</span></span>
                  </label>
                  {error && <div className="alert alert-error">✕ {error}</div>}
                </section>
                <section className="settings-section settings-crew">
                  <h3 className="settings-heading">CREW &amp; ACCESS TOKENS</h3>
                  <CrewPanel me={me} users={users} characters={characters} />
                </section>
              </>
            )}
          </div>
        </DoubleFrame>
      </div>
    </div>
  )
}
