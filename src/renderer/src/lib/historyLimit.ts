import { DEFAULT_HISTORY_LIMIT, historyLimitOf } from '../../../shared/historyLimit'

/** Settings → Terminal → Entries to keep, or the default when unset or out of range. */
export function historyLimitSetting(settings: { historyLimit?: number }): number {
  return historyLimitOf(settings.historyLimit) ?? DEFAULT_HISTORY_LIMIT
}
