import { useState } from 'react'
import { useApp } from '../../store/app'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import { LIVE_PRESETS_MS, formatInterval, liveIntervalMs, parseInterval } from '../../../../shared/liveInterval'

const CUSTOM = 'custom'

/**
 * How often live metrics sample: a menu of common intervals plus "Custom…",
 * which takes anything from 0.25 s to 120 min typed as "0.5s", "90", "5m" or
 * "2h". One setting for the strip, the Monitor tab and the fleet cards, so it
 * is the same control wherever it appears.
 */
export function LiveIntervalPicker({ compact = false }: { compact?: boolean }): React.JSX.Element {
  const t = useT()
  const ms = useApp((s) => liveIntervalMs(s.settings.liveMetricsIntervalMs))
  const setSettings = useApp((s) => s.setSettings)
  const [custom, setCustom] = useState<string | null>(null)
  const set = (v: number): void => setSettings({ liveMetricsIntervalMs: v })

  if (custom !== null) {
    const parsed = parseInterval(custom)
    const apply = (): void => {
      if (parsed === null) return
      set(parsed)
      setCustom(null)
    }
    return (
      <input
        className={clsx('input live-interval-input', compact && 'sm', custom && parsed === null && 'invalid')}
        autoFocus
        value={custom}
        placeholder="0.5s, 90s, 5m, 2h"
        aria-label={t('liveInterval.customLabel')}
        aria-invalid={custom !== '' && parsed === null}
        title={t('liveInterval.customHint')}
        onChange={(e) => setCustom(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply()
          else if (e.key === 'Escape') setCustom(null)
        }}
        onBlur={() => (parsed === null ? setCustom(null) : apply())}
      />
    )
  }

  const options = LIVE_PRESETS_MS.includes(ms) ? LIVE_PRESETS_MS : [...LIVE_PRESETS_MS, ms].sort((a, b) => a - b)
  return (
    <select
      className={clsx('select live-interval', compact && 'sm')}
      value={String(ms)}
      aria-label={t('liveInterval.label')}
      title={t('liveInterval.label')}
      onChange={(e) => (e.target.value === CUSTOM ? setCustom(formatInterval(ms)) : set(Number(e.target.value)))}
    >
      {options.map((v) => (
        <option key={v} value={String(v)}>
          {formatInterval(v)}
        </option>
      ))}
      <option value={CUSTOM}>{t('liveInterval.custom')}</option>
    </select>
  )
}
