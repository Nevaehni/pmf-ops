// Main asking the window about its terminals, for the MCP terminal tools.
//
// Terminals live in the renderer: the tabs, the panes, the xterm buffers and
// the shell prompt state. An agent's request is checked in main (session,
// workspace scope, policy, approval) and only then handed to the window, which
// does the one thing asked and answers. The window never decides whether
// something is allowed; main never touches a terminal directly.

import { randomUUID } from 'node:crypto'

export type BridgeRequest =
  | { kind: 'list' }
  | { kind: 'read'; terminal: string; lines: number }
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
