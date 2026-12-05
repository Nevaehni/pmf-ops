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

import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants as fsConstants, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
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

/** The model and reasoning effort to ask the CLI for. Absent means its default. */
export interface AgentChoice {
  model?: string
  effort?: string
}

const MODEL_ID = /^[A-Za-z0-9._:/-]{1,100}$/
const EFFORT = /^(?:minimal|none|low|medium|high|xhigh|max)$/

/** Only ids and levels of a safe shape reach a command line. */
export function cleanChoice(raw: unknown): AgentChoice {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  return {
    ...(typeof r.model === 'string' && MODEL_ID.test(r.model) ? { model: r.model } : {}),
    ...(typeof r.effort === 'string' && EFFORT.test(r.effort) ? { effort: r.effort } : {})
  }
}

export function argsFor(
  engine: CommandEngine,
  lastMessageFile: string,
  system: string = SYSTEM_PROMPT,
  choice: AgentChoice = {}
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
        ...(choice.model ? ['--model', choice.model] : []),
        ...(choice.effort ? ['--effort', choice.effort] : []),
        '--system-prompt',
        system
      ]
    }
  }
  return {
    program: 'codex',
    args: [
      'exec',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--color',
      'never',
      ...(choice.model ? ['--model', choice.model] : []),
      // A bare word is read as a string by Codex's -c parser, so no quotes
      // are needed, which keeps it safe on a cmd.exe line too.
      ...(choice.effort ? ['-c', `model_reasoning_effort=${choice.effort}`] : []),
      '--output-last-message',
      lastMessageFile,
      '-'
    ]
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

  const r2 = await runLocalAgent(engine, SYSTEM_PROMPT, promptFor(input), TIMEOUT_MS, cleanChoice(r))
  if (!r2.ok) return r2
  const command = cleanReply(r2.reply)
  if (!command) return { ok: false, error: `${engineName(engine)} returned no command.` }
  return { ok: true, command }
}

// ---------------------------------------------------------------------------
// Why did this command fail?
// ---------------------------------------------------------------------------

/** Constant, so it can sit on a command line safely. */
export const EXPLAIN_SYSTEM_PROMPT =
  'A shell command failed. You get the command, its exit status and the end of what it printed. Explain in two or ' +
  'three short plain sentences why it most likely failed. Then write one last line that starts with FIX: and holds a ' +
  'single shell command that fixes it or finds out more, or FIX: none when no command would help. Use placeholders ' +
  'in capitals, such as PASSWORD, for any secret. No Markdown, no code fences.'

export interface ExplainRequest {
  command: string
  exit: number | null
  /** The end of the output, already redacted by the caller. */
  output: string
  os?: string
  shell?: string
  cwd?: string
}

export type ExplainResult = { ok: true; explanation: string; fix?: string } | { ok: false; error: string }

/** The most output sent: the end, where the error usually is. */
export const EXPLAIN_MAX_OUTPUT = 6000

export function explainPrompt(r: ExplainRequest): string {
  const out = r.output.length > EXPLAIN_MAX_OUTPUT ? r.output.slice(-EXPLAIN_MAX_OUTPUT) : r.output
  const lines = [`Command: ${r.command.trim() || '(not known)'}`, `Exit status: ${r.exit ?? 'unknown'}`]
  if (r.os) lines.push(`Target system: ${r.os}`)
  if (r.shell) lines.push(`Shell: ${r.shell}`)
  if (r.cwd) lines.push(`Current directory: ${r.cwd}`)
  lines.push('Output (the end of it):', out.trim() || '(nothing)')
  return lines.join('\n')
}

/** The explanation and the suggested command, from a reply that may not follow the format exactly. */
export function parseExplanation(reply: string): { explanation: string; fix?: string } {
  const lines = reply.replace(/\r/g, '').split('\n')
  let fix: string | undefined
  const kept: string[] = []
  for (const line of lines) {
    const m = /^\s*FIX:\s*(.*)$/i.exec(line)
    if (m) {
      const cmd = cleanReply(m[1])
      fix = cmd && !/^none\.?$/i.test(cmd) ? cmd : undefined
    } else kept.push(line)
  }
  const explanation = kept.join('\n').replace(/```[\s\S]*?```/g, '').trim()
  return fix ? { explanation, fix } : { explanation }
}

