import { useEffect, useState } from 'react'
import { MAX_HISTORY_LIMIT, MIN_HISTORY_LIMIT, historyLimitOf } from '../../../../shared/historyLimit'
import { useT } from '../../lib/i18n'

/**
 * Settings → Terminal → Entries to keep. Applied when the field is left or
 * Enter is pressed, never on each keystroke: a lower number removes history
 * at once, and typing "1000" passes through "1" on the way.
 */
export function HistoryLimitInput({
  value,
  onCommit
}: {
  value: number
  onCommit: (n: number) => void
}): React.JSX.Element {
  const t = useT()
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = (): void => {
    const n = historyLimitOf(Number(draft))
    if (n === null) {
      // Out of range: the nearest allowed number, said by the field itself.
      const raw = Number(draft)
      const clamped = Number.isFinite(raw) ? Math.min(MAX_HISTORY_LIMIT, Math.max(MIN_HISTORY_LIMIT, Math.round(raw))) : value
      setDraft(String(clamped))
      if (clamped !== value) onCommit(clamped)
      return
    }
    if (n !== value) onCommit(n)
  }
  return (
    <input
      className="input"
      style={{ width: 96 }}
      type="number"
      min={MIN_HISTORY_LIMIT}
      max={MAX_HISTORY_LIMIT}
      step={10}
      aria-label={t('settingsPage.terminal.historyLimit.title')}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setDraft(String(value))
      }}
    />
  )
}
