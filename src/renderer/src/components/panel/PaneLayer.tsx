import { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Terminal as TerminalIcon } from 'lucide-react'
import { useApp } from '../../store/app'
import type { Pane, PaneTarget } from '../../store/app'
import { usePaneSlots } from '../../store/paneSlots'
import { useT } from '../../lib/i18n'
import { EmptyState } from '../common/EmptyState'
import { TerminalView } from '../terminal/TerminalView'
import { localTransport, sshTransport, containerTransport } from '../../lib/transport'
import type { TerminalTransport } from '../../lib/transport'
import type { Server } from '../../types'

/**
 * Where every pane's terminal actually lives.
 *
 * A pane can change tabs: a tab dropped onto another one, or a pane dragged
 * out into a tab of its own. Rendered inside its tab's grid, a moved pane
 * would be a new React subtree, which is a new xterm, a new session, and
 * whatever was running in the old one gone.
 *
 * So each terminal is rendered once, here, under its pane id, through a
 * portal into a DOM node of its own. The grid of whichever tab holds the pane
 * only lends that node a place to sit (`PaneSlot`). Moving a pane moves the
 * node; React sees the same component with new props, and the session never
 * notices.
 *
 * Two consequences worth knowing before changing anything here:
 *
 *  - React events from a terminal bubble through THIS tree, not the grid's.
 *    The grid's own handlers never see a press inside a terminal, which is
 *    why focus-follows-press is set on the portal's wrapper below.
 *  - A terminal is rendered only while its slot is on the page. A tab still
 *    starts its sessions when its terminal view is first shown, exactly as
 *    before, because that is when its grid, and so its slots, first mount.
 */

const hosts = new Map<string, HTMLDivElement>()

/** The node a pane's terminal renders into. One per pane id, never reused. */
function hostFor(paneId: string): HTMLDivElement {
  let el = hosts.get(paneId)
  if (!el) {
    el = document.createElement('div')
    el.className = 'pane-host'
    hosts.set(paneId, el)
  }
  return el
}

/** Give a pane's terminal the keyboard, for actions taken outside it. */
export function focusPane(paneId: string): void {
  hosts.get(paneId)?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
}

/** A pane's place in its tab's grid. Its terminal arrives from PaneLayer. */
export function PaneSlot({ paneId }: { paneId: string }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const mount = usePaneSlots((s) => s.mount)
  const unmount = usePaneSlots((s) => s.unmount)
  // A layout effect, so the node is in the document before the terminal's
  // own effects run: xterm measures its cell size when it opens.
  useLayoutEffect(() => {
    const slot = ref.current
    if (!slot) return
    const host = hostFor(paneId)
    slot.appendChild(host)
    mount(paneId)
    return () => {
      // Only while it is still here: a slot it has moved to keeps it.
      if (host.parentElement === slot) slot.removeChild(host)
      unmount(paneId)
    }
  }, [paneId, mount, unmount])
  return <div ref={ref} className="pane-slot" />
}

/** Every pane's terminal, under a key that does not change when its tab does. */
export function PaneLayer(): React.JSX.Element {
  const panes = useApp((s) => s.panes)
  const slots = usePaneSlots((s) => s.slots)

  const live = new Set<string>()
  const shown: { tabId: string; pane: Pane; single: boolean }[] = []
  for (const [tabId, tp] of Object.entries(panes)) {
    for (const pane of tp.panes) {
      live.add(pane.id)
      // A desktop is drawn by RdpView and never has a slot; the check is here
      // so that stays true even if one is ever given one.
      if (pane.target.kind !== 'rdp' && slots[pane.id]) {
        shown.push({ tabId, pane, single: tp.panes.length < 2 })
      }
    }
  }

  // Nodes of panes that no longer exist anywhere. Pane ids are never reused,
  // so letting one go cannot take a live terminal with it.
  useEffect(() => {
    for (const id of [...hosts.keys()]) if (!live.has(id)) hosts.delete(id)
  })

  return (
    <>
      {shown.map((p) => (
        <PanePortal key={p.pane.id} tabId={p.tabId} pane={p.pane} single={p.single} />
      ))}
    </>
  )
}

function PanePortal({
  tabId,
  pane,
  single
}: {
  tabId: string
  pane: Pane
  single: boolean
}): React.JSX.Element {
  const t = useT()
  const setActivePane = useApp((s) => s.setActivePane)
  const closePane = useApp((s) => s.closePane)
  // For the dead-session card's own dismiss, which a single pane needs too.
  const closeTab = useApp((s) => s.closeTab)

  /**
   * What "close" means, decided when it is CLICKED rather than when the card
   * was drawn. `closePane` refuses the last pane of a tab on purpose, so a
   * dismiss built from a render-time count did nothing whenever a sibling had
   * gone since: no error, nothing on screen. Read at click time, whichever
   * tab holds the pane now is the one it leaves.
   */
  const dismiss = (): void => {
    const now = useApp.getState().panes[tabId]
    if (now && now.panes.length > 1) closePane(tabId, pane.id)
    else closeTab(tabId)
  }

  return createPortal(
    // Capture, so a press that xterm stops still moves focus first; and here
    // rather than on the grid, which a press inside a portal never reaches.
    <div className="pane-host-body" onMouseDownCapture={() => setActivePane(tabId, pane.id)}>
      <PaneBody
        pane={pane}
        onClose={dismiss}
        closeLabel={single ? t('panel.pane.closeTab') : t('panel.pane.closePane')}
      />
    </div>,
    hostFor(pane.id)
  )
}

function PaneBody({
  pane,
  onClose,
  closeLabel
}: {
  pane: Pane
  onClose: () => void
  closeLabel: string
}): React.JSX.Element {
  const t = useT()
  const servers = useApp((s) => s.servers)
  const localShells = useApp((s) => s.localShells)
  const setServerStatus = useApp((s) => s.setServerStatus)

  // Transports are deliberately rebuilt on every render. Both effects in
  // useTerminalSession key on `transport.key`, never on the object, so identity
  // churn costs nothing, and memoising it would only hide the fact that the
  // key, not the reference, is what a session's lifetime is tied to.
  const resolve = (target: PaneTarget): { transport?: TerminalTransport; server?: Server } => {
    if (target.kind === 'local') {
      const shell = localShells.find((sh) => sh.id === target.shellId)
      return shell ? { transport: localTransport(shell, target.cwd) } : {}
    }
    const server = servers.find((sv) => sv.id === target.serverId)
    if (!server) return {}
    // BEFORE the ssh case. A container pane carries a serverId too, so falling
    // through would open a shell on the HOST under the container's name.
    if (target.kind === 'container') {
      return server.demo === false
        ? {
            transport: containerTransport(server, target.containerRef, setServerStatus, target.sudo ?? false),
            server
          }
        : { server }
    }
    // A demo server has no transport: TerminalView falls through to the
    // simulated shell, which is the one case `server` is still passed for.
    return server.demo === false ? { transport: sshTransport(server, setServerStatus), server } : { server }
  }

  const { transport, server } = resolve(pane.target)
  if (!transport && !server) {
    return (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.unavailableTitle')}
        message={pane.target.kind === 'local' ? t('panel.pane.shellGone') : t('panel.pane.serverGone')}
      />
    )
  }
  // `tabId` is the prop's name, but a **pane** id is what it is given: it is
  // the key `tabSession`/`tabCwd` are written under, and a session belongs to
  // a pane. SftpView reads the active pane's entry back out through the same key.
  return (
    <TerminalView
      transport={transport}
      server={server}
      tabId={pane.id}
      onClose={onClose}
      closeLabel={closeLabel}
    />
  )
}
