import { create } from 'zustand'
import { useApp } from './app'
import { toast } from './toast'
import { t } from '../lib/i18n'
import { liveTerminal } from '../lib/terminalRegistry'
import { paneHost, paneSlot } from '../lib/paneHosts'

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

function loadBounds(): { w: number; h: number } {
  try {
    const b = JSON.parse(localStorage.getItem(BOUNDS_KEY) ?? 'null') as { w?: unknown; h?: unknown } | null
    if (b && typeof b.w === 'number' && typeof b.h === 'number') {
      return { w: Math.min(Math.max(b.w, 360), 4000), h: Math.min(Math.max(b.h, 200), 3000) }
    }
  } catch {
    /* storage unavailable */
  }
  return { w: 760, h: 460 }
}

function saveBounds(win: Window): void {
  try {
    localStorage.setItem(BOUNDS_KEY, JSON.stringify({ w: win.outerWidth, h: win.outerHeight }))
  } catch {
    /* storage unavailable */
  }
}

/** Point a moved terminal at the window it is now in, and refit it. */
function rebind(paneId: string): void {
  const live = liveTerminal(paneId)
  const parent = live?.term.element?.parentElement
  if (live && parent) live.term.open(parent)
  live?.fit?.()
  requestAnimationFrame(() => live?.fit?.())
}

/** The popped-out page: the app's styles, theme and a place for the panes. */
function prepare(win: Window, title: string): HTMLElement {
  const d = win.document
  d.title = `${title} - PMF Ops`
  // Stylesheets are linked relative to the app's own URL; about:blank has none.
  const base = d.createElement('base')
  base.href = document.baseURI
  d.head.appendChild(base)
  for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    d.head.appendChild(node.cloneNode(true))
  }
  for (const attr of document.documentElement.attributes) d.documentElement.setAttribute(attr.name, attr.value)
  d.body.className = 'popout-window'
  const bar = d.createElement('div')
  bar.id = 'pmf-popout-bar'
  const panes = d.createElement('div')
  panes.id = 'pmf-popout-panes'
  // The live monitor strip, as it sits under the terminal in the main window.
  // PopoutStrip renders into it.
  const strip = d.createElement('div')
  strip.id = 'pmf-popout-strip'
  d.body.append(bar, panes, strip)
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
    const { w, h } = loadBounds()
    const win = window.open('about:blank', frameName, `width=${w},height=${h}`)
    if (!win) {
      toast(t('panel.popout.blocked'), 'error')
      return
    }
    const container = prepare(win, tab.title)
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
      saveBounds(win)
      win.close()
    }
  }
}))
