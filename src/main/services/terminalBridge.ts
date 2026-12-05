// Main asking the window about its terminals, for the MCP terminal tools.
//
// Terminals live in the renderer: the tabs, the panes, the xterm buffers and
// the shell prompt state. An agent's request is checked in main (session,
// workspace scope, policy, approval) and only then handed to the window, which
// does the one thing asked and answers. The window never decides whether
// something is allowed; main never touches a terminal directly.

import { arrangementName, type PaneArrangement } from '../../shared/panePosition'
import { randomUUID } from 'node:crypto'

export type BridgeRequest =
  | { kind: 'list' }
  | { kind: 'read'; terminal: string; lines: number; commands?: number }
  | { kind: 'run'; terminal: string; command: string; waitMs: number; agent: string }
  | { kind: 'open'; serverId: string; agent: string }
  | { kind: 'arrange'; action: 'focus' | 'split-right' | 'split-down' | 'close' | 'pop-out' | 'put-back'; terminal: string; agent: string }

/** What the window knows about one terminal on a server. */
export interface BridgeTerminal {
  terminal: string
  tab: string
  serverId: string
  /** A session is connected. */
  live: boolean
  /** The pane the user is looking at. */
  active: boolean
  /** A command is running (only known when the shell reports OSC 133). */
  busy: boolean
  /**
   * Where it is. Optional, because a window from before these were added
   * answers without them, and the list must still work against it.
   */
  tabId?: string
  /** The pane the tab's panel describes: last clicked, whether or not the tab is on screen. */
  focused?: boolean
  /** Its tab is the one on screen. */
  tabShown?: boolean
  /** Its tab is popped out into a window of its own. */
  poppedOut?: boolean
  /** 1-based, in the tab's pane order. */
  pane?: number
  panes?: number
  arrangement?: PaneArrangement
  /** "left", "bottom right", "whole tab": see shared/panePosition.ts. */
  position?: string
}

type Sender = (msg: { id: string; request: BridgeRequest }) => boolean

let sender: Sender | null = null
const pending = new Map<string, { resolve: (v: unknown) => void; timer: ReturnType<typeof setTimeout> }>()

export function setTerminalBridgeSender(fn: Sender | null): void {
  sender = fn
}

/** Ask the window. Rejects when no window is open or it does not answer in time. */
export function askWindow<T>(request: BridgeRequest, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('The PMF Ops window did not answer.'))
    }, timeoutMs)
    pending.set(id, { resolve: resolve as (v: unknown) => void, timer })
    if (!sender || !sender({ id, request })) {
      clearTimeout(timer)
      pending.delete(id)
      reject(new Error('No PMF Ops window is open.'))
    }
  })
}

/** The window's answer to request `id`. Unknown ids are ignored. */
export function windowAnswered(id: unknown, result: unknown): void {
  if (typeof id !== 'string') return
  const p = pending.get(id)
  if (!p) return
  clearTimeout(p.timer)
  pending.delete(id)
  p.resolve(result)
}

/**
 * list_terminals' answer: the terminals this session may see, under the tab
 * that holds them, each with where it sits. `nameOf` returns null for a server
 * outside the session, whose terminals are left out entirely.
 *
 * Grouped by tab because that is how the user sees them, and because "the
 * right-hand one in that tab" is how they will refer to one. Tabs are NUMBERED,
 * not named: a tab is titled after the server it was opened on, or whatever the
 * user renamed it to, and a session that can see only the pane dropped into it
 * must not learn the name of the server it cannot see. The pane count and
 * position do say that the tab holds other panes, and nothing about them.
 */
export function formatTerminalList(all: BridgeTerminal[], nameOf: (serverId: string) => string | null): string {
  const groups = new Map<string, { shown: boolean; popped: boolean; rows: string[]; first: BridgeTerminal }>()
  for (const t of all) {
    const name = nameOf(t.serverId)
    if (name === null) continue
    const key = t.tabId ?? t.terminal
    let g = groups.get(key)
    if (!g) {
      g = { shown: t.tabShown ?? t.active, popped: t.poppedOut === true, rows: [], first: t }
      groups.set(key, g)
    }
    const split = (t.panes ?? 1) > 1
    const flags = [
      t.live ? 'connected' : 'not connected',
      split && t.focused ? 'focused in its tab' : '',
      t.active ? 'the user is looking at it' : '',
      t.busy ? 'a command is running' : ''
    ]
      .filter(Boolean)
      .join(', ')
    const where = split && t.position ? `, ${t.position} pane` : ''
    g.rows.push(`  - ${t.terminal}: ${name}${where} (${flags})`)
  }
  if (groups.size === 0) return 'No terminal is open on a server this session can see.'
  const out = ['Open terminals, by tab:']
  let n = 0
  for (const g of groups.values()) {
    const t = g.first
    const layout = t.panes && t.arrangement ? arrangementName(t.arrangement, t.panes) : null
    const notes = [layout, g.shown ? 'the tab on screen' : '', g.popped ? 'popped out into its own window' : '']
      .filter(Boolean)
      .join('; ')
    out.push(`- Tab ${++n}${notes ? ` (${notes})` : ''}:`, ...g.rows)
  }
  return out.join('\n')
}
