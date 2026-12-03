import type { MessageKey } from '../../../shared/i18n'

/**
 * The fixed destinations on the left-hand rail, and which of them a person
 * has hidden. Docker, Sync and the other promoted modules are not here: they
 * appear when their module is on (Settings › Modules), which already decides
 * whether they show.
 *
 * Hiding only takes the button off the rail. The page is still there, and the
 * command palette still reaches it, so hiding cannot strand anything.
 */
export type RailItem = 'connections' | 'databases' | 'tunnels' | 'http' | 'monitor' | 'operations' | 'vault' | 'chat' | 'ai'

export const RAIL_ITEMS: { id: RailItem; labelKey: MessageKey }[] = [
  { id: 'connections', labelKey: 'layout.activity.connections' },
  { id: 'databases', labelKey: 'layout.activity.databases' },
  { id: 'tunnels', labelKey: 'layout.activity.tunnels' },
  { id: 'http', labelKey: 'layout.activity.http' },
  { id: 'monitor', labelKey: 'layout.activity.monitor' },
  { id: 'operations', labelKey: 'layout.activity.operations' },
  { id: 'vault', labelKey: 'layout.activity.vault' },
  { id: 'chat', labelKey: 'layout.activity.chat' },
  { id: 'ai', labelKey: 'layout.activity.ai' }
]

const KNOWN = new Set<string>(RAIL_ITEMS.map((r) => r.id))

/** The saved list, cleaned: unknown ids from a later or earlier version are ignored. */
export function hiddenRailItems(saved: unknown): RailItem[] {
  return Array.isArray(saved) ? (saved.filter((x) => typeof x === 'string' && KNOWN.has(x)) as RailItem[]) : []
}

export function railShown(saved: unknown, id: RailItem): boolean {
  return !hiddenRailItems(saved).includes(id)
}
