// The terminal's AI command helper: a described task in, one shell command out.
//
// It runs the user's own Claude Code or Codex CLI on this computer, so the
// server needs neither and no API key passes through PMF Ops. Each run is a
// one-shot, tool-less call in an empty temporary folder:
//
//   Claude Code  claude -p --tools "" --strict-mcp-config --no-session-persistence
//                With no tools it cannot read, write or run anything; it only
//                answers. No MCP servers are loaded and nothing is saved.
//   Codex        codex exec --sandbox read-only --skip-git-repo-check
//                The last message is read from --output-last-message.
//
// The request travels on stdin and every argument is a constant, so nothing
// the user types is ever parsed by a shell, including on Windows, where the
// npm shims are .cmd files that can only be started through one.
//
// The answer is only ever shown. Inserting it into a terminal is a separate
// click, and it is typed without Enter.

import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveLoginPath } from './localExec'

export type CommandEngine = 'claude' | 'codex'

export interface CommandRequest {
  engine: CommandEngine
  /** What the user wants done, in their words. */
  request: string
  /** The target, so the command fits it: "Ubuntu 22.04", "macOS", "Windows". */
  os?: string
  /** The shell the command will be typed into: "bash", "zsh", "pwsh". */
  shell?: string
  cwd?: string
}

export type CommandResult = { ok: true; command: string } | { ok: false; error: string }

const TIMEOUT_MS = 90_000

/** Constant, so it can sit on a command line safely. */
export const SYSTEM_PROMPT =
  'You turn a request into a single shell command. Reply with the command only: no explanation, no Markdown, no code fences. ' +
  'If it takes several steps, join them on one line with &&. Use placeholders in capitals, such as PASSWORD, for any secret.'

export function promptFor(r: CommandRequest): string {
  const lines = [`Request: ${r.request.trim()}`]
  if (r.os) lines.push(`Target system: ${r.os}`)
  if (r.shell) lines.push(`Shell: ${r.shell}`)
  if (r.cwd) lines.push(`Current directory: ${r.cwd}`)
  return lines.join('\n')
}

