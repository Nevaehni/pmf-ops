// The Chat tab's engine: the user's own Codex, run as `codex app-server`.
//
// Codex answers JSON-RPC on stdio, one message per line. It keeps the
// conversations itself, signs in with the user's own account and streams what
// it does as notifications. PMF Ops is attached to it as an MCP server over the
// local HTTP endpoint, with a session of its own ("Codex (PMF Ops chat)"), so
// everything the chat does to a server goes through the same profiles,
// approvals and audit log as any other agent.
//
// What main decides, and the window cannot change:
//
//   Working folder  A folder of the chat's own under userData. Conversations
//                   are listed by it, so the chat shows its own and not every
//                   Codex session on the machine.
//   Sandbox         read-only. Codex's own shell runs on this computer, not on
//                   a server; it can look but not change anything without
//                   asking.
//   Approvals       on-request: Codex asks before leaving the sandbox, and the
//                   question is shown in the chat.
//   MCP servers     PMF Ops under CHAT_MCP_SERVER_KEY, with its token in an
//                   environment variable, never on the command line. Entries
//                   the user's own Codex config holds for PMF Ops are switched
//                   off for this process only, so the model sees one PMF Ops.
//
// The window can only make the calls in ChatCall, and main builds the params.

import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { codexVersion } from '../../shared/chatCommands'
import {
  CHAT_APPROVAL_DECISIONS,
  CHAT_APPROVAL_METHODS,
  CHAT_INPUT_METHODS,
  CHAT_MCP_SERVER_KEY,
  CHAT_TOKEN_ENV,
  isOwnToolApproval,
  ownToolApprovalAnswer,
  type ChatApprovalDecision,
  type ChatCall,
  type ChatCallResult,
  type ChatEvent,
  type ChatStatus
} from '../../shared/codexChat'

/** Constant, and English: it is read by the model, not by the user. */
export const CHAT_INSTRUCTIONS =
  'You are the assistant inside PMF Ops, a desktop app for working with servers over SSH, databases, tunnels and a vault. ' +
  `The user's servers, databases and workspaces are reachable only through the ${CHAT_MCP_SERVER_KEY} MCP tools: use them to look things up and to act. ` +
  'Never ask the user for a password, private key or other secret: PMF Ops resolves credentials itself and never shows them to you. ' +
  'PMF Ops may hold an action until the user approves it. If a tool says a request is waiting for approval or was refused, say so plainly and do not try another way around it. ' +
  "Your own shell runs on the user's computer, not on their servers, and is read-only with no network: never use it to reach a server (ssh, scp, psql, curl to a server and the like), use the PMF Ops tools instead. " +
  'If a PMF Ops tool is refused, quote its reason: it names the access profile or rule that refused it and what the user can change. ' +
  'Answer in the language the user writes in. Keep answers short and use Markdown.'

export interface PmfOpsLink {
  port: number
  token: string
  sessionId: string
}

export interface CodexChatDeps {
  /** The chat's working folder. Created on start. */
  cwd: string
  /** PATH as a login shell sees it, so a CLI installed by npm or Homebrew is found. */
  resolvePath: () => Promise<string>
  /** Text of the user's own ~/.codex/config.toml, or '' when there is none. */
  readUserConfig: () => string
  /** Keys PMF Ops is registered under in a client's config, current and retired. */
  pmfOpsKeys: readonly string[]
  /** A PMF Ops session for the chat, or why there is none. */
  connectPmfOps: () => Promise<PmfOpsLink | { error: string }>
  releasePmfOps: (sessionId: string) => void
  emit: (e: ChatEvent) => void
  /** For tests. */
  program?: string
  spawnImpl?: typeof spawn
  platform?: NodeJS.Platform
}

const MODEL_ID = /^[A-Za-z0-9._:/-]{1,100}$/
const EFFORT = /^(?:minimal|none|low|medium|high|xhigh|max)$/
const THREAD_ID = /^[A-Za-z0-9-]{1,100}$/
const CALL_TIMEOUT_MS = 60_000
const MAX_TEXT = 100_000

// Images the person adds to a message. The window hands main the bytes, main
// writes them under the chat folder and gives back an id, and a message names
// its images by id only: the window never points Codex at a path of its own
// choosing. Old ones are cleared on start.
export const ATTACHMENT_DIR = 'attachments'
const ATTACHMENT_ID = /^[a-f0-9]{32}\.(?:png|jpe?g|gif|webp)$/
const ATTACHMENT_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
}
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const MAX_ATTACHMENTS = 10
const ATTACHMENT_TTL_MS = 30 * 24 * 60 * 60_000

