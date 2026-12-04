import { create } from 'zustand'
import { useApp } from './app'
import { toast } from './toast'
import { t } from '../lib/i18n'
import { liveTerminal } from '../lib/terminalRegistry'
import { paneHost, paneSlot } from '../lib/paneHosts'
import { openPopoutWindow, savePopoutBounds } from '../lib/popoutWindow'

/**
 * A terminal tab popped out into its own window.
 *
 * The window is an empty same-origin page this renderer opens (main allows
 * exactly this, see setWindowOpenHandler), with the OS's own frame, so it can
 * be moved, resized, minimized and maximized like any window, and stays open
 * when the app window is minimized.
 *
 * Nothing is reconnected. The tab's terminal nodes (PaneLayer hosts, which
 * this app already moves between slots) are moved into that window, and each
 * xterm is pointed at it by calling `open()` again, which xterm 5 supports for
 * exactly this: its render loop and pixel ratio follow the new window. The
 * session, the scrollback and the React tree rendering the terminal all stay
 * here. Putting it back moves the nodes back into their slots.
 */
interface PopoutState {
  tabId: string | null
  win: Window | null
  frameName: string | null
  paneIds: string[]
  popOut: (tabId: string) => void
  popIn: () => void
}

const BOUNDS_KEY = 'pmf.popout.bounds'

/** Point a moved terminal at the window it is now in, and refit it. */
function rebind(paneId: string): void {
  const live = liveTerminal(paneId)
  const parent = live?.term.element?.parentElement
  if (live && parent) live.term.open(parent)
  live?.fit?.()
  requestAnimationFrame(() => live?.fit?.())
}

/** The popped-out terminal's page: a place for the panes and the monitor strip. */
function prepare(win: Window): HTMLElement {
  const d = win.document
  const panes = d.createElement('div')
  panes.id = 'pmf-popout-panes'
  // The live monitor strip, as it sits under the terminal in the main window.
  // PopoutStrip renders into it.
  const strip = d.createElement('div')
  strip.id = 'pmf-popout-strip'
  d.body.append(panes, strip)
  return panes
}

export const usePopout = create<PopoutState>((set, get) => ({
  tabId: null,
  win: null,
  frameName: null,
  paneIds: [],
  popOut: (tabId) => {
    const app = useApp.getState()
    const tab = app.tabs.find((x) => x.id === tabId)
    if (!tab || tab.kind === 'rdp') return
    if (get().tabId) get().popIn()
    app.setTabView(tabId, 'terminal')
    const paneIds = app.panes[tabId]?.panes.map((p) => p.id) ?? [tabId]
    if (!paneIds.some((id) => liveTerminal(id))) {
      toast(t('panel.popout.notReady'), 'info')
      return
    }
    const frameName = `pmf-popout-${tabId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80)}`
    const win = openPopoutWindow({ frameName, title: tab.title, boundsKey: BOUNDS_KEY, fallback: { w: 760, h: 460 } })
    if (!win) {
      toast(t('panel.popout.blocked'), 'error')
      return
    }
    const container = prepare(win)
    for (const id of paneIds) {
      const host = paneHost(id)
      if (host) container.appendChild(host)
    }
    for (const id of paneIds) rebind(id)
    win.addEventListener('resize', () => {
      for (const id of get().paneIds) liveTerminal(id)?.fit?.()
    })
    // Closed with the window's own X, or by the OS: put the panes back first.
    win.addEventListener('pagehide', () => {
      if (get().win === win) get().popIn()
    })
    set({ tabId, win, frameName, paneIds })
  },
  popIn: () => {
    const { win, paneIds } = get()
    if (!win) return
    set({ tabId: null, win: null, frameName: null, paneIds: [] })
    for (const id of paneIds) {
      const host = paneHost(id)
      const slot = paneSlot(id)
      if (host && slot) slot.appendChild(host)
    }
    for (const id of paneIds) rebind(id)
    if (!win.closed) {
      savePopoutBounds(BOUNDS_KEY, win)
      win.close()
    }
  }
}))
