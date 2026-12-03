import { create } from 'zustand'
import type { AlertCheckEvent, AlertCheckView, AlertChecksBridge } from '../../../shared/alertChecks'

/**
 * The alert rules a person wrote, as main last reported them.
 *
 * Main owns them (services/alertChecks.ts): it runs them on a timer whether or
 * not this window is open. This store only mirrors the list, re-reading when
 * main says something changed, so the Alerts tab, its badge and the Overview
 * all show the same state.
 */
interface AlertChecksState {
  checks: AlertCheckView[]
  events: AlertCheckEvent[]
  loaded: boolean
  /** The bridge is missing (an older preload, a test): the feature is absent,
   *  not empty. */
  unavailable: boolean
  refresh: () => Promise<void>
}

export function alertChecksBridge(): Partial<AlertChecksBridge> | undefined {
  return (window.pmfOps as unknown as { alertChecks?: Partial<AlertChecksBridge> } | undefined)?.alertChecks
}

export const useAlertChecks = create<AlertChecksState>((set) => ({
  checks: [],
  events: [],
  loaded: false,
  unavailable: false,
  refresh: async () => {
    const b = alertChecksBridge()
    if (!b?.list) {
      set({ unavailable: true, loaded: true })
      return
    }
    try {
      const [checks, events] = await Promise.all([b.list(), b.events?.(200) ?? Promise.resolve([])])
      set({ checks: Array.isArray(checks) ? checks : [], events: Array.isArray(events) ? events : [], loaded: true })
    } catch {
      set({ loaded: true })
    }
  }
}))

let subscribed = false

/** Start mirroring. Idempotent: every component that needs the list calls it. */
export function watchAlertChecks(): void {
  if (subscribed) return
  subscribed = true
  void useAlertChecks.getState().refresh()
  alertChecksBridge()?.onChanged?.(() => void useAlertChecks.getState().refresh())
}

/** Firing rows of enabled rules in this workspace, for badges. */
export function firingCount(checks: readonly AlertCheckView[], workspaceId: string | null): number {
  return checks
    .filter((c) => c.workspaceId === workspaceId && c.enabled && !c.needsReview)
    .reduce((n, c) => n + c.hosts.filter((h) => h.status === 'firing').length, 0)
}