/** The command from a reply that may still carry fences, a prompt sign or prose. */
export function cleanReply(reply: string): string {
  let text = reply.trim()
  const fenced = /```[a-zA-Z0-9_-]*\n([\s\S]*?)```/.exec(text)
  if (fenced) text = fenced[1].trim()
  text = text.replace(/^`+|`+$/g, '').trim()
  const lines = text
    .split('\n')
    .map((l) => l.replace(/^\s*[$#>]\s+/, '').trimEnd())
    .filter((l) => l.trim().length > 0)
  return lines.join('\n').trim()
}

/** cmd.exe quoting for a constant argument. Only constants come through here. */
const winQuote = (a: string): string => `"${a.replace(/"/g, '""')}"`

export function argsFor(
  engine: CommandEngine,
  lastMessageFile: string,
  system: string = SYSTEM_PROMPT
): { program: string; args: string[] } {
  if (engine === 'claude') {
    return {
      program: 'claude',
      args: [
        '-p',
        '--output-format',
        'text',
        '--tools',
        '',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--system-prompt',
        system
      ]
    }
  }
  return {
    program: 'codex',
    args: ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--color', 'never', '--output-last-message', lastMessageFile, '-']
  }
}

export async function suggestCommand(raw: unknown): Promise<CommandResult> {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const engine: CommandEngine = r.engine === 'codex' ? 'codex' : 'claude'
  const str = (v: unknown, max: number): string | undefined =>
    typeof v === 'string' && v.trim() ? v.slice(0, max) : undefined
  const request = str(r.request, 2000)
  if (!request) return { ok: false, error: 'Describe the command first.' }
  const input: CommandRequest = { engine, request, os: str(r.os, 100), shell: str(r.shell, 40), cwd: str(r.cwd, 500) }

  const r2 = await runLocalAgent(engine, SYSTEM_PROMPT, promptFor(input))
  if (!r2.ok) return r2
  const command = cleanReply(r2.reply)
  if (!command) return { ok: false, error: `${engineName(engine)} returned no command.` }
  return { ok: true, command }
}

export const engineName = (engine: CommandEngine): string => (engine === 'claude' ? 'Claude Code' : 'Codex')

/**
 * One tool-less run of the user's own CLI: `system` (a constant) as the
 * instructions, `prompt` on stdin, in an empty temporary folder. Shared by the
 * command helper and the bug report draft.
 */
export async function runLocalAgent(
  engine: CommandEngine,
  system: string,
  prompt: string,
  timeoutMs = TIMEOUT_MS
): Promise<{ ok: true; reply: string } | { ok: false; error: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'pmf-aicmd-'))
  const lastMessage = join(dir, 'reply.txt')
  const { program, args } = argsFor(engine, lastMessage, system)
  const win = process.platform === 'win32'
  const stdin = engine === 'claude' ? prompt : `${system}\n\n${prompt}`
  const env = { ...process.env, PATH: await resolveLoginPath(), NO_COLOR: '1' }

  try {
    const out = await new Promise<{ code: number | null; stdout: string; stderr: string; missing: boolean }>((resolve) => {
      const child = spawn(program, win ? args.map(winQuote) : args, {
        cwd: dir,
        env,
        windowsHide: true,
        shell: win
      })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
      child.stdout?.on('data', (c: Buffer) => (stdout += c.toString('utf8')))
      child.stderr?.on('data', (c: Buffer) => (stderr += c.toString('utf8')))
      child.on('error', (err: NodeJS.ErrnoException) => {
        clearTimeout(timer)
        resolve({ code: null, stdout, stderr: err.message, missing: err.code === 'ENOENT' })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        // cmd.exe reports a missing program as exit 9009, not ENOENT.
        resolve({ code, stdout, stderr, missing: code === 9009 || /is not recognized as an internal/.test(stderr) })
      })
      child.stdin?.end(stdin)
    })
    const name = engineName(engine)
    if (out.missing) return { ok: false, error: `${name} was not found. Install it, or choose the other one in Settings, Terminal.` }
    let reply = out.stdout
    if (engine === 'codex') {
      try {
        reply = readFileSync(lastMessage, 'utf8')
      } catch {
        /* fall back to stdout */
      }
    }
    if (out.code !== 0 || !reply.trim()) {
      const why = out.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300)
      return { ok: false, error: why ? `${name} failed: ${why}` : `${name} returned nothing.` }
    }
    return { ok: true, reply }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// --- The bug report draft ----------------------------------------------------

/** Constant, so it can sit on a command line safely. */
export const BUG_SYSTEM_PROMPT =
  'You help a user file a bug report about the PMF Ops desktop app. You get what they said went wrong and the ' +
  'diagnostics the app collected. Write a short plain-text report with these headings: Summary, What happened, ' +
  'Steps to reproduce, Relevant diagnostics, Likely area. Under Relevant diagnostics quote only the lines that bear ' +
  'on the problem. Write HOST, IP, USER or PATH in place of any hostname, IP address, username or file path. ' +
  'Do not invent anything the description and diagnostics do not show.'

/** How much of the diagnostics goes to the model: the end, where the trace is newest. */
const MAX_DIAGNOSTICS = 60_000

export async function draftBugReport(
  raw: unknown,
  diagnostics: string
): Promise<{ ok: true; draft: string } | { ok: false; error: string }> {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const engine: CommandEngine = r.engine === 'codex' ? 'codex' : 'claude'
  const description = typeof r.description === 'string' ? r.description.trim().slice(0, 4000) : ''
  if (!description) return { ok: false, error: 'Describe what went wrong first.' }
  const tail = diagnostics.length > MAX_DIAGNOSTICS ? diagnostics.slice(-MAX_DIAGNOSTICS) : diagnostics
  const prompt = `What went wrong, in the user's words:\n${description}\n\nDiagnostics:\n${tail}`
  const out = await runLocalAgent(engine, BUG_SYSTEM_PROMPT, prompt, 180_000)
  if (!out.ok) return out
  return { ok: true, draft: out.reply.trim() }
}
