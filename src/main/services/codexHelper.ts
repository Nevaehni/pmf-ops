import { CHAT_MCP_SERVER_KEY, readItem, readThread, readTurn, type ChatCallResult, type ChatEvent } from '../../shared/codexChat'
import { cleanReply } from './aiCommand'
import { CHAT_INSTRUCTIONS, type CodexChat } from './codexChat'
import type { HelperCommandResult, HelperContext, ImproveOutcome, StreamPhase, TurnOutcome } from '../../shared/codexHelper'

/**
 * The read-only Codex: a second `codex app-server` beside the Chat's, behind
 * the terminal's command helper, improve-prompt and compare.
 *
 * Its PMF Ops session is always in the Read only profile (index.ts makes it,
 * and refuses to change it), and every thread it starts is in Codex's
 * read-only sandbox with approvals off. So nothing that runs here can change a
 * server or this computer, whatever the Chat's own profile is: it can look,
 * through PMF Ops's read tools, and answer.
 *
 * Its threads are filed in a folder of their own (`<userData>/chat-helper`),
 * so they never appear in the Chat tab's list, and deleted after a week.
 * Compare is the exception: its two runs are copies of a Chat conversation and
 * are filed with the Chat's, because the one the user keeps becomes that
 * conversation.
 */

export const HELPER_THREAD_TTL_MS = 7 * 24 * 60 * 60_000
/** Improve-prompt is a step before the answer: past this, the prompt goes as written. */
export const IMPROVE_TIMEOUT_MS = 20_000
const COMMAND_TIMEOUT_MS = 120_000
const COMPARE_TIMEOUT_MS = 300_000

/** Constant, and English: read by the model, not by the user. */
export const COMMAND_INSTRUCTIONS =
  'You help the user write one shell command, which they will run themselves in their terminal. ' +
  `You may first look at the server with the ${CHAT_MCP_SERVER_KEY} MCP tools to get it right; they are read-only here, and you never try to change anything. ` +
  'Reply in two parts: first the command alone in one ```sh code block, on one line (join several steps with &&), then one short sentence on what it does. ' +
  'Use placeholders in capitals, such as PASSWORD, for any secret. Never ask for a password or key. ' +
  'If the request cannot be done with a command, say so in one sentence and give no code block. ' +
  'Write the sentence in the language the user writes in.'

export const IMPROVE_INSTRUCTIONS =
  'You improve a request before another assistant answers it. Do not answer it yourself. ' +
  `Using only the ${CHAT_MCP_SERVER_KEY} MCP tools, which are read-only, gather at most three facts about the target that matter to the request: what is installed, running or configured, or what recent logs say. Be quick. ` +
  'Then reply with the request rewritten so it carries what you found, in the language the user writes in, as plain text with no preamble and no Markdown. ' +
  'If nothing you could look up would help, or the request is not about a server, reply with the request unchanged.'

export const COMPARE_INSTRUCTIONS =
  CHAT_INSTRUCTIONS +
  ' This answer is one of two being compared, and runs in read-only mode: you can look but not change anything. ' +
  'If the request needs a change, say exactly what you would run or do instead of doing it.'

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined

export function sanitizeContext(raw: unknown): HelperContext {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  return {
    serverName: str(r.serverName, 200),
    os: str(r.os, 100),
    shell: str(r.shell, 40),
    cwd: str(r.cwd, 500),
    ...(r.local === true ? { local: true } : {})
  }
}

/** The context as the lines the model reads under the request. */
export function contextLines(c: HelperContext): string {
  const lines: string[] = []
  if (c.local) lines.push("Terminal: on the user's own computer, not on a server")
  else if (c.serverName) lines.push(`Server (as named in PMF Ops): ${c.serverName}`)
  if (c.os) lines.push(`Target system: ${c.os}`)
  if (c.shell) lines.push(`Shell: ${c.shell}`)
  if (c.cwd) lines.push(`Current directory: ${c.cwd}`)
  return lines.join('\n')
}