/** cmd.exe quoting, as in aiCommand.ts. Only constants and checked values come through here. */
const winQuote = (a: string): string => `"${a.replace(/"/g, '""')}"`

/**
 * The `-c` overrides for this process. No value carries a quote or a space, so
 * they are the same on a cmd.exe line: Codex reads a value that is not TOML (a
 * URL, a bare word) as a plain string.
 */
export function overridesFor(port: number | null, userConfig: string, pmfOpsKeys: readonly string[]): string[] {
  const args: string[] = []
  for (const key of pmfOpsKeys) {
    // A table header for that key, quoted or not. Setting `enabled` on a key
    // the file does not have would create a server with no command and fail.
    const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\.(?:"${escapeRe(key)}"|${escapeRe(key)})\\s*\\]`, 'm')
    if (header.test(userConfig)) args.push('-c', `mcp_servers.${key}.enabled=false`)
  }
  if (port !== null) {
    args.push('-c', `mcp_servers.${CHAT_MCP_SERVER_KEY}.url=http://127.0.0.1:${port}/mcp`)
    args.push('-c', `mcp_servers.${CHAT_MCP_SERVER_KEY}.bearer_token_env_var=${CHAT_TOKEN_ENV}`)
  }
  return args
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const optModel = (v: unknown): string | undefined => (typeof v === 'string' && MODEL_ID.test(v) ? v : undefined)
const optEffort = (v: unknown): string | undefined => (typeof v === 'string' && EFFORT.test(v) ? v : undefined)
const threadId = (v: unknown): string => {
  if (typeof v !== 'string' || !THREAD_ID.test(v)) throw new Error('That conversation id is not valid.')
  return v
}

/**
 * The window's call, as the request Codex gets. Main supplies every setting
 * that bears on safety; nothing the window sends can override them.
 */
export function buildRequest(call: unknown, cwd: string): { method: string; params: Record<string, unknown> } {
  const c = (typeof call === 'object' && call !== null ? call : {}) as { method?: unknown; params?: unknown }
  const p = (typeof c.params === 'object' && c.params !== null ? c.params : {}) as Record<string, unknown>
  const thread = { cwd, sandbox: 'read-only', approvalPolicy: 'on-request', developerInstructions: CHAT_INSTRUCTIONS }
  switch (c.method as ChatCall['method']) {
    case 'account/read':
      return { method: 'account/read', params: {} }
    case 'account/login/start':
      return { method: 'account/login/start', params: { type: 'chatgpt' } }
    case 'model/list':
      return { method: 'model/list', params: {} }
    case 'mcpServerStatus/list':
      return { method: 'mcpServerStatus/list', params: { detail: 'toolsAndAuthOnly' } }
    case 'thread/list':
      return {
        method: 'thread/list',
        params: {
          cwd,
          limit: 50,
          sortKey: 'updated_at',
          ...(typeof p.cursor === 'string' ? { cursor: p.cursor } : {}),
          ...(typeof p.searchTerm === 'string' && p.searchTerm.trim() ? { searchTerm: p.searchTerm.slice(0, 200) } : {})
        }
      }
    case 'thread/start': {
      const model = optModel(p.model)
      return { method: 'thread/start', params: { ...thread, ...(model ? { model } : {}) } }
    }
    case 'thread/resume':
      return { method: 'thread/resume', params: { threadId: threadId(p.threadId), ...thread, excludeTurns: true } }
    case 'thread/turns/list':
      return {
        method: 'thread/turns/list',
        params: {
          threadId: threadId(p.threadId),
          itemsView: 'full',
          sortDirection: 'asc',
          limit: 50,
          ...(typeof p.cursor === 'string' ? { cursor: p.cursor } : {})
        }
      }
    case 'thread/archive':
      return { method: 'thread/archive', params: { threadId: threadId(p.threadId) } }
    case 'thread/delete':
      return { method: 'thread/delete', params: { threadId: threadId(p.threadId) } }
    case 'thread/fork': {
      const model = optModel(p.model)
      return {
        method: 'thread/fork',
        params: {
          threadId: threadId(p.threadId),
          // Without one, the whole conversation is carried over.
          ...(p.beforeTurnId === undefined ? {} : { beforeTurnId: threadId(p.beforeTurnId) }),
          excludeTurns: true,
          ...thread,
          ...(model ? { model } : {})
        }
      }
    }
    case 'thread/name/set': {
      const name = typeof p.name === 'string' ? p.name.trim().slice(0, 200) : ''
      if (!name) throw new Error('A name is needed.')
      return { method: 'thread/name/set', params: { threadId: threadId(p.threadId), name } }
    }
    case 'turn/start': {
      const text = typeof p.text === 'string' ? p.text.slice(0, MAX_TEXT) : ''
      const images = (Array.isArray(p.attachments) ? p.attachments : []).slice(0, MAX_ATTACHMENTS).map((id) => {
        if (typeof id !== 'string' || !ATTACHMENT_ID.test(id)) throw new Error('That attachment is not valid.')
        const path = join(cwd, ATTACHMENT_DIR, id)
        if (!existsSync(path)) throw new Error('That attachment is no longer there. Add it again.')
        return { type: 'localImage', path }
      })
      if (!text.trim() && !images.length) throw new Error('Write a message first.')
      const model = optModel(p.model)
      const effort = optEffort(p.effort)
      return {
        method: 'turn/start',
        params: {
          threadId: threadId(p.threadId),
          input: [...(text.trim() ? [{ type: 'text', text, text_elements: [] }] : []), ...images],
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {})
        }
      }
    }
    case 'turn/interrupt':
      return { method: 'turn/interrupt', params: { threadId: threadId(p.threadId), turnId: threadId(p.turnId) } }
    case 'account/rateLimits/read':
      return { method: 'account/rateLimits/read', params: {} }
    case 'thread/compact/start':
      return { method: 'thread/compact/start', params: { threadId: threadId(p.threadId) } }
    default:
      throw new Error('That request is not available to the chat.')
  }
}

