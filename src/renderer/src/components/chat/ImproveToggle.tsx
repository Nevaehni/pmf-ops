import { useState } from 'react'
import { Popover } from '../common/Popover'
import { Info, Wand2 } from 'lucide-react'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { useApp } from '../../store/app'

export type ImproveSurface = 'helper' | 'chat'

/** Whether improve-prompt is on where it is offered. Off unless switched on. */
export function useImproveOn(surface: ImproveSurface): boolean {
  return useApp((s) => s.settings.aiImprovePrompt?.[surface] === true)
}

/**
 * Improve prompt, on or off, with what it does one click away: a quick,
 * read-only look at the server rewrites the question before it is answered.
 * Remembered for each place it is offered.
 */
export function ImproveToggle({
  surface,
  disabledReason
}: {
  surface: ImproveSurface
  /** Shown, and the switch off, when it cannot be used here. */
  disabledReason?: string | null
}): React.JSX.Element {
  const t = useT()
  const on = useImproveOn(surface)
  const [explain, setExplain] = useState<DOMRect | null>(null)
  const disabled = Boolean(disabledReason)
  const flip = (): void => {
    const cur = useApp.getState().settings.aiImprovePrompt ?? {}
    useApp.getState().setSettings({ aiImprovePrompt: { ...cur, [surface]: !on } })
  }
  return (
    <span className="improve-toggle">
      <button
        type="button"
        className={clsx('improve-toggle-btn', on && !disabled && 'on')}
        aria-pressed={on && !disabled}
        disabled={disabled}
        title={disabledReason ?? t('chat.improve.title')}
        onClick={flip}
      >
        <Wand2 size={13} aria-hidden /> {t('chat.improve.label')}
      </button>
      <button
        type="button"
        className="improve-toggle-info"
        aria-expanded={explain !== null}
        aria-label={t('chat.improve.info')}
        title={t('chat.improve.info')}
        // Not a press outside the open explanation: this button toggles it.
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => setExplain(explain ? null : e.currentTarget.getBoundingClientRect())}
      >
        <Info size={13} aria-hidden />
      </button>
      {/* A popover of its own, above whatever it opened from, so a panel
          that clips its content (the helper, the composer) cannot cut it. */}
      <Popover anchor={explain} open={explain !== null} onClose={() => setExplain(null)} ariaLabel={t('chat.improve.info')}>
        <div className="improve-explain" role="note">
          <div className="improve-explain-title">
            <Wand2 size={13} aria-hidden /> {t('chat.improve.label')}
          </div>
          {t('chat.improve.explain')}
          {disabledReason && <span className="improve-explain-note">{disabledReason}</span>}
        </div>
      </Popover>
    </span>
  )
}

/** The prompt as improved, folded above the answer, so what it learned can be read. */
export function ImprovedPrompt({ text, note }: { text?: string | null; note?: string | null }): React.JSX.Element | null {
  const t = useT()
  if (note) return <div className="improve-note">{note}</div>
  if (!text) return null
  return (
    <details className="improved-prompt">
      <summary>
        <Wand2 size={12} aria-hidden /> {t('chat.improve.improvedTitle')}
      </summary>
      <div className="improved-prompt-text">{text}</div>
    </details>
  )
}