/** A reply as a command and its one-line explanation. No code block: no command. */
export function parseCommandReply(reply: string): { command: string; explanation: string } {
  const text = reply.trim()
  const fence = /```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/.exec(text)
  if (!fence) {
    // Some models drop the fence for a one-liner; a single short line with no
    // sentence punctuation at its end reads as a command.
    const lines = text.split('\n').filter((l) => l.trim())
    if (lines.length === 1 && !/[.!?:]$/.test(lines[0].trim()) && lines[0].length < 400 && /\s|^[\w./-]+$/.test(lines[0])) {
      return { command: cleanReply(lines[0]), explanation: '' }
    }
    return { command: '', explanation: text }
  }
  const command = cleanReply(fence[1])
  const explanation = (text.slice(0, fence.index) + ' ' + text.slice(fence.index + fence[0].length))
    .replace(/\s+/g, ' ')
    .trim()
  return { command, explanation }
}

/**
 * Waits for turns to finish, from the process's notifications: the last
 * message Codex wrote in the turn is its answer.
 */
export class TurnWaiter {
  private waiting = new Map<
    string,
    { messages: Map<string, string>; done: (o: TurnOutcome) => void; onText?: (text: string) => void }
  >()

  onEvent(e: ChatEvent): void {
    if (e.kind !== 'notification') return
    const p = (typeof e.params === 'object' && e.params !== null ? e.params : {}) as Record<string, unknown>
    const w = typeof p.threadId === 'string' ? this.waiting.get(p.threadId) : undefined
    if (!w) return
    // As Codex writes: the message so far, so the window can show it growing.
    if (e.method === 'item/agentMessage/delta') {
      const itemId = typeof p.itemId === 'string' ? p.itemId : null
      const delta = typeof p.delta === 'string' ? p.delta : ''
      if (!itemId || !delta) return
      const text = (w.messages.get(itemId) ?? '') + delta
      w.messages.delete(itemId)
      w.messages.set(itemId, text)
      w.onText?.(text)
      return
    }
    if (e.method === 'item/completed') {
      const item = readItem(p.item)
      if (item?.type === 'agentMessage') {
        w.messages.delete(item.id)
        w.messages.set(item.id, item.text)
        w.onText?.(item.text)
      }
      return
    }
    if (e.method === 'turn/completed') {
      const turn = readTurn(p.turn)
      for (const i of turn?.items ?? []) {
        if (i.type === 'agentMessage' && !w.messages.has(i.id)) w.messages.set(i.id, i.text)
      }
      const text = [...w.messages.values()].pop() ?? ''
      const threadId = p.threadId as string
      if (turn && turn.status === 'completed') w.done({ ok: true, text, threadId, turnId: turn.id })
      else w.done({ ok: false, error: turn?.error?.message || 'Codex did not finish the answer.', threadId })
    }
  }

  /** Resolves when the thread's turn completes, or with `timedOut` after `ms`. */
  wait(threadId: string, ms: number, onText?: (text: string) => void): { promise: Promise<TurnOutcome>; cancel: () => void } {
    let finish: (o: TurnOutcome) => void = () => {}
    const promise = new Promise<TurnOutcome>((resolve) => {
      const timer = setTimeout(() => finish({ ok: false, error: 'Codex took too long.', timedOut: true, threadId }), ms)
      finish = (o) => {
        clearTimeout(timer)
        this.waiting.delete(threadId)
        resolve(o)
      }
      this.waiting.set(threadId, { messages: new Map(), done: finish, ...(onText ? { onText } : {}) })
    })
    return { promise, cancel: () => finish({ ok: false, error: 'Cancelled.', threadId }) }
  }
}

const threadOf = (r: ChatCallResult): string | null =>
  r.ok ? (readThread((r.result as { thread?: unknown } | null)?.thread)?.id ?? null) : null

export class CodexHelper {
  constructor(
    private readonly codex: Pick<CodexChat, 'call' | 'startOwnThread'>,
    private readonly waiter: TurnWaiter,
    /** The Chat's folder, where compare files its two runs. */
    private readonly chatCwd: string
  ) {}

  /** One turn on a thread of its own (or a copy of one), to its end. */
  async runTurn(o: {
    instructions: string
    text: string
    model?: string
    effort?: string
    attachments?: string[]
    timeoutMs: number
    cwd?: string
    forkOf?: string
    /** The answer so far, as Codex writes it. */
    onText?: (text: string) => void
  }): Promise<TurnOutcome> {
    const started = await this.codex.startOwnThread({ instructions: o.instructions, model: o.model, cwd: o.cwd, forkOf: o.forkOf })
    if (!started.ok) return { ok: false, error: started.error }
    const threadId = threadOf(started)
    if (!threadId) return { ok: false, error: 'Codex did not start a conversation.' }
    // Before the turn starts: its first notifications can come before the answer.
    const w = this.waiter.wait(threadId, o.timeoutMs, o.onText)
    const turn = await this.codex.call({
      method: 'turn/start',
      params: { threadId, text: o.text, model: o.model, effort: o.effort, attachments: o.attachments ?? [] }
    })
    if (!turn.ok) {
      w.cancel()
      return { ok: false, error: turn.error, threadId }
    }
    const out = await w.promise
    if (!out.ok && out.timedOut) {
      const turnId = (turn.result as { turn?: { id?: unknown } } | null)?.turn?.id
      if (typeof turnId === 'string') void this.codex.call({ method: 'turn/interrupt', params: { threadId, turnId } })
    }
    return out
  }

  /**
   * The request rewritten with what a quick, read-only look at the server
   * found. Never fails: when it cannot, it gives back the request as written
   * and says why.
   */
  async improve(prompt: string, ctx: HelperContext, model?: string, onText?: (text: string) => void): Promise<ImproveOutcome> {
    if (ctx.local) return { prompt, improved: false, note: 'local' }
    const context = contextLines(ctx)
    const out = await this.runTurn({
      instructions: IMPROVE_INSTRUCTIONS,
      text: `Request: ${prompt}${context ? `\n${context}` : ''}`,
      model,
      effort: 'low',
      timeoutMs: IMPROVE_TIMEOUT_MS,
      onText
    })
    if (out.threadId) void this.codex.call({ method: 'thread/delete', params: { threadId: out.threadId } })
    if (!out.ok) return { prompt, improved: false, note: out.timedOut ? 'timeout' : 'failed' }
    const rewritten = out.text.trim().slice(0, 8000)
    if (!rewritten || rewritten === prompt.trim()) return { prompt, improved: false }
    return { prompt: rewritten, improved: true }
  }

  /** One command for the request, looked up on the server first if it helps. */
  async command(o: {
    request: string
    ctx: HelperContext
    model?: string
    effort?: string
    attachments?: string[]
    improve?: { model?: string }
    onText?: (phase: StreamPhase, text: string) => void
  }): Promise<HelperCommandResult> {
    const improved = o.improve
      ? await this.improve(o.request, o.ctx, o.improve.model, o.onText && ((t) => o.onText!('improve', t)))
      : undefined
    const request = improved?.prompt ?? o.request
    const context = contextLines(o.ctx)
    const out = await this.runTurn({
      instructions: COMMAND_INSTRUCTIONS,
      text: `Request: ${request}${context ? `\n${context}` : ''}`,
      model: o.model,
      effort: o.effort,
      attachments: o.attachments,
      timeoutMs: COMMAND_TIMEOUT_MS,
      onText: o.onText && ((t) => o.onText!('answer', t))
    })
    if (!out.ok) return { ok: false, error: out.timedOut ? 'Codex took too long to answer.' : out.error, improved }
    const { command, explanation } = parseCommandReply(out.text)
    if (!command && !explanation) return { ok: false, error: 'Codex returned no command.', improved }
    return { ok: true, command, explanation, improved }
  }

  /**
   * One side of a comparison: the message answered on a copy of the
   * conversation (or a new one), read-only. The copy is filed with the Chat's
   * conversations, so the side the user keeps simply becomes the conversation.
   */
  async compareRun(o: {
    threadId: string | null
    text: string
    model?: string
    effort?: string
    attachments?: string[]
    onText?: (text: string) => void
  }): Promise<TurnOutcome> {
    return this.runTurn({
      instructions: COMPARE_INSTRUCTIONS,
      text: o.text,
      model: o.model,
      effort: o.effort,
      attachments: o.attachments,
      timeoutMs: COMPARE_TIMEOUT_MS,
      cwd: this.chatCwd,
      onText: o.onText,
      ...(o.threadId ? { forkOf: o.threadId } : {})
    })
  }

  /** Deletes the helper's own threads older than a week. */
  async prune(now = Date.now()): Promise<number> {
    const r = await this.codex.call({ method: 'thread/list', params: {} })
    if (!r.ok) return 0
    const list = ((r.result as { data?: unknown[] } | null)?.data ?? []).map(readThread)
    let removed = 0
    for (const t of list) {
      if (!t) continue
      const at = t.updatedAt < 1e12 ? t.updatedAt * 1000 : t.updatedAt
      if (at > 0 && now - at > HELPER_THREAD_TTL_MS) {
        const d = await this.codex.call({ method: 'thread/delete', params: { threadId: t.id } })
        if (d.ok) removed++
      }
    }
    return removed
  }
}
