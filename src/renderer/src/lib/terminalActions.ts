import { create } from 'zustand'
import type { PathLink, PortLink } from '../../../shared/terminalLinks'
import { tunnelTarget } from '../../../shared/terminalLinks'
import { useApp } from '../store/app'
import { toast } from '../store/toast'
import { withVaultUnlock } from './withVaultUnlock'
import { errorText } from './connectionError'
import { sshHopFor } from './ssh'
import { t } from './i18n'

/**
 * What a click in a remote terminal does with a port or a path the server
 * printed. Kept out of the terminal component so the terminal only reports
 * what was clicked.
 */

// ---------------------------------------------------------------- ports

/** Quick tunnels opened from a terminal, by server and port: the port this computer listens on. */
const open = new Map<string, number>()

const tunnelId = (serverId: string, host: string, port: number): string =>
  `quick-port:${serverId}:${tunnelTarget(host)}:${port}`

/**
 * Open the server's port in this computer's browser: a tunnel from a free
 * loopback port here to the port on the server, then the browser at it. A
 * second click on the same port reuses the tunnel while it is running.
 *
 * The listener is on 127.0.0.1 only, so nothing else on the network can use
 * it, and it lasts until it is stopped from the toast or the app quits.
 */
export async function openServerPort(serverId: string, link: PortLink): Promise<void> {
  const server = useApp.getState().servers.find((s) => s.id === serverId)
  if (!server) return
  const id = tunnelId(serverId, link.host, link.port)
  let local = open.get(id)
  if (local !== undefined) {
    const status = (await window.pmfOps?.tunnel.list())?.find((s) => s.id === id)
    if (status?.state !== 'active') {
      open.delete(id)
      local = undefined
    }
  }
  if (local === undefined) {
    try {
      const r = await withVaultUnlock(t('terminal.port.unlockReason', { port: link.port, server: server.name }), async () =>
        window.pmfOps?.tunnel.start(
          { id, kind: 'local', listenHost: '127.0.0.1', listenPort: 0, targetHost: tunnelTarget(link.host), targetPort: link.port },
          sshHopFor(server)
        )
      )
      if (!r?.ok || !r.listenPort) {
        toast(t('terminal.port.failed', { port: link.port, error: r?.error ?? t('terminal.port.noAnswer') }), 'error')
        return
      }
      local = r.listenPort
      open.set(id, local)
    } catch (err) {
      toast(t('terminal.port.failed', { port: link.port, error: errorText(err) }), 'error')
      return
    }
  }
  // The listener is on 127.0.0.1 whatever the server's side was bound to.
  const url = `${link.scheme}://127.0.0.1:${local}${link.path || '/'}`
  window.open(url, '_blank')
  toast(t('terminal.port.opened', { port: link.port, server: server.name, local }), 'ok', {
    label: t('terminal.port.stop'),
    run: () => {
      open.delete(id)
      void window.pmfOps?.tunnel.stop(id)
    }
  })
}

// ---------------------------------------------------------------- paths

export interface FileOpenRequest {
  /** The tab whose Files view should open it. */
  tabId: string
  /** As clicked: absolute, `~/…` or relative. */
  path: string
  /** The shell's directory when it was clicked, for a relative path. */
  cwd?: string
  line?: number
  nonce: number
}

/** A path clicked in a terminal, waiting for that tab's Files view to open it. */
export const useFileOpen = create<{ request: FileOpenRequest | null; ask: (r: Omit<FileOpenRequest, 'nonce'>) => void; done: () => void }>(
  (set) => ({
    request: null,
    ask: (r) => set({ request: { ...r, nonce: Date.now() } }),
    done: () => set({ request: null })
  })
)

/** The tab a pane belongs to. A pane in a split has an id of its own. */
export function tabOfPane(paneId: string): string | undefined {
  const s = useApp.getState()
  for (const [tabId, tp] of Object.entries(s.panes)) if (tp.panes.some((p) => p.id === paneId)) return tabId
  return s.tabs.some((x) => x.id === paneId) ? paneId : undefined
}

/** Open a path the server printed in that tab's Files view, in its editor. */
export function openServerPath(paneId: string, link: PathLink): void {
  const tabId = tabOfPane(paneId)
  if (!tabId) return
  const cwd = useApp.getState().tabCwd[paneId]
  if (!link.path.startsWith('/') && !link.path.startsWith('~') && !cwd) {
    toast(t('terminal.path.noCwd', { path: link.path }), 'error')
    return
  }
  useFileOpen.getState().ask({ tabId, path: link.path, cwd, line: link.line })
  useApp.getState().setTabView(tabId, 'files')
}