export async function explainFailure(raw: unknown, redact: (text: string) => string = (t) => t): Promise<ExplainResult> {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const engine: CommandEngine = r.engine === 'codex' ? 'codex' : 'claude'
  const str = (v: unknown, max: number): string | undefined =>
    typeof v === 'string' && v.trim() ? v.slice(0, max) : undefined
  const command = str(r.command, 4000) ?? ''
  const output = typeof r.output === 'string' ? r.output.slice(-EXPLAIN_MAX_OUTPUT * 2) : ''
  if (!command && !output.trim()) return { ok: false, error: 'There is nothing to explain: no command and no output.' }
  const exit = typeof r.exit === 'number' && Number.isInteger(r.exit) ? r.exit : null
  // Everything that leaves this machine goes through the redaction first:
  // the command line can carry a password, and so can what it printed.
  const req: ExplainRequest = {
    command: redact(command),
    exit,
    output: redact(output),
    os: str(r.os, 100),
    shell: str(r.shell, 40),
    cwd: str(r.cwd, 500)
  }
  const r2 = await runLocalAgent(engine, EXPLAIN_SYSTEM_PROMPT, explainPrompt(req), TIMEOUT_MS, cleanChoice(r))
  if (!r2.ok) return r2
  const parsed = parseExplanation(r2.reply)
  if (!parsed.explanation && !parsed.fix) return { ok: false, error: `${engineName(engine)} returned nothing.` }
  return { ok: true, ...parsed }
}

/**
 * Ends the CLI and everything it started. On Windows the child is cmd.exe
 * (shell: true), and killing it leaves the CLI it launched running, still
 * holding the temporary folder as its working directory.
 */
function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
      return
    } catch {
      /* fall through */
    }
  }
  child.kill('SIGKILL')
}

/**
 * Removes a temporary folder without ever failing the caller. Windows refuses
 * to delete a folder a process still has open, which happens for a moment
 * after the CLI is killed, so a failed delete is tried once more later.
 */
function removeDir(dir: string): void {
  const attempt = (): boolean => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      return true
    } catch {
      return false
    }
  }
  if (!attempt()) setTimeout(attempt, 5_000).unref()
}

// ---------------------------------------------------------------------------
// Which CLIs this computer has
// ---------------------------------------------------------------------------
// Looked up on the login PATH, the one runLocalAgent starts them from, without
// starting either: a file named `claude` or `codex` (with a Windows extension
// on Windows) that this account may run. Cheap enough to ask each time the
// command bar opens, and cached briefly so opening and closing it does not
// re-walk the PATH.

export const ENGINES: readonly CommandEngine[] = ['claude', 'codex']
export type InstalledEngines = Record<CommandEngine, boolean>

const ENGINE_CACHE_MS = 30_000
let engineCache: { at: number; value: Promise<InstalledEngines> } | null = null

/** Is `name` a program in one of `dirs`? Pure apart from the file checks. */
export function onPath(
  name: string,
  pathValue: string,
  platform: NodeJS.Platform = process.platform,
  pathext = process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD'
): boolean {
  const win = platform === 'win32'
  const exts = win ? ['', ...pathext.split(';').filter(Boolean).map((e) => e.toLowerCase())] : ['']
  for (const dir of pathValue.split(win ? ';' : delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const file = join(dir.replace(/^"|"$/g, ''), name + ext)
      try {
        if (!statSync(file).isFile()) continue
        if (win) {
          if (ext) return true
          continue
        }
        accessSync(file, fsConstants.X_OK)
        return true
      } catch {
        /* not here */
      }
    }
  }
  return false
}

