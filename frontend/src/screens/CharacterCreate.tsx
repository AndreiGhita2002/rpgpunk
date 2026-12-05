import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { Me, Rules, Sheet } from '../types'
import SheetPanel from '../components/sheet/SheetPanel'
import SheetWizard from '../components/sheet/SheetWizard'
import { SlantButton } from '../theme/primitives'
import OnboardShell from './OnboardShell'
import { useSocket } from '../socket'

type Choice = 'upload' | 'manual' | null

/** Counts per section for the "parsed ✓" card after a PDF upload. */
function summarise(s: Sheet) {
  const stats = Object.values(s.stats ?? {}).filter((v) => Number(v) > 0).length
  const skills = Object.values(s.skills ?? {}).filter((v) => Number(v) > 0).length
  const cyber = Object.values(s.cyberware ?? {}).reduce(
    (n: number, sec: any) => n + (sec?.slots ?? []).filter((x: any) => x?.name).length, 0) // eslint-disable-line @typescript-eslint/no-explicit-any
  const weapons = (s.weapons ?? []).filter((w: { name?: string }) => w?.name).length
  const armor = Object.values(s.armor ?? {}).filter((a: any) => a?.name || Number(a?.sp) > 0).length // eslint-disable-line @typescript-eslint/no-explicit-any
  const lp = Array.isArray(s.lifepath)
    ? s.lifepath.filter((l: { answer?: string }) => l?.answer).length
    : Object.values(s.lifepath ?? {}).filter(Boolean).length
  return { stats, skills, cyber, weapons, armor, lp }
}

/**
 * Last onboarding step. The (draft) character is created on the server straight away; the
 * player fills it from a PDF or by hand, or skips. Then a short "connected" splash.
 */
