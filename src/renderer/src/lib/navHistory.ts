import { useApp } from '../store/app'
import { useNav } from '../store/nav'

/**
 * Back and forward between the places the app has shown, like a browser's.
 *
 * The mouse's back and forward buttons did nothing: the app is one page with
 * its location in two stores, so there was no history for them to walk.
 * This keeps one: the rail destination and the tab or section within it
 * (Monitoring and Operations tabs, Settings sections, AI & MCP pages, the
 * Tunnels tabs). Terminal tabs and dialogs are not places: a dialog is
 * answered, not navigated away from, so back does nothing while one is open.
 *
 * Driven by the mouse's side buttons and by Alt+Left / Alt+Right, except where
 * focus is in a text field or a terminal, whose Alt+arrows belong to the shell.
 */

interface Place {
  activity: string
  tunnelsTab: string
  aiSection: string
  settingsSection: string
  monitorTab: string
  operationsTab: string
  fleetRail: string
}

const LIMIT = 50

function here(): Place {
  const a = useApp.getState()
  const n = useNav.getState()
  return {
    activity: a.activity,
    tunnelsTab: a.tunnelsTab,
    aiSection: n.aiSection,
    settingsSection: n.settingsSection,
    monitorTab: n.monitorTab,
    operationsTab: n.operationsTab,
    fleetRail: n.fleetRail
  }
}

/** The part of a place that matters on its page: a sub-tab of another page is not a move. */
function keyOf(p: Place): string {
  switch (p.activity) {
    case 'monitor':
      return `monitor/${p.fleetRail}/${p.fleetRail === 'operations' ? p.operationsTab : p.monitorTab}`
    case 'settings':
      return `settings/${p.settingsSection}`
    case 'ai':
      return `ai/${p.aiSection}`
    case 'tunnels':
      return `tunnels/${p.tunnelsTab}`
    default:
      return p.activity
  }
}

let stack: Place[] = []
let at = -1
let moving = false
let pending = false

function record(): void {
  pending = false
  if (moving) return
  const p = here()
  if (at >= 0 && keyOf(stack[at]) === keyOf(p)) {
    stack[at] = p
    return
  }
  stack = [...stack.slice(0, at + 1), p].slice(-LIMIT)
  at = stack.length - 1
}

/** After the current task: one click often sets both stores, and that is one move. */
function schedule(): void {
  if (pending || moving) return
  pending = true
  queueMicrotask(record)
}

function go(to: number): boolean {
  if (to < 0 || to >= stack.length || to === at) return false
  const p = stack[to]
  at = to
  moving = true
  try {
    useNav.setState({
      aiSection: p.aiSection as never,
      settingsSection: p.settingsSection as never,
      monitorTab: p.monitorTab as never,
      operationsTab: p.operationsTab as never,
      fleetRail: p.fleetRail as never
    })
    useApp.setState({ tunnelsTab: p.tunnelsTab as never })
    useApp.getState().setActivity(p.activity as never)
  } finally {
    moving = false
  }
  return true
}

export const navBack = (): boolean => go(at - 1)
export const navForward = (): boolean => go(at + 1)
export const canNavBack = (): boolean => at > 0
export const canNavForward = (): boolean => at < stack.length - 1

/** Where focus is typing: Alt+arrows there are the field's or the shell's. */
function typing(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null
  if (!el) return false
  return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], .xterm, .cm-editor')
}

function dialogOpen(): boolean {
  return document.querySelector('[role="dialog"][aria-modal="true"]') !== null
}

let installed = false

/** Install once, at startup. */
export function installNavHistory(): () => void {
  if (installed) return () => {}
  installed = true
  stack = [here()]
  at = 0
  const offApp = useApp.subscribe((s, prev) => {
    if (s.activity !== prev.activity || s.tunnelsTab !== prev.tunnelsTab) schedule()
  })
  const offNav = useNav.subscribe((s, prev) => {
    if (
      s.aiSection !== prev.aiSection ||
      s.settingsSection !== prev.settingsSection ||
      s.monitorTab !== prev.monitorTab ||
      s.operationsTab !== prev.operationsTab ||
      s.fleetRail !== prev.fleetRail
    )
      schedule()
  })

  // Mouse buttons 3 and 4 are back and forward (XButton1/2 on Windows, 8/9 on X11).
  const onMouseDown = (e: MouseEvent): void => {
    if (e.button === 3 || e.button === 4) e.preventDefault()
  }
  const onMouseUp = (e: MouseEvent): void => {
    if (e.button !== 3 && e.button !== 4) return
    e.preventDefault()
    if (dialogOpen()) return
    if (e.button === 3) navBack()
    else navForward()
  }
  const onKey = (e: KeyboardEvent): void => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    if (typing(e.target) || dialogOpen()) return
    const moved = e.key === 'ArrowLeft' ? navBack() : navForward()
    if (moved) e.preventDefault()
  }
  window.addEventListener('mousedown', onMouseDown, true)
  window.addEventListener('mouseup', onMouseUp, true)
  window.addEventListener('keydown', onKey)
  return () => {
    offApp()
    offNav()
    window.removeEventListener('mousedown', onMouseDown, true)
    window.removeEventListener('mouseup', onMouseUp, true)
    window.removeEventListener('keydown', onKey)
    installed = false
  }
}
