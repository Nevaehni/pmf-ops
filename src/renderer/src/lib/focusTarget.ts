import { useApp } from '../store/app'
import type { PaneTarget, TabPanes } from '../store/app'
import type { Server, Tab } from '../types'
import type { LocalShell } from '../../../shared/local'

/**
 * What the focused pane of a tab is talking to.
 *
 * A tab is named after the connection it was opened on, but once a second
 * session is dropped into it the tab holds two: server 1 on the left and
 * server 2 on the right. Everything the panel shows around the terminals (the
 * address in the viewbar, the monitor strip, the Monitor, Files and History
 * views, the AI command helper) used to read the TAB's server, so with server 2
 * focused all of it still described server 1. It reads this instead: the pane
 * the user last pressed, which `TabPanes.activePaneId` already tracks.
 *
 * `key` is stable per target and is what views are keyed by, so a view built
 * for one server is never handed another one's session.
 */
export interface FocusTarget {
  key: string
  kind: 'ssh' | 'container' | 'local' | 'rdp'
  paneId: string
  /** Set for ssh, container and rdp targets whose server still exists. */
  server?: Server
  /** Set for a local target whose shell is still on this machine. */
  shell?: LocalShell
  shellId?: string
  cwd?: string
  containerRef?: string
}

function tabTarget(tab: Tab): PaneTarget {
  if (tab.kind === 'local') return { kind: 'local', shellId: tab.shellId, cwd: tab.cwd }
  if (tab.kind === 'rdp') return { kind: 'rdp', serverId: tab.serverId }
  if (tab.containerRef) {
    return { kind: 'container', serverId: tab.serverId, containerRef: tab.containerRef, sudo: tab.containerSudo }
  }
  return { kind: 'ssh', serverId: tab.serverId }
}

/** The key a target is filed under. Two panes on one server share one. */
export function targetKey(target: PaneTarget): string {
  if (target.kind === 'local') return `local:${target.shellId}`
  if (target.kind === 'container') return `container:${target.serverId}:${target.containerRef}`
  return `${target.kind}:${target.serverId}`
}

export function resolveTarget(
  target: PaneTarget,
  paneId: string,
  servers: Server[],
  shells: LocalShell[]
): FocusTarget {
  const key = targetKey(target)
  if (target.kind === 'local') {
    return {
      key,
      kind: 'local',
      paneId,
      shellId: target.shellId,
      cwd: target.cwd,
      shell: shells.find((sh) => sh.id === target.shellId)
    }
  }
  const server = servers.find((s) => s.id === target.serverId)
  return {
    key,
    kind: target.kind,
    paneId,
    server,
    containerRef: target.kind === 'container' ? target.containerRef : undefined
  }
}

/** The focused pane's target, or the tab's own when it has no panes. */
export function focusTargetOf(
  tab: Tab,
  tp: TabPanes | undefined,
  servers: Server[],
  shells: LocalShell[]
): FocusTarget {
  const pane = tp?.panes.find((p) => p.id === tp.activePaneId) ?? tp?.panes[0]
  return resolveTarget(pane?.target ?? tabTarget(tab), pane?.id ?? tab.id, servers, shells)
}

/** The same, read at call time: for handlers rather than renders. */
export function currentFocusTarget(tabId: string): FocusTarget | undefined {
  const s = useApp.getState()
  const tab = s.tabs.find((t) => t.id === tabId)
  if (!tab) return undefined
  return focusTargetOf(tab, s.panes[tabId], s.servers, s.localShells)
}

/** The focused pane's target, re-rendering when focus or the target changes. */
export function useFocusTarget(tab: Tab | null | undefined): FocusTarget | undefined {
  const tp = useApp((s) => (tab ? s.panes[tab.id] : undefined))
  const servers = useApp((s) => s.servers)
  const shells = useApp((s) => s.localShells)
  if (!tab) return undefined
  return focusTargetOf(tab, tp, servers, shells)
}
