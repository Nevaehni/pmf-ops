// The commands typed into terminals, for the History view and the MCP tools
// that read it. Shared by main (which stores and redacts) and the renderer
// (which captures and shows).

/** One command, as it was on screen when Enter was pressed. */
export interface CommandEntry {
  id: string
  /** Epoch ms. */
  at: number
  /** `server:<id>` or `local:<shell id>`: the connection it ran on. */
  target: string
  command: string
  /** The working directory the shell last reported, when it reported one. */
  cwd?: string
  /** What it printed, as it was on screen, redacted and capped. Absent when
   *  output is not recorded, or it ran in a full-screen program. */
  output?: string
  /** The output was recorded and later dropped to keep the history file
   *  within its size budget (shared/historyLimit.ts). */
  outputDropped?: true
}

export const MAX_COMMAND_ENTRIES = 5000
export const MAX_COMMAND_AGE_MS = 90 * 86_400_000
export const MAX_COMMAND_LENGTH = 4096
export const MAX_OUTPUT_LINES = 2000
export const MAX_OUTPUT_CHARS = 128_000

/** Output kept to the caps: the first lines, and a note saying how many went. */
export function capOutput(text: string): string {
  let lines = text.replace(/\r/g, '').split('\n')
  let dropped = 0
  if (lines.length > MAX_OUTPUT_LINES) {
    dropped = lines.length - MAX_OUTPUT_LINES
    lines = lines.slice(0, MAX_OUTPUT_LINES)
  }
  let out = lines.join('\n')
  if (out.length > MAX_OUTPUT_CHARS) out = out.slice(0, MAX_OUTPUT_CHARS)
  return dropped ? `${out}\n[${dropped} more lines not kept]` : out
}

const TARGET = /^(server|local):[A-Za-z0-9._:@-]{1,200}$/
const ID = /^[A-Za-z0-9_-]{6,64}$/

export function commandTarget(tab: { kind: string; serverId?: string; shellId?: string }): string | null {
  if (tab.kind === 'ssh' && tab.serverId) return `server:${tab.serverId}`
  if (tab.kind === 'local' && tab.shellId) return `local:${tab.shellId}`
  return null
}

export function isCommandTarget(v: unknown): v is string {
  return typeof v === 'string' && TARGET.test(v)
}

/** Rebuilt field by field, so nothing else rides along. Null when invalid. */
export function sanitizeCommandEntry(raw: unknown): CommandEntry | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ID.test(r.id)) return null
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || r.at <= 0) return null
  if (!isCommandTarget(r.target)) return null
  if (typeof r.command !== 'string') return null
  const command = r.command.replace(/[\r\n]+/g, ' ').trim()
  if (!command || command.length > MAX_COMMAND_LENGTH) return null
  const entry: CommandEntry = { id: r.id, at: r.at, target: r.target, command }
  if (typeof r.cwd === 'string' && r.cwd.length > 0 && r.cwd.length <= 1024) entry.cwd = r.cwd
  if (typeof r.output === 'string' && r.output.length > 0) entry.output = capOutput(r.output)
  else if (r.outputDropped === true) entry.outputDropped = true
  return entry
}

/**
 * Commands that only tidy or leave the terminal, typed bare. Kept, they filled
 * the history with lines nobody runs again and pushed real ones off the screen.
 */
const TRIVIAL = new Set(['clear', 'cls', 'reset', 'exit', 'logout'])

/** Whether a command is not worth keeping in the history. */
export function isTrivialCommand(command: string): boolean {
  return TRIVIAL.has(command.trim())
}

/**
 * Credentials typed on a command line, on top of the patterns every log gets.
 * Shaped for flags, which the output rules do not look for.
 */
export function redactCommandLine(command: string): string {
  return command
    .replace(/(\s--?(?:password|passwd|pass|token|secret|api-?key|auth-token)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]')
    .replace(/(\bsshpass\s+-p\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]')
    .replace(/(\s(?:-u|--user)[\s=]+[^:\s]+:)("[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]')
}
