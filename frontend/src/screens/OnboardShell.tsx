import type { ReactNode } from 'react'
import { DoubleFrame, Wordmark } from '../theme/primitives'

/** Centred panel under the big wordmark; the cyan title bar names the step (LoginB artboard). */
export default function OnboardShell({ title, wide, footer, children }: {
  title: string
  wide?: boolean
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="screen screen-onboard">
      <div className="onboard-rule" aria-hidden="true" />
      <div className={`onboard-column ${wide ? 'onboard-wide' : ''}`}>
        <div className="onboard-brand">
          <Wordmark big />
          <span className="onboard-tagline">╡ NIGHT CITY · CYBERPUNK RED ╞</span>
        </div>
        <DoubleFrame title={title} accent="var(--cyan)" cut className="onboard-panel">
          <div className="onboard-body">{children}</div>
        </DoubleFrame>
      </div>
      <div className="onboard-footer">
        <span>NODE://rpg-punk · encrypted</span>
        {footer}
      </div>
    </div>
  )
}