export function installedEngines(fresh = false): Promise<InstalledEngines> {
  if (!fresh && engineCache && Date.now() - engineCache.at < ENGINE_CACHE_MS) return engineCache.value
  const value = resolveLoginPath().then((path) => ({
    claude: onPath('claude', path),
    codex: onPath('codex', path)
  }))
  engineCache = { at: Date.now(), value }
  return value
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
  timeoutMs = TIMEOUT_MS,
  choice: AgentChoice = {}
): Promise<{ ok: true; reply: string } | { ok: false; error: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'pmf-aicmd-'))
  const lastMessage = join(dir, 'reply.txt')
  const { program, args } = argsFor(engine, lastMessage, system, choice)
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
      const timer = setTimeout(() => killTree(child), timeoutMs)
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
    if (out.missing) return { ok: false, error: `${name} was not found. Install it, or choose another one next to the question.` }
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
    removeDir(dir)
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
  // A recording alone is a report: with no words, the steps have to say it.
  const description =
    (typeof r.description === 'string' ? r.description.trim().slice(0, 4000) : '') ||
    '(Not described. Work out what went wrong from the recorded steps and errors below.)'
  // The head: the steps and errors lead, and the raw trace after them is what may go.
  const tail = diagnostics.length > MAX_DIAGNOSTICS ? diagnostics.slice(0, MAX_DIAGNOSTICS) : diagnostics
  const prompt = `What went wrong, in the user's words:\n${description}\n\nDiagnostics:\n${tail}`
  const out = await runLocalAgent(engine, BUG_SYSTEM_PROMPT, prompt, 180_000, cleanChoice(r))
  if (!out.ok) return out
  return { ok: true, draft: out.reply.trim() }
}

// --- Which models the CLI offers -------------------------------------------
//
// Read from the CLI each time rather than kept in a list here: both change
// their models more often than this app ships.
//
//   Claude Code  The SDK's `initialize` control request answers with the
//                models this account can use and the effort levels of each.
//                It starts no conversation and calls no model.
//   Codex        `codex app-server` answers `model/list` the same way.

export interface CliModel {
  id: string
  name: string
  description?: string
  /** Reasoning levels this model takes; empty when it takes none. */
  efforts: string[]
  defaultEffort?: string
}

const listCache = new Map<CommandEngine, { at: number; models: CliModel[] }>()
const LIST_TTL_MS = 10 * 60_000

/** Claude Code's `initialize` answer, as models. */
export function parseClaudeModels(response: unknown): CliModel[] {
  const list = (response as { models?: unknown })?.models
  if (!Array.isArray(list)) return []
  return list
    .filter((m): m is Record<string, unknown> => typeof m === 'object' && m !== null && typeof m.value === 'string')
    .filter((m) => m.value !== 'default')
    .map((m) => ({
      id: String(m.value),
      name: typeof m.displayName === 'string' ? m.displayName : String(m.value),
      ...(typeof m.description === 'string' ? { description: m.description } : {}),
      efforts: Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e): e is string => typeof e === 'string') : []
    }))
}

/** Codex's `model/list` answer, as models. Shapes vary by version, so read loosely. */
export function parseCodexModels(result: unknown): CliModel[] {
  const r = result as { data?: unknown; models?: unknown; items?: unknown }
  const list = Array.isArray(r?.data) ? r.data : Array.isArray(r?.models) ? r.models : Array.isArray(r?.items) ? r.items : []
  return list
    .filter((m): m is Record<string, unknown> => typeof m === 'object' && m !== null)
    .map((m) => {
      const id = String(m.model ?? m.id ?? m.slug ?? '')
      const raw = (m.supportedReasoningEfforts ?? m.supported_reasoning_efforts ?? m.reasoningEfforts ?? []) as unknown[]
      const efforts = raw
        .map((e) => (typeof e === 'string' ? e : String((e as { reasoningEffort?: unknown; effort?: unknown })?.reasoningEffort ?? (e as { effort?: unknown })?.effort ?? '')))
        .filter(Boolean)
      const def = m.defaultReasoningEffort ?? m.default_reasoning_effort
      return {
        id,
        name: typeof m.displayName === 'string' ? m.displayName : typeof m.display_name === 'string' ? m.display_name : id,
        ...(typeof m.description === 'string' ? { description: m.description } : {}),
        efforts,
        ...(typeof def === 'string' ? { defaultEffort: def } : {})
      }
    })
    .filter((m) => MODEL_ID.test(m.id))
}

