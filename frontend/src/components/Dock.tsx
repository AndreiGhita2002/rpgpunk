import { useState } from 'react'
import { api } from '../api'
import type { Me, Resource, Stroke } from '../types'
import { RESOURCE_MIME, type Tool } from './Board'

interface Props {
  me: Me
  tool: Tool | null
  setTool: (t: Tool | null) => void
  drawColor: string
  setDrawColor: (c: string) => void
  drawWidth: number
  setDrawWidth: (w: number) => void
  resources: Resource[]
  strokes: Stroke[]
  onOpenAdmin: () => void
  onOpenSheet: (characterId: string) => void
}

/** Bottom dock: board tools for everyone, plus the resource tray for the DM. */
export default function Dock(p: Props) {
  const { me } = p
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const tools: Tool[] = me.is_dm ? ['draw', 'grab', 'resize', 'rotate', 'delete'] : ['draw', 'delete']

  const upload = async (files: FileList | null) => {
    if (!files) return
    setUploading(true)
    setError('')
    try {
      for (const f of Array.from(files)) await api.upload(f)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setUploading(false)
    }
  }

  const undoMyStroke = () => {
    const mine = p.strokes.filter((s) => s.user_id === me.id)
    if (mine.length) api.deleteStroke(mine[mine.length - 1].id)
  }

  const newNpc = async () => {
    const c = await api.createCharacter({ kind: 'npc', handle: 'New NPC' })
    p.onOpenSheet(c.id)
  }

  return (
    <div className="dock">
      <div className="dock-tools">
        {tools.map((t) => (
          <button key={t} className={`tool tool-${t} ${p.tool === t ? 'active' : ''}`} onClick={() => p.setTool(p.tool === t ? null : t)}>
            {t === 'delete' && !me.is_dm ? 'erase' : t}
          </button>
        ))}
        {me.is_dm ? (
          <input type="color" value={p.drawColor} onChange={(e) => p.setDrawColor(e.target.value)} title="pen colour" />
        ) : (
          <span className="my-color" style={{ background: me.color }} title="your pen colour" />
        )}
        <input type="range" min={1} max={20} value={p.drawWidth} onChange={(e) => p.setDrawWidth(+e.target.value)} title="pen width" />
        <button onClick={undoMyStroke}>undo stroke</button>
        {me.is_dm && <button onClick={() => confirm('Clear all drawings?') && api.clearStrokes()}>clear drawings</button>}
      </div>

      {me.is_dm && (
        <div className="dock-tray">
          <div className="tray-actions">
            <label className="upload-btn">
              {uploading ? 'uploading…' : '+ upload'}
              <input type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
            </label>
            <button onClick={newNpc}>+ NPC</button>
            <button onClick={p.onOpenAdmin}>players</button>
            {error && <span className="error">{error}</span>}
          </div>
          <ul className="tray-items">
            {p.resources.map((r) => (
              <li
                key={r.id}
                className={`tray-item tray-item-${r.type}`}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(RESOURCE_MIME, r.id)
                  e.dataTransfer.effectAllowed = 'copy'
                }}
                title={`${r.type}: drag onto the board`}
              >
                {(r.type === 'image' || r.type === 'gif') && <img src={r.url} alt="" draggable={false} />}
                <span className="tray-item-name">{r.name}</span>
                <span className="tray-item-type">{r.type}</span>
                {r.type === 'sheet' ? (
                  <button onClick={() => p.onOpenSheet(r.character_id!)}>open</button>
                ) : (
                  <>
                    <button onClick={() => { const n = prompt('Rename', r.name); if (n) api.renameResource(r.id, n) }}>rename</button>
                    <button onClick={() => confirm(`Delete ${r.name}?`) && api.deleteResource(r.id)}>×</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
