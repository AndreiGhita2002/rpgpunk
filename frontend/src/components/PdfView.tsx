import { useEffect, useRef, useState } from 'react'
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

// Render PDFs ourselves with pdf.js instead of handing them to the browser's built-in viewer
// (Firefox's viewer UI doesn't fit in a small board element and behaves differently per browser).
GlobalWorkerOptions.workerSrc = workerSrc

// One loaded document per URL, shared by every element showing it.
const docs = new Map<string, Promise<PDFDocumentProxy>>()
function loadDoc(url: string) {
  let p = docs.get(url)
  if (!p) {
    p = getDocument({ url, withCredentials: true }).promise
    p.catch(() => docs.delete(url))
    docs.set(url, p)
  }
  return p
}

/**
 * Shows one page of a PDF, scaled to fit the box. Anyone can flip pages locally. ``page`` (1-based)
 * is the shared page: when it changes (the DM flipped), every viewer jumps to it. ``onPageChange``
 * is only given to the DM, whose flips update the shared page.
 */
export default function PdfView({ url, page, width, height, onPageChange }: {
  url: string
  page: number
  width: number
  height: number
  onPageChange?: (page: number) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState('')
  const [localPage, setLocalPage] = useState(page)
  useEffect(() => setLocalPage(page), [page]) // follow the DM
  const numPages = doc?.numPages ?? 0
  const current = numPages ? Math.min(Math.max(1, localPage), numPages) : localPage

  useEffect(() => {
    let alive = true
    setDoc(null)
    setError('')
    loadDoc(url).then((d) => alive && setDoc(d)).catch((e) => alive && setError(String(e?.message ?? e)))
    return () => {
      alive = false
    }
  }, [url])

  // (Re)render when the page or the box size changes. Debounced so live resizing stays smooth.
  useEffect(() => {
    if (!doc) return
    let task: RenderTask | null = null
    let cancelled = false
    const timer = setTimeout(async () => {
      const canvas = canvasRef.current
      const box = boxRef.current
      if (!canvas || !box) return
      const p = await doc.getPage(current)
      if (cancelled) return
      const base = p.getViewport({ scale: 1 })
      const fit = Math.min(box.clientWidth / base.width, box.clientHeight / base.height)
      if (!(fit > 0)) return
      const dpr = window.devicePixelRatio || 1
      const vp = p.getViewport({ scale: fit * dpr })
      canvas.width = Math.floor(vp.width)
      canvas.height = Math.floor(vp.height)
      canvas.style.width = `${Math.floor(vp.width / dpr)}px`
      canvas.style.height = `${Math.floor(vp.height / dpr)}px`
      task = p.render({ canvas, viewport: vp })
      task.promise.catch(() => {}) // cancelled renders reject; that's fine
    }, 60)
    return () => {
      cancelled = true
      clearTimeout(timer)
      task?.cancel()
    }
  }, [doc, current, width, height])

  const go = (n: number) => {
    const next = Math.min(Math.max(1, n), numPages)
    setLocalPage(next)
    onPageChange?.(next)
  }

  return (
    <div className="pdf-view">
      <div className="pdf-page" ref={boxRef}>
        {error ? <span className="error">couldn't load PDF: {error}</span> : !doc ? <span className="hint">loading PDF…</span> : null}
        <canvas ref={canvasRef} />
      </div>
      {numPages > 0 && (
        <div className="pdf-controls" onPointerDown={(e) => e.stopPropagation()}>
          <button onClick={() => go(current - 1)} disabled={current <= 1}>◀</button>
          <span className="pdf-page-number">{current} / {numPages}</span>
          <button onClick={() => go(current + 1)} disabled={current >= numPages}>▶</button>
        </div>
      )}
    </div>
  )
}
