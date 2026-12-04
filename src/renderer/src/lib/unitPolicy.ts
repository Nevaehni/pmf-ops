import { useMemo } from 'react'
import { useApp } from '../store/app'
import type { AppSettings } from '../store/app'
import type { UnitPolicy } from '../../../shared/hostHealth'

/** Which failed services count and alert, from the settings. See UnitPolicy. */
export function unitPolicyOf(s: Pick<AppSettings, 'unitAlertMode' | 'watchedUnits' | 'ignoredUnits'>): UnitPolicy {
  return { mode: s.unitAlertMode ?? 'watched', watched: s.watchedUnits ?? [], ignored: s.ignoredUnits ?? [] }
}

/** The same, re-rendering when any of the three changes. */
export function useUnitPolicy(): UnitPolicy {
  const mode = useApp((s) => s.settings.unitAlertMode)
  const watched = useApp((s) => s.settings.watchedUnits)
  const ignored = useApp((s) => s.settings.ignoredUnits)
  return useMemo(() => unitPolicyOf({ unitAlertMode: mode, watchedUnits: watched, ignoredUnits: ignored }), [mode, watched, ignored])
}

/** Watch a failed service, by its ignoreKey-shaped key. Idempotent. */
export function watchUnit(key: string): void {
  const app = useApp.getState()
  const now = app.settings.watchedUnits ?? []
  if (!now.includes(key)) app.setSettings({ watchedUnits: [...now, key] })
}

export function unwatchUnit(key: string): void {
  const app = useApp.getState()
  const now = app.settings.watchedUnits ?? []
  if (now.includes(key)) app.setSettings({ watchedUnits: now.filter((k) => k !== key) })
}
