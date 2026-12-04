import { useApp } from '../store/app'
import { resolveTarget } from './focusTarget'
import { t } from './i18n'

/**
 * Where a copy out of a pane came from, for the Clipboard view: the server's
 * name, or the shell's on this machine. Read at copy time, because a pane can
 * have moved to another tab since it was created.
 */
export function clipOrigin(paneId: string | undefined): { origin: string; tabId?: string } {
  if (!paneId) return { origin: t('lib.clipboard.originTerminal') }
  const s = useApp.getState()
  for (const [tabId, tp] of Object.entries(s.panes)) {
    const pane = tp.panes.find((p) => p.id === paneId)
    if (!pane) continue
    const r = resolveTarget(pane.target, pane.id, s.servers, s.localShells)
    const origin = r.server?.name ?? r.shell?.label ?? t('lib.clipboard.originTerminal')
    return { origin, tabId }
  }
  // A tab without panes keys its terminal by the tab id.
  const tab = s.tabs.find((x) => x.id === paneId)
  if (tab && tab.kind !== 'local') {
    const name = s.servers.find((sv) => sv.id === tab.serverId)?.name
    if (name) return { origin: name, tabId: tab.id }
  }
  return { origin: t('lib.clipboard.originTerminal'), tabId: tab?.id }
}
