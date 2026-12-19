import { useState } from 'react'
import { api } from '../api'
import { getSfxVolume, playSounds, setSfxVolume } from '../shots'
import { DoubleFrame } from '../theme/primitives'
import type { BoardSettings, CharacterSummary, Me, Sheet, User } from '../types'
import CrewPanel, { ColorField, NameField } from './CrewPanel'
import ImportDialog from './ImportDialog'

/**
 * SETTINGS (everyone), one page: client options (your handle and colour, and this browser's view
 * options); for the DM also the table's rules (everyone plays by them), the crew & access tokens, and
 * IMPORT PC (a new PC from sheet JSON).
 */
export default function SettingsDialog({ me, users, characters, settings, setSettings, showGrid, setShowGrid, onMeChange, onImported, onClose }: {
  me: Me
  users: User[]
  characters: CharacterSummary[]
  settings: BoardSettings
  setSettings: (s: BoardSettings) => void
  showGrid: boolean
  setShowGrid: (v: boolean) => void
  onMeChange: (me: Me) => void
  /** IMPORT PC made a character: show its sheet */
  onImported: (c: Sheet) => void
  onClose: () => void
}) {
  const [error, setError] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [sfx, setSfx] = useState(getSfxVolume)
  const save = (fields: Partial<BoardSettings>) => {
    setError('')
    api.boardSettings(fields).then(setSettings).catch((e) => setError((e as Error).message))
  }
  const saveMe = (fields: { name?: string; color?: string }) => {
    setError('')
    return api.updateMe(fields).then(onMeChange).catch((e) => {
      setError((e as Error).message)
      throw e
    })
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <DoubleFrame className="settings-dialog" accent="var(--yellow)" title="SETTINGS"
          right={<button className="frame-close" onClick={onClose} aria-label="Close">✕</button>}>
          <div className="settings-body" role="dialog" aria-label="Settings">
            <section className="settings-section settings-client">
              <h3 className="settings-heading">CLIENT OPTIONS</h3>
              <div className="settings-me" role="group" aria-label="Your handle and colour">
                <span className="settings-me-handle">
                  <span className="hint">handle</span>
                  <NameField u={me} onSave={(name) => saveMe({ name })} />
                </span>
                <ColorField u={me} onSave={(color) => saveMe({ color })} />
              </div>
              <label className="settings-option">
                <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />
                <span>board grid<span className="hint"> · the faint grid lines on the board (snapping applies either way)</span></span>
              </label>
              <label className="settings-option settings-sfx">
                <input type="range" min={0} max={1} step={0.05} value={sfx}
                  onChange={(e) => { setSfx(Number(e.target.value)); setSfxVolume(Number(e.target.value)) }}
                  onPointerUp={() => playSounds([{ at: 0, sample: 'pistol-1' }])} />
                <span>sound effects {Math.round(sfx * 100)}%<span className="hint"> · gunshots and blasts in this browser (0 = off){settings.weapon_sounds ? '' : ' · the DM has weapon sounds off'}</span></span>
              </label>
            </section>

            {me.is_dm && (
              <section className="settings-section settings-dm">
                <h3 className="settings-heading">DM OPTIONS</h3>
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
                <label className="settings-option">
                  <select className="settings-select" value={settings.hp_bars} aria-label="Who sees health bars"
                    onChange={(e) => save({ hp_bars: e.target.value as BoardSettings['hp_bars'] })}>
                    <option value="owners">owners only</option>
                    <option value="everyone">everyone</option>
                  </select>
                  <span>health bars<span className="hint"> · on tokens, besides you: only the token's own player (their PC, their hireling), or every player</span></span>
                </label>
                <label className="settings-option">
                  <input type="checkbox" checked={settings.weapon_sounds} onChange={(e) => save({ weapon_sounds: e.target.checked })} />
                  <span>weapon sounds<span className="hint"> · gunshots and blasts for everyone at the table, you included (off: shots are still drawn, silently)</span></span>
                </label>
              </section>
            )}
            {error && <div className="alert alert-error">✕ {error}</div>}

            {me.is_dm && (
              <section className="settings-section settings-crew">
                <h3 className="settings-heading">CREW &amp; ACCESS TOKENS</h3>
                <div className="settings-option settings-import">
                  <button className="import-pc-btn" onClick={() => setImportOpen(true)}>IMPORT PC</button>
                  <span className="hint">a new character from sheet JSON, for a player (they skip character creation) or kept by you</span>
                </div>
                <CrewPanel me={me} users={users} characters={characters} />
              </section>
            )}
          </div>
        </DoubleFrame>
        {/* inside the frame's wrapper, so clicks in the import dialog don't close SETTINGS */}
        {importOpen && me.is_dm && (
          <ImportDialog users={users} characters={characters} onClose={() => setImportOpen(false)} onDone={onImported} />
        )}
      </div>
    </div>
  )
}