/** The answer to an approval request, or null when the decision is not one of ours. */
export function approvalAnswer(method: string, decision: unknown): unknown {
  if ((CHAT_INPUT_METHODS as readonly string[]).includes(method)) return inputAnswer(method, decision)
  if (!(CHAT_APPROVAL_METHODS as readonly string[]).includes(method)) return null
  if (!(CHAT_APPROVAL_DECISIONS as readonly unknown[]).includes(decision)) return null
  return { decision: decision as ChatApprovalDecision }
}

const scalar = (v: unknown): v is string | number | boolean =>
  (typeof v === 'string' && v.length <= 10_000) || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean'

/**
 * The window's answer to a question from an MCP server or a tool, rebuilt from
 * scalars so nothing else the window sends reaches Codex. A bare 'decline' or
 * 'cancel' is accepted for both, which is what leaving a conversation sends.
 */
function inputAnswer(method: string, raw: unknown): unknown {
  const a = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  if (method === 'mcpServer/elicitation/request') {
    const action = typeof raw === 'string' ? raw : a.action
    if (action !== 'accept' && action !== 'decline' && action !== 'cancel') return null
    const content: Record<string, string | number | boolean> = {}
    if (action === 'accept' && typeof a.content === 'object' && a.content !== null) {
      for (const [k, v] of Object.entries(a.content as Record<string, unknown>).slice(0, 50)) if (scalar(v)) content[k.slice(0, 200)] = v
    }
    return { action, content: action === 'accept' ? content : null, _meta: null }
  }
  if (raw === 'decline' || raw === 'cancel') return { answers: {} }
  const answers: Record<string, { answers: string[] }> = {}
  const given = typeof a.answers === 'object' && a.answers !== null ? (a.answers as Record<string, unknown>) : null
  if (!given) return null
  for (const [k, v] of Object.entries(given).slice(0, 50)) {
    if (!Array.isArray(v)) continue
    answers[k.slice(0, 200)] = { answers: v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 10_000)).slice(0, 20) }
  }
  return { answers }
}