/** Start a CLI, send it JSON lines, and resolve with the first line `pick` accepts. */
async function askCli(
  program: string,
  args: string[],
  lines: unknown[],
  pick: (msg: Record<string, unknown>) => unknown | undefined,
  timeoutMs = 30_000
): Promise<{ ok: true; value: unknown } | { ok: false; error: string; missing?: boolean }> {
  const dir = mkdtempSync(join(tmpdir(), 'pmf-aicmd-'))
  const win = process.platform === 'win32'
  const env = { ...process.env, PATH: await resolveLoginPath(), NO_COLOR: '1' }
  try {
    return await new Promise((resolve) => {
      const child = spawn(program, win ? args.map(winQuote) : args, { cwd: dir, env, windowsHide: true, shell: win })
      let buf = ''
      let stderr = ''
      let done = false
      const finish = (v: { ok: true; value: unknown } | { ok: false; error: string; missing?: boolean }): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        killTree(child)
        resolve(v)
      }
      const timer = setTimeout(() => finish({ ok: false, error: 'It did not answer in time.' }), timeoutMs)
      child.stdout?.on('data', (c: Buffer) => {
        buf += c.toString('utf8')
        let nl: number
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          try {
            const got = pick(JSON.parse(line) as Record<string, unknown>)
            if (got !== undefined) finish({ ok: true, value: got })
          } catch {
            /* not JSON: a banner or a log line */
          }
        }
      })
      child.stderr?.on('data', (c: Buffer) => (stderr += c.toString('utf8')))
      child.on('error', (err: NodeJS.ErrnoException) => finish({ ok: false, error: err.message, missing: err.code === 'ENOENT' }))
      child.on('close', (code) =>
        finish({
          ok: false,
          missing: code === 9009 || /is not recognized as an internal/.test(stderr),
          error: stderr.trim().split('\n').slice(-1)[0] || 'It exited without listing models.'
        })
      )
      for (const l of lines) child.stdin?.write(`${JSON.stringify(l)}\n`)
    })
  } finally {
    removeDir(dir)
  }
}

export async function listModels(
  raw: unknown,
  fresh = false
): Promise<{ ok: true; models: CliModel[] } | { ok: false; error: string }> {
  const engine: CommandEngine = raw === 'codex' ? 'codex' : 'claude'
  const cached = listCache.get(engine)
  if (!fresh && cached && Date.now() - cached.at < LIST_TTL_MS) return { ok: true, models: cached.models }
  const r =
    engine === 'claude'
      ? await askCli(
          'claude',
          ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--no-session-persistence'],
          [{ type: 'control_request', request_id: 'pmf-models', request: { subtype: 'initialize' } }],
          (m) => {
            const resp = m.type === 'control_response' ? (m.response as Record<string, unknown> | undefined) : undefined
            return resp?.request_id === 'pmf-models' ? resp.response ?? null : undefined
          }
        )
      : await askCli(
          'codex',
          ['app-server'],
          [
            { id: 1, method: 'initialize', params: { clientInfo: { name: 'pmf-ops', title: 'PMF Ops', version: '1' } } },
            { method: 'initialized' },
            { id: 2, method: 'model/list', params: {} }
          ],
          (m) => (m.id === 2 ? (m.result ?? { error: m.error }) : undefined)
        )
  const name = engineName(engine)
  if (!r.ok) {
    return { ok: false, error: r.missing ? `${name} was not found.` : `${name} did not list its models: ${r.error}` }
  }
  const models = engine === 'claude' ? parseClaudeModels(r.value) : parseCodexModels(r.value)
  if (!models.length) return { ok: false, error: `${name} listed no models.` }
  listCache.set(engine, { at: Date.now(), models })
  return { ok: true, models }
}
