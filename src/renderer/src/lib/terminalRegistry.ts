import type { Terminal } from '@xterm/xterm'
import type { PromptState } from './clickToMove'
import type { CommandBlocks } from './commandBlocks'

/**
 * Live terminals by pane id, for what acts on a terminal from outside it: the
 * MCP terminal tools (via hooks/useTerminalBridge.ts). Registered by
 * useTerminalSession while a session is connected.
 */
export interface LiveTerminal {
  term: Terminal
  /** Send to the shell, exactly as typing would. */
  write(data: string): void
  prompt(): PromptState
  /** The commands the shell reported (OSC 133), for read_terminal's command list. */
  blocks?(): CommandBlocks | null
  /** Fit the terminal to its container, after it moved or its window resized. */
  fit?(): void
}

const live = new Map<string, LiveTerminal>()

export function registerTerminal(paneId: string, t: LiveTerminal): () => void {
  live.set(paneId, t)
  return () => {
    if (live.get(paneId) === t) live.delete(paneId)
  }
}

export function liveTerminal(paneId: string): LiveTerminal | undefined {
  return live.get(paneId)
}

/** Rows `from`..`to` of the normal buffer as text, trailing blanks dropped. */
export function rowsText(term: Terminal, from: number, to: number): string {
  const buf = term.buffer.normal
  const out: string[] = []
  for (let r = Math.max(0, from); r <= to; r++) {
    const line = buf.getLine(r)
    if (!line) continue
    const text = line.translateToString(true)
    if (line.isWrapped && out.length) out[out.length - 1] += text
    else out.push(text)
  }
  while (out.length && !out[out.length - 1].trim()) out.pop()
  return out.join('\n')
}

/** The last `lines` rows the user can scroll to, as text. */
export function screenText(term: Terminal, lines: number): string {
  const buf = term.buffer.normal
  const end = buf.baseY + buf.cursorY
  return rowsText(term, end - Math.max(1, lines) + 1, end)
}

export interface RunResult {
  ok: boolean
  error?: string
  output?: string
  /** False when it was still running when the wait ended. */
  finished?: boolean
}

const MAX_OUTPUT = 64 * 1024

/**
 * Type a command into a terminal and press Enter, as the user would, then
 * wait for it to finish and return what it printed.
 *
 * Finished means the shell reported the command done (OSC 133 D) when it
 * reports marks, otherwise output going quiet for a moment. Refused in a
 * full-screen program and while a command is already running: typing there
 * would go to that program, not to the shell.
 */
export function runVisibly(t: LiveTerminal, command: string, waitMs: number): Promise<RunResult> {
  const { term } = t
  if (term.buffer.active.type === 'alternate') {
    return Promise.resolve({ ok: false, error: 'A full-screen program is open in that terminal.' })
  }
  if (t.prompt().running) return Promise.resolve({ ok: false, error: 'A command is still running in that terminal.' })
  const marker = term.registerMarker(0)
  if (!marker) return Promise.resolve({ ok: false, error: 'That terminal is not ready.' })

  return new Promise((resolve) => {
    let sawRunning = false
    let quiet: ReturnType<typeof setTimeout> | null = null
    const QUIET_MS = 1500
    const finish = (finished: boolean): void => {
      clearInterval(poll)
      clearTimeout(limit)
      if (quiet) clearTimeout(quiet)
      parsed.dispose()
      const start = marker.line
      marker.dispose()
      const buf = term.buffer.normal
      let end = buf.baseY + buf.cursorY
      // Drop the fresh prompt the shell printed after the command.
      if (finished && end > start) end--
      let output = start >= 0 ? rowsText(term, start + 1, end) : ''
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT)
      resolve({ ok: true, output, finished })
    }
    const parsed = term.onWriteParsed(() => {
      if (sawRunning) return
      if (quiet) clearTimeout(quiet)
      quiet = setTimeout(() => finish(true), QUIET_MS)
    })
    // With OSC 133 the shell says when the command started and ended.
    const poll = setInterval(() => {
      const running = t.prompt().running
      if (running) {
        sawRunning = true
        if (quiet) clearTimeout(quiet)
      } else if (sawRunning) finish(true)
    }, 100)
    const limit = setTimeout(() => finish(false), Math.max(1000, waitMs))
    t.write(command)
    t.write('\r')
  })
}