export default function CharacterCreate({ me, rules, onDone, onLogout }: {
  me: Me
  rules: Rules
  onDone: () => void
  onLogout: () => void
}) {
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [choice, setChoice] = useState<Choice>(null)
  const [fileName, setFileName] = useState('')
  const [editing, setEditing] = useState(false)
  const [report, setReport] = useState<{ uncertain: number; flat: boolean } | null>(null)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  // the DM can hand us a finished sheet meanwhile (CREW & TOKENS): then it's straight to the board
  useSocket({ 'users:changed': (u: { id?: string }) => u?.id === me.id && onDone() }, () => {})

  useEffect(() => {
    // StrictMode double-invokes effects; a 409 means the first call already created it.
    api.createCharacter().then(setSheet).catch(async () => {
      const m = await api.me()
      if (m.character_id) setSheet(await api.character(m.character_id))
    })
  }, [])

  const importPdf = async (file: File) => {
    if (!sheet) return
    setError('')
    setFileName(file.name)
    setReport(null)
    try {
      const r = await api.importPdf(sheet.id, file)
      setSheet(r.sheet)
      setReport({ uncertain: r.uncertain.length, flat: r.flat })
    } catch (e) {
      setFileName('')
      setError((e as Error).message)
    }
  }

  // Server starts the character at full HP / Humanity / Luck (unless already filled in).
  const finish = async (skip = false) => {
    setError('')
    try {
      await api.finishCharacter(skip)
      setConnected(true)
      setTimeout(onDone, 1400)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const logout = <button className="link-btn" onClick={onLogout}>‹ log out</button>

  if (connected) {
    return (
      <OnboardShell title="▸ CONNECTED">
        <div className="connected-title">WELCOME TO NIGHT CITY, <span style={{ color: me.color }}>{me.name}</span></div>
        <div className="muted">Loading the main board… Next time you jack in you'll go straight there.</div>
        <div className="connected-bar" aria-hidden="true">{Array.from({ length: 24 }, (_, i) => <span key={i} style={{ animationDelay: `${i * 50}ms` }} />)}</div>
      </OnboardShell>
    )
  }

  if (editing && sheet && choice === 'manual') {
    return (
      <OnboardShell title="▸ FILL IN BY HAND" wide footer={logout}>
        {error && <div className="alert alert-error">✕ {error}</div>}
        <SheetWizard me={me} rules={rules} sheet={sheet} onChange={setSheet} onFinish={() => finish()} onBack={() => setEditing(false)} />
      </OnboardShell>
    )
  }

  if (editing && sheet) {
    return (
      <OnboardShell title="▸ CHARACTER SHEET" wide footer={logout}>
        <div className="create-header">
          <button className="link-btn" onClick={() => setEditing(false)}>‹ back</button>
          <span className="hint">
            {!sheet.handle ? 'give your character a handle to continue'
              : sheet.review?.length ? 'check the yellow outlines (tabs with a • have some), then DONE' : 'changes save as you go'}
          </span>
          <SlantButton onClick={() => finish()} disabled={!sheet.handle}>DONE ▸</SlantButton>
        </div>
        {error && <div className="alert alert-error">✕ {error}</div>}
        <SheetPanel sheet={sheet} rules={rules} users={[me]} isDm={false} onChange={setSheet} forceEdit />
      </OnboardShell>
    )
  }

  const sum = sheet && fileName ? summarise(sheet) : null
  return (
    <OnboardShell title="▸ CHARACTER SHEET" footer={logout}>
      <div className="alert-ok">✓ handle saved. Last step: your character sheet.</div>
      <div className="choice-cards">
        <button className={`choice-card choice-upload ${choice === 'upload' ? 'on' : ''}`}
          onClick={() => { setChoice('upload'); fileRef.current?.click() }}>
          <span className="choice-title">⇪ UPLOAD PDF</span>
          <span className="muted">a filled-in Cyberpunk RED sheet — we read the values, you check them</span>
        </button>
        <button className={`choice-card choice-manual ${choice === 'manual' ? 'on' : ''}`} onClick={() => setChoice('manual')}>
          <span className="choice-title">✎ FILL IN BY HAND</span>
          <span className="muted">copy your finished character over, section by section</span>
        </button>
      </div>
      <input ref={fileRef} type="file" accept="application/pdf" hidden
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importPdf(f) }} />
      {choice === 'upload' && sum && (
        <div className="pdf-summary">
          <div className="pdf-summary-head">
            <span>{fileName}</span>
            <span className={report?.flat ? 'warn' : 'ok'}>{report?.flat ? 'read from printed text ◐' : 'parsed ✓'}</span>
          </div>
          <div className="pdf-summary-grid">
            <span>{sheet?.handle ? '✓' : '!'} handle, role</span><span>✓ {sum.stats} / 10 stats</span>
            <span>✓ {sum.skills} skills</span><span>✓ {sum.cyber} cyberware</span>
            <span>✓ {sum.weapons} weapons · {sum.armor} armor</span><span>✓ lifepath · {sum.lp} answered</span>
          </div>
          {report?.flat && (
            <div className="hint">This PDF has no form fields (it was printed or flattened), so we read the text off the page. Expect a few misreads.</div>
          )}
          <div className={report?.uncertain ? 'warn' : 'hint'}>
            {report?.uncertain
              ? `${report.uncertain} value${report.uncertain === 1 ? '' : 's'} we weren't sure about will be outlined in yellow — check those.`
              : "Next you'll see the sheet to check everything came across."}
          </div>
        </div>
      )}
      {choice === 'manual' && (
        <div className="hint">You'll fill in the sheet directly; anything can be changed later from the board.</div>
      )}
      {error && <div className="alert alert-error">✕ {error}</div>}
      <div className="login-actions">
        {choice === 'upload' && sum && <SlantButton onClick={() => setEditing(true)}>REVIEW SHEET ▸</SlantButton>}
        {choice === 'manual' && <SlantButton onClick={() => setEditing(true)} disabled={!sheet}>START ▸</SlantButton>}
        {(!choice || (choice === 'upload' && !sum)) && <SlantButton onClick={() => finish(true)} disabled={!sheet}>SKIP FOR NOW ▸</SlantButton>}
      </div>
    </OnboardShell>
  )
}
