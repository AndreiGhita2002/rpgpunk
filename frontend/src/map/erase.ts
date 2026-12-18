type Pt = [number, number]

/**
 * Rub a circle out of a polyline: the pieces of it outside the circle, cut exactly where the line
 * crosses the circle's edge. ``null`` when the circle doesn't touch it.
 */
export function cutByCircle(pts: Pt[], cx: number, cy: number, r: number): Pt[][] | null {
  const inside = ([x, y]: Pt) => (x - cx) ** 2 + (y - cy) ** 2 < r * r
  if (pts.length === 1) return inside(pts[0]) ? [] : null
  const pieces: Pt[][] = []
  let cur: Pt[] | null = inside(pts[0]) ? null : [pts[0]]
  let touched = !cur
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], q = pts[i]
    const dx = q[0] - p[0], dy = q[1] - p[1]
    const fx = p[0] - cx, fy = p[1] - cy
    const a = dx * dx + dy * dy, b = 2 * (fx * dx + fy * dy), c = fx * fx + fy * fy - r * r
    const disc = b * b - 4 * a * c
    let t1 = 2, t2 = 2
    if (a > 0 && disc > 0) {
      const s = Math.sqrt(disc)
      t1 = (-b - s) / (2 * a)
      t2 = (-b + s) / (2 * a)
    } else if (a === 0 && inside(q)) {
      t1 = -1; t2 = 2
    }
    if (t2 <= 0 || t1 >= 1) {
      // this segment misses the circle
      if (!cur) cur = [p]
      cur.push(q)
      continue
    }
    touched = true
    const at = (t: number): Pt => [p[0] + dx * t, p[1] + dy * t]
    if (t1 > 0 && cur) {
      cur.push(at(t1))
      pieces.push(cur)
    }
    cur = t2 < 1 ? [at(t2), q] : null
  }
  if (cur) pieces.push(cur)
  if (!touched) return null
  // drop slivers the eraser left behind
  return pieces.filter((pc) => pc.length > 1 && pc.some((pt) => Math.hypot(pt[0] - pc[0][0], pt[1] - pc[0][1]) > 0.5))
}

/** Points every ``gap`` along a to b (both ends included), for an eraser dragged across. */
export function along(a: Pt, b: Pt, gap: number): Pt[] {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / gap))
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n] as Pt)
}