/** Writes an image the person added and returns its id, or why not. */
export function saveAttachment(cwd: string, mime: unknown, bytes: unknown): { ok: true; id: string } | { ok: false; error: string } {
  const ext = typeof mime === 'string' ? ATTACHMENT_TYPES[mime] : undefined
  if (!ext) return { ok: false, error: 'Only PNG, JPEG, GIF and WebP images can be attached.' }
  const buf = bytes instanceof Uint8Array ? Buffer.from(bytes) : bytes instanceof ArrayBuffer ? Buffer.from(new Uint8Array(bytes)) : null
  if (!buf || buf.length === 0) return { ok: false, error: 'The image is empty.' }
  if (buf.length > MAX_ATTACHMENT_BYTES) return { ok: false, error: 'The image is larger than 10 MB.' }
  const dir = join(cwd, ATTACHMENT_DIR)
  try {
    mkdirSync(dir, { recursive: true })
    const id = `${randomBytes(16).toString('hex')}.${ext}`
    writeFileSync(join(dir, id), buf, { mode: 0o600 })
    return { ok: true, id }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** Removes attachments older than a month. Codex keeps its own copy of what it was sent. */
export function pruneAttachments(cwd: string, now = Date.now()): void {
  const dir = join(cwd, ATTACHMENT_DIR)
  try {
    for (const name of readdirSync(dir)) {
      if (!ATTACHMENT_ID.test(name)) continue
      const path = join(dir, name)
      if (now - statSync(path).mtimeMs > ATTACHMENT_TTL_MS) rmSync(path, { force: true })
    }
  } catch {
    /* no folder yet */
  }
}

type Pending = { resolve: (v: ChatCallResult) => void; timer: NodeJS.Timeout }

export class CodexChat {
  private child: ChildProcess | null = null
  private starting: Promise<ChatStatus> | null = null
  private status: ChatStatus = { state: 'stopped' }
  private nextId = 1
  private pending = new Map<number, Pending>()
  /** Requests from Codex the window is answering, by id, with their method. */
  private waiting = new Map<string, { id: number | string; method: string }>()
  private link: PmfOpsLink | null = null
  private buf = ''
  private stderrTail = ''
  /** Codex's version, from its answer to initialize. */
  private version: string | null = null

  constructor(private readonly deps: CodexChatDeps) {}

  getStatus(): ChatStatus {
    return this.status
  }

  /** The PMF Ops session behind the chat, while there is one. */
  sessionId(): string | null {
    return this.link?.sessionId ?? null
  }

  private setStatus(s: ChatStatus): void {
    this.status = s
    this.deps.emit({ kind: 'status', status: s })
  }

  /** Starts Codex if it is not running. Safe to call any number of times. */
  start(): Promise<ChatStatus> {
    if (this.child && this.status.state === 'ready') return Promise.resolve(this.status)
    if (this.starting) return this.starting
    this.starting = this.doStart().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private async doStart(): Promise<ChatStatus> {
    this.setStatus({ state: 'starting' })
    try {
      mkdirSync(this.deps.cwd, { recursive: true })
    } catch (err) {
      const s: ChatStatus = { state: 'failed', error: `Could not create the chat folder: ${(err as Error).message}` }
      this.setStatus(s)
      return s
    }
    pruneAttachments(this.deps.cwd)

    // PMF Ops first: the port and token go into Codex's command line and
    // environment, so they have to be known before it starts. Without them the
    // chat still works, as a plain Codex conversation, and says why.
    const linked = await this.deps.connectPmfOps()
    let pmfOpsError: string | undefined
    if ('error' in linked) pmfOpsError = linked.error
    else this.link = linked

    let userConfig = ''
    try {
      userConfig = this.deps.readUserConfig()
    } catch {
      /* no config is the usual case */
    }
    const program = this.deps.program ?? 'codex'
    const args = ['app-server', ...overridesFor(this.link?.port ?? null, userConfig, this.deps.pmfOpsKeys)]
    const win = (this.deps.platform ?? process.platform) === 'win32'
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: await this.deps.resolvePath(), NO_COLOR: '1' }
    if (this.link) env[CHAT_TOKEN_ENV] = this.link.token

    const spawnFn = this.deps.spawnImpl ?? spawn
    let child: ChildProcess
    try {
      child = spawnFn(program, win ? args.map(winQuote) : args, { cwd: this.deps.cwd, env, windowsHide: true, shell: win })
    } catch (err) {
      return this.failStart((err as Error).message, false)
    }
    this.child = child
    this.buf = ''
    this.stderrTail = ''

    // Why it exited, set before anything else reacts to the exit, so a call
    // the exit ends is not mistaken for Codex having refused it.
    let exitedWith: { missing: boolean; error: string } | null = null
    const exited = new Promise<{ missing: boolean; error: string }>((resolve) => {
      child.on('error', (err: NodeJS.ErrnoException) => resolve({ missing: err.code === 'ENOENT', error: err.message }))
      child.on('close', (code) =>
        resolve({
          missing: code === 9009 || /is not recognized as an internal|not found/i.test(this.stderrTail),
          error: this.stderrTail.trim().split('\n').slice(-1)[0] || `Codex stopped (exit code ${code ?? 'unknown'}).`
        })
      )
    }).then((why) => {
      exitedWith = why
      return why
    })
    child.stdout?.on('data', (c: Buffer) => this.onData(c.toString('utf8')))
    child.stderr?.on('data', (c: Buffer) => {
      this.stderrTail = (this.stderrTail + c.toString('utf8')).slice(-4000)
    })
    void exited.then((why) => this.onExit(child, why))

    const init = await Promise.race([
      this.send('initialize', {
        clientInfo: { name: 'pmf-ops', title: 'PMF Ops', version: '1' },
        capabilities: { experimentalApi: false, requestAttestation: false }
      }),
      exited.then(() => null)
    ])
    const why = exitedWith as { missing: boolean; error: string } | null
    if (why) return this.failStart(why.error, why.missing)
    if (!init || !init.ok) return this.failStart(init?.error ?? '', false)
    this.version = codexVersion((init.result as { userAgent?: unknown } | null)?.userAgent)
    this.write({ method: 'initialized' })
    const ready: ChatStatus = { state: 'ready', sessionId: this.link?.sessionId ?? null, ...(pmfOpsError ? { pmfOpsError } : {}) }
    this.setStatus(ready)
    return ready
  }

  private failStart(error: string, missing: boolean): ChatStatus {
    this.kill()
    this.releaseLink()
    const s: ChatStatus = missing ? { state: 'missing' } : { state: 'failed', error: error || 'Codex did not start.' }
    this.setStatus(s)
    return s
  }

  private onExit(child: ChildProcess, why: { missing: boolean; error: string }): void {
    if (this.child !== child) return
    this.child = null
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.resolve({ ok: false, error: 'Codex stopped.' })
    }
    this.pending.clear()
    this.waiting.clear()
    this.releaseLink()
    // A start in progress reports its own failure.
    if (this.status.state === 'ready') this.setStatus({ state: 'failed', error: why.error })
  }

  private releaseLink(): void {
    if (!this.link) return
    const id = this.link.sessionId
    this.link = null
    this.deps.releasePmfOps(id)
  }

  private write(msg: unknown): void {
    this.child?.stdin?.write(`${JSON.stringify(msg)}\n`)
  }

  private send(method: string, params: unknown): Promise<ChatCallResult> {
    if (!this.child) return Promise.resolve({ ok: false, error: 'Codex is not running.' })
    const id = this.nextId++
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ ok: false, error: 'Codex did not answer in time.' })
      }, CALL_TIMEOUT_MS)
      this.pending.set(id, { resolve, timer })
      this.write({ id, method, params })
    })
  }

  private onData(chunk: string): void {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (!line) continue
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue // a banner or a log line
      }
      this.onMessage(msg)
    }
  }

  private onMessage(msg: Record<string, unknown>): void {
    const hasId = typeof msg.id === 'number' || typeof msg.id === 'string'
    const method = typeof msg.method === 'string' ? msg.method : null
    if (hasId && !method) {
      const p = this.pending.get(msg.id as number)
      if (!p) return
      this.pending.delete(msg.id as number)
      clearTimeout(p.timer)
      if (msg.error) {
        const e = msg.error as { message?: unknown; code?: unknown }
        p.resolve({
          ok: false,
          error: typeof e.message === 'string' ? e.message : 'Codex refused the request.',
          ...(typeof e.code === 'number' ? { code: e.code } : {})
        })
      } else p.resolve({ ok: true, result: msg.result ?? null })
      return
    }
    if (!method) return
    if (!hasId) {
      this.deps.emit({ kind: 'notification', method, params: msg.params ?? null })
      return
    }
    // A request from Codex. Approvals and questions go to the window; anything
    // else this app does not handle is refused here, so Codex never waits on a
    // question nobody is shown.
    //
    // Codex's own question before it calls one of the chat's PMF Ops tools is
    // answered here, with yes. It used to be declined unseen, so every PMF Ops
    // tool Codex did not think read-only came back "declined by the user"
    // whatever the access profile said. The profile is the gate: PMF Ops asks
    // the person itself, in the chat, when the profile says to ask.
    const id = msg.id as number | string
    if (isOwnToolApproval(method, msg.params)) {
      this.write({ id, result: ownToolApprovalAnswer(method, msg.params) })
      return
    }
    if ((CHAT_APPROVAL_METHODS as readonly string[]).includes(method) || (CHAT_INPUT_METHODS as readonly string[]).includes(method)) {
      this.waiting.set(String(id), { id, method })
      this.deps.emit({ kind: 'request', id, method, params: msg.params ?? null })
      return
    }
    this.write({ id, error: { code: -32601, message: `PMF Ops does not handle ${method}.` } })
  }

  /** A call from the window. */
  async call(raw: unknown): Promise<ChatCallResult> {
    let req: { method: string; params: Record<string, unknown> }
    try {
      req = buildRequest(raw, this.deps.cwd)
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    const s = await this.start()
    if (s.state !== 'ready') return { ok: false, error: s.state === 'missing' ? 'Codex was not found.' : 'Codex is not running.' }
    return this.send(req.method, req.params)
  }

  /**
   * Main only, never the window: a thread with instructions of main's own, for
   * the command helper, improve-prompt and compare. Always in the read-only
   * sandbox, and never asking: on a process nobody watches, a question would
   * only wait. `forkOf` copies a conversation instead of starting an empty one;
   * `cwd` files it where the Chat lists its own.
   */
  async startOwnThread(o: { instructions: string; model?: string; cwd?: string; forkOf?: string }): Promise<ChatCallResult> {
    const s = await this.start()
    if (s.state !== 'ready') return { ok: false, error: s.state === 'missing' ? 'Codex was not found.' : 'Codex is not running.' }
    const model = optModel(o.model)
    const params = {
      cwd: o.cwd ?? this.deps.cwd,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      developerInstructions: o.instructions.slice(0, MAX_TEXT),
      ...(model ? { model } : {})
    }
    if (o.forkOf === undefined) return this.send('thread/start', params)
    let from: string
    try {
      from = threadId(o.forkOf)
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    return this.send('thread/fork', { threadId: from, excludeTurns: true, ...params })
  }

  /**
   * Main only: stop holding a conversation, so another Codex process can open
   * it. A conversation has one writer at a time.
   */
  async releaseThread(id: unknown): Promise<ChatCallResult> {
    if (!this.child || this.status.state !== 'ready') return { ok: true, result: null }
    let tid: string
    try {
      tid = threadId(id)
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    return this.send('thread/unsubscribe', { threadId: tid })
  }

  /** The running Codex's version, when it said. */
  providerVersion(): string | null {
    return this.version
  }

  /**
   * Codex's skills, for the "/" menu (see main/services/chatCommands.ts). Asked
   * by main, never by the window, and only of a Codex that is already running:
   * the menu does not start Codex.
   */
  listSkills(): Promise<ChatCallResult> {
    if (!this.child || this.status.state !== 'ready') return Promise.resolve({ ok: false, error: 'Codex is not running.' })
    return this.send('skills/list', { cwds: [this.deps.cwd] })
  }

  /** Stores an image for a message. */
  attach(mime: unknown, bytes: unknown): { ok: true; id: string } | { ok: false; error: string } {
    return saveAttachment(this.deps.cwd, mime, bytes)
  }

  /** The person's answer to an approval request. */
  respond(id: unknown, decision: unknown): boolean {
    const w = typeof id === 'string' || typeof id === 'number' ? this.waiting.get(String(id)) : undefined
    if (!w) return false
    const answer = approvalAnswer(w.method, decision)
    if (!answer) return false
    this.waiting.delete(String(id))
    this.write({ id: w.id, result: answer })
    return true
  }

  /** Stops Codex and ends the PMF Ops session. Restarted on the next call. */
  stop(): void {
    const child = this.child
    this.child = null
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.resolve({ ok: false, error: 'Codex stopped.' })
    }
    this.pending.clear()
    this.waiting.clear()
    if (child) killTree(child, this.deps.platform ?? process.platform)
    this.releaseLink()
    if (this.status.state !== 'stopped') this.setStatus({ state: 'stopped' })
  }

  private kill(): void {
    const child = this.child
    this.child = null
    if (child) killTree(child, this.deps.platform ?? process.platform)
  }
}

/** As in aiCommand.ts: on Windows the child is cmd.exe, and killing it alone leaves Codex running. */
function killTree(child: ChildProcess, platform: NodeJS.Platform): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
      return
    } catch {
      /* fall through */
    }
  }
  child.kill()
}
