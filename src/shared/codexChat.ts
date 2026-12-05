// The Chat tab: a conversation with the user's own Codex, run as
// `codex app-server`, with PMF Ops attached to it as an MCP server.
//
// No key passes through PMF Ops. Codex signs in with the user's own ChatGPT
// account (or whatever it is already signed in with), keeps the conversations
// itself and answers on stdio in JSON-RPC. Main owns the process and decides
// every setting that touches safety (working folder, sandbox, approval policy,
// which MCP servers load); the window only says what to ask and shows what
// comes back. See src/main/services/codexChat.ts.
//
// The protocol types here are the subset this app reads, written from the
// bindings `codex app-server generate-ts` prints. Codex adds fields often and
// renames rarely, so everything is read loosely: an unknown item type is shown
// as a plain line rather than breaking the conversation.

import type { ChatCommandsSnapshot } from './chatCommands'

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})

/** Where the Codex process is. */
export type ChatStatus =
  | { state: 'stopped' }
  | { state: 'starting' }
  | { state: 'ready'; sessionId: string | null; pmfOpsError?: string }
  | { state: 'missing' }
  | { state: 'failed'; error: string }

/** What main forwards from Codex to the window. */
export type ChatEvent =
  | { kind: 'status'; status: ChatStatus }
  | { kind: 'notification'; method: string; params: unknown }
  /** Codex is waiting on an answer from the person: an approval. */
  | { kind: 'request'; id: number | string; method: string; params: unknown }
  /** The "/" menu's list changed, or started or stopped being refreshed. */
  | { kind: 'commands'; commands: ChatCommandsSnapshot }
  /** Codex's usage, read again or pushed by Codex. */
  | { kind: 'usage'; usage: ChatUsage }

/** The requests the window may make. Main fills in everything else. */
export type ChatCall =
  | { method: 'account/read' }
  | { method: 'account/login/start' }
  | { method: 'model/list' }
  | { method: 'mcpServerStatus/list' }
  | { method: 'thread/list'; params: { cursor?: string | null; searchTerm?: string | null } }
  | { method: 'thread/start'; params: { model?: string | null; effort?: string | null } }
  | { method: 'thread/resume'; params: { threadId: string } }
  | { method: 'thread/turns/list'; params: { threadId: string; cursor?: string | null } }
  | { method: 'thread/archive'; params: { threadId: string } }
  /** Gone for good, unlike archive. */
  | { method: 'thread/delete'; params: { threadId: string } }
  /** A copy of the conversation up to, not including, `beforeTurnId`: how an earlier message is edited. */
  | { method: 'thread/fork'; params: { threadId: string; beforeTurnId: string; model?: string | null } }
  | { method: 'thread/name/set'; params: { threadId: string; name: string } }
  | {
      method: 'turn/start'
      params: {
        threadId: string
        text: string
        model?: string | null
        effort?: string | null
        /** Ids main returned from codexChat:attach, for images. */
        attachments?: string[]
      }
    }
  | { method: 'turn/interrupt'; params: { threadId: string; turnId: string } }
  /** The "/usage" built-in: the account's rate limits. */
  | { method: 'account/rateLimits/read' }
  /** The "/compact" built-in: Codex summarises the conversation so far. */
  | { method: 'thread/compact/start'; params: { threadId: string } }

/** `code` is the JSON-RPC error code, when Codex gave one. */
export type ChatCallResult = { ok: true; result: unknown } | { ok: false; error: string; code?: number }

/**
 * Codex does not know this method at all: an older (or newer) Codex. Codex
 * answers a method it has never heard of with "Invalid request: unknown variant
 * `...`"; JSON-RPC's own code for it is -32601.
 */
export function isMethodNotFound(r: ChatCallResult): boolean {
  return !r.ok && (r.code === -32601 || /unknown variant|method not found/i.test(r.error))
}

/** Approval requests the window answers. Anything else main declines itself. */
export const CHAT_APPROVAL_METHODS = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'] as const
export type ChatApprovalMethod = (typeof CHAT_APPROVAL_METHODS)[number]
export type ChatApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'
export const CHAT_APPROVAL_DECISIONS: readonly ChatApprovalDecision[] = ['accept', 'acceptForSession', 'decline', 'cancel']

/**
 * Questions Codex asks the person that are not about its own sandbox: an MCP
 * server asking for input (elicitation), and a tool asking the person to pick
 * an answer. Codex also asks through these before it calls an MCP tool that is
 * not marked read-only, and that is the one main answers by itself for the
 * chat's own PMF Ops server (see isOwnToolApproval): PMF Ops gates its own tools
 * with the access profile, so a second question from Codex in front of it only
 * ever turned "Auto" and "Bypass" into a refusal.
 */
export const CHAT_INPUT_METHODS = ['mcpServer/elicitation/request', 'item/tool/requestUserInput'] as const
export type ChatInputMethod = (typeof CHAT_INPUT_METHODS)[number]

/** The window's answer to an elicitation. */
export interface ChatElicitationAnswer {
  action: 'accept' | 'decline' | 'cancel'
  content?: Record<string, string | number | boolean> | null
}

/** The window's answer to a requestUserInput: question id -> chosen or typed answers. */
export interface ChatUserInputAnswer {
  answers: Record<string, string[]>
}

export interface ChatQuestion {
  id: string
  header: string
  question: string
  isOther: boolean
  isSecret: boolean
  options: { label: string; description: string }[]
}

/** requestUserInput's questions, read loosely. */
export function readQuestions(params: unknown): ChatQuestion[] {
  const list = obj(params).questions
  if (!Array.isArray(list)) return []
  return list
    .map((q) => obj(q))
    .filter((q) => typeof q.id === 'string')
    .map((q) => ({
      id: String(q.id),
      header: str(q.header) ?? '',
      question: str(q.question) ?? '',
      isOther: q.isOther === true,
      isSecret: q.isSecret === true,
      options: (Array.isArray(q.options) ? q.options : [])
        .map((o) => obj(o))
        .filter((o) => typeof o.label === 'string')
        .map((o) => ({ label: String(o.label), description: str(o.description) ?? '' }))
    }))
}

/** An elicitation's server, message and form, wherever the Codex version put them. */
export function readElicitation(params: unknown): {
  server: string
  message: string
  url: string | null
  fields: { name: string; title: string; type: 'string' | 'number' | 'boolean'; options: string[]; required: boolean }[]
  approvalKind: string | null
} {
  const p = obj(params)
  const r = obj(p.request)
  const meta = obj(p._meta ?? r._meta)
  const schema = obj(r.requestedSchema ?? p.requestedSchema)
  const required = Array.isArray(schema.required) ? schema.required.filter((x): x is string => typeof x === 'string') : []
  const props = obj(schema.properties)
  return {
    server: str(p.serverName) ?? str(p.server_name) ?? str(p.server) ?? '',
    message: str(r.message) ?? str(p.message) ?? '',
    url: str(r.url) ?? str(p.url),
    fields: Object.entries(props).map(([name, raw]) => {
      const f = obj(raw)
      const type = f.type === 'number' || f.type === 'integer' ? 'number' : f.type === 'boolean' ? 'boolean' : 'string'
      const options = Array.isArray(f.enum) ? f.enum.filter((x): x is string => typeof x === 'string') : []
      return { name, title: str(f.title) ?? str(f.description) ?? name, type, options, required: required.includes(name) }
    }),
    approvalKind: str(meta.codex_approval_kind)
  }
}

/**
 * Is this Codex asking whether it may call one of the chat's own PMF Ops tools?
 * Those main answers yes to: the PMF Ops profile behind the chat decides, and
 * it asks the person itself, in the chat, when the profile says to.
 */
export function isOwnToolApproval(method: string, params: unknown): boolean {
  if (method === 'mcpServer/elicitation/request') return readElicitation(params).server === CHAT_MCP_SERVER_KEY
  if (method === 'item/tool/requestUserInput') {
    const qs = readQuestions(params)
    return (
      qs.length > 0 &&
      qs.every((q) => `${q.header}\n${q.question}`.includes(CHAT_MCP_SERVER_KEY) && q.options.some((o) => /^allow/i.test(o.label)))
    )
  }
  return false
}

/** The answer main gives to isOwnToolApproval's questions. */
export function ownToolApprovalAnswer(method: string, params: unknown): unknown {
  if (method === 'mcpServer/elicitation/request') return { action: 'accept', content: {}, _meta: null }
  const answers: Record<string, { answers: string[] }> = {}
  for (const q of readQuestions(params)) {
    const pick =
      q.options.find((o) => /for this session/i.test(o.label)) ??
      q.options.find((o) => /^allow/i.test(o.label) && !/don.?t ask/i.test(o.label)) ??
      q.options.find((o) => /^allow/i.test(o.label))
    answers[q.id] = { answers: pick ? [pick.label] : [] }
  }
  return { answers }
}

/** The access profiles the chat can run PMF Ops under: the same ones AI & MCP offers, less Custom. */
export const CHAT_SESSION_MODES = ['readOnly', 'ask', 'auto', 'bypass'] as const
export type ChatSessionMode = (typeof CHAT_SESSION_MODES)[number]
export const DEFAULT_CHAT_SESSION_MODE: ChatSessionMode = 'ask'

export function isChatSessionMode(v: unknown): v is ChatSessionMode {
  return (CHAT_SESSION_MODES as readonly unknown[]).includes(v)
}

/** The key PMF Ops is attached under in the chat's Codex, and so the prefix of
 *  its tools there. Not `pmf-ops`, because the user's own Codex config may
 *  already hold an entry by that name, written by Connect an agent, with a
 *  different session behind it; the chat switches that one off for itself. */
export const CHAT_MCP_SERVER_KEY = 'pmf-ops-chat'

/** The variable the chat's Codex reads PMF Ops's bearer token from. */
export const CHAT_TOKEN_ENV = 'PMF_OPS_CHAT_TOKEN'

// --- The protocol, as read here --------------------------------------------

export interface ChatThread {
  id: string
  preview: string
  name: string | null
  createdAt: number
  updatedAt: number
  model: string | null
  status?: { type: string }
}

export interface ChatUserInput {
  type: string
  text?: string
  /** A localImage's file, or an image's URL. */
  path?: string
  url?: string
}

/** One entry in a conversation. `type` decides which other fields are there. */
export type ChatItem =
  /** `pending`: sent, not yet echoed back by Codex. Never set by readItem. */
  | { type: 'userMessage'; id: string; content: ChatUserInput[]; pending?: boolean }
  | { type: 'agentMessage'; id: string; text: string }
  | { type: 'reasoning'; id: string; summary: string[]; content?: string[] }
  | { type: 'plan'; id: string; text: string }
  | {
      type: 'commandExecution'
      id: string
      command: string
      cwd?: string
      status: string
      aggregatedOutput: string | null
      exitCode: number | null
    }
  | { type: 'fileChange'; id: string; changes: { path: string; kind?: unknown; diff?: string }[]; status: string }
  | {
      type: 'mcpToolCall'
      id: string
      server: string
      tool: string
      status: string
      arguments: unknown
      result: { content?: unknown[]; structuredContent?: unknown } | null
      error: { message: string } | null
    }
  | { type: 'webSearch'; id: string; query?: string }
  | { type: 'contextCompaction'; id: string }
  /** Not Codex's: the "/usage" card, added by the window. */
  | { type: 'usage'; id: string; usage: ChatUsage }
  | { type: 'other'; id: string; original: string }

export interface ChatTurn {
  id: string
  items: ChatItem[]
  status: 'inProgress' | 'completed' | 'interrupted' | 'failed'
  error: { message: string } | null
  /** Made by the window (a "/usage" card), not a turn Codex knows: never forked from or sent. */
  local?: boolean
}

/** One usage window, as account/rateLimits/read gives it. */
export interface ChatUsageWindow {
  usedPercent: number
  /** How long the window is, in minutes, when Codex says. */
  windowMinutes: number | null
  /** When it resets, in epoch seconds, when Codex says. */
  resetsAt: number | null
}

export interface ChatUsageLimit {
  id: string | null
  name: string | null
  primary: ChatUsageWindow | null
  secondary: ChatUsageWindow | null
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null
  plan: string | null
  /** Why usage is blocked, e.g. rate_limit_reached, when it is. */
  reached: string | null
}

export interface ChatUsage {
  limits: ChatUsageLimit[]
  /** Whether ordinary usage is allowed; null when Codex does not say. */
  allowed: boolean | null
}

export interface ChatAccount {
  /** Signed in at all. */
  signedIn: boolean
  /** "ChatGPT", "API key", ...: what Codex is signed in with. */
  method: string | null
  email: string | null
  plan: string | null
}

export interface ChatModel {
  id: string
  name: string
  efforts: string[]
  defaultEffort?: string
  isDefault?: boolean
}


export function readThread(raw: unknown): ChatThread | null {
  const t = obj(raw)
  const id = str(t.id)
  if (!id) return null
  return {
    id,
    preview: str(t.preview) ?? '',
    name: str(t.name),
    createdAt: typeof t.createdAt === 'number' ? t.createdAt : 0,
    updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : typeof t.createdAt === 'number' ? t.createdAt : 0,
    model: str(t.model),
    ...(t.status && typeof obj(t.status).type === 'string' ? { status: { type: String(obj(t.status).type) } } : {})
  }
}

export function readItem(raw: unknown): ChatItem | null {
  const i = obj(raw)
  const id = str(i.id)
  const type = str(i.type)
  if (!id || !type) return null
  switch (type) {
    case 'userMessage':
      return {
        type,
        id,
        content: Array.isArray(i.content)
          ? i.content.map((c) => ({
              type: str(obj(c).type) ?? 'unknown',
              ...(str(obj(c).text) !== null ? { text: str(obj(c).text)! } : {}),
              ...(str(obj(c).path) !== null ? { path: str(obj(c).path)! } : {}),
              ...(str(obj(c).url) !== null ? { url: str(obj(c).url)! } : {})
            }))
          : []
      }
    case 'agentMessage':
      return { type, id, text: str(i.text) ?? '' }
    case 'reasoning':
      return {
        type,
        id,
        summary: Array.isArray(i.summary) ? i.summary.filter((s): s is string => typeof s === 'string') : [],
        content: Array.isArray(i.content) ? i.content.filter((s): s is string => typeof s === 'string') : []
      }
    case 'plan':
      return { type, id, text: str(i.text) ?? '' }
    case 'commandExecution':
      return {
        type,
        id,
        command: str(i.command) ?? '',
        ...(str(i.cwd) ? { cwd: str(i.cwd)! } : {}),
        status: str(i.status) ?? 'inProgress',
        aggregatedOutput: str(i.aggregatedOutput),
        exitCode: typeof i.exitCode === 'number' ? i.exitCode : null
      }
    case 'fileChange':
      return {
        type,
        id,
        changes: Array.isArray(i.changes)
          ? i.changes
              .map((c) => obj(c))
              .filter((c) => typeof c.path === 'string')
              .map((c) => ({ path: String(c.path), kind: c.kind, ...(str(c.diff) !== null ? { diff: str(c.diff)! } : {}) }))
          : [],
        status: str(i.status) ?? 'inProgress'
      }
    case 'mcpToolCall': {
      const result = i.result === null || i.result === undefined ? null : obj(i.result)
      const error = i.error === null || i.error === undefined ? null : { message: str(obj(i.error).message) ?? '' }
      return {
        type,
        id,
        server: str(i.server) ?? '',
        tool: str(i.tool) ?? '',
        status: str(i.status) ?? 'inProgress',
        arguments: i.arguments ?? null,
        result: result
          ? {
              ...(Array.isArray(result.content) ? { content: result.content } : {}),
              ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {})
            }
          : null,
        error
      }
    }
    case 'webSearch':
      return { type, id, ...(str(i.query) ? { query: str(i.query)! } : {}) }
    case 'contextCompaction':
      return { type, id }
    default:
      return { type: 'other', id, original: type }
  }
}

export function readTurn(raw: unknown): ChatTurn | null {
  const t = obj(raw)
  const id = str(t.id)
  if (!id) return null
  const status = str(t.status)
  return {
    id,
    items: Array.isArray(t.items) ? t.items.map(readItem).filter((x): x is ChatItem => x !== null) : [],
    status: status === 'completed' || status === 'interrupted' || status === 'failed' ? status : 'inProgress',
    error: t.error ? { message: str(obj(t.error).message) ?? '' } : null
  }
}

export function readAccount(raw: unknown): ChatAccount {
  const r = obj(raw)
  const a = r.account === null || r.account === undefined ? null : obj(r.account)
  if (!a) return { signedIn: false, method: null, email: null, plan: null }
  const type = str(a.type)
  const method =
    type === 'chatgpt' ? 'ChatGPT' : type === 'apiKey' ? 'API key' : type === 'amazonBedrock' ? 'Amazon Bedrock' : type === 'gcp' ? 'Google Cloud' : type
  return { signedIn: true, method, email: str(a.email), plan: str(a.planType) }
}

function readWindow(raw: unknown): ChatUsageWindow | null {
  const w = obj(raw)
  if (typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) return null
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return { usedPercent: Math.max(0, Math.min(100, Math.round(w.usedPercent))), windowMinutes: num(w.windowDurationMins), resetsAt: num(w.resetsAt) }
}

function readLimit(raw: unknown): ChatUsageLimit | null {
  const l = obj(raw)
  const primary = readWindow(l.primary)
  const secondary = readWindow(l.secondary)
  const c = l.credits === null || l.credits === undefined ? null : obj(l.credits)
  const credits = c ? { hasCredits: c.hasCredits === true, unlimited: c.unlimited === true, balance: str(c.balance) } : null
  if (!primary && !secondary && !credits) return null
  return { id: str(l.limitId), name: str(l.limitName), primary, secondary, credits, plan: str(l.planType), reached: str(l.rateLimitReachedType) }
}

/**
 * `account/rateLimits/read`, read loosely: every metered limit when Codex lists
 * them by id, else its single-bucket view. A limit with nothing to show is left out.
 */
export function readUsage(raw: unknown): ChatUsage {
  const r = obj(raw)
  const byId = Object.values(obj(r.rateLimitsByLimitId)).map(readLimit).filter((l): l is ChatUsageLimit => l !== null)
  const single = readLimit(r.rateLimits)
  return {
    limits: byId.length ? byId : single ? [single] : [],
    allowed: typeof r.ordinaryUsageAllowed === 'boolean' ? r.ordinaryUsageAllowed : null
  }
}

/** `model/list`, read loosely: the shape has moved between Codex versions. */
export function readModels(raw: unknown): ChatModel[] {
  const r = obj(raw)
  const list = Array.isArray(r.data) ? r.data : Array.isArray(r.models) ? r.models : []
  return list
    .map((m) => obj(m))
    .filter((m) => m.hidden !== true)
    .map((m) => {
      const id = String(m.model ?? m.id ?? '')
      const efforts = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
        .map((e) => (typeof e === 'string' ? e : String(obj(e).reasoningEffort ?? obj(e).effort ?? '')))
        .filter(Boolean)
      return {
        id,
        name: str(m.displayName) ?? id,
        efforts,
        ...(str(m.defaultReasoningEffort) ? { defaultEffort: str(m.defaultReasoningEffort)! } : {}),
        ...(m.isDefault === true ? { isDefault: true } : {})
      }
    })
    .filter((m) => /^[A-Za-z0-9._:/-]{1,100}$/.test(m.id))
}

/** Where a usage ring stands: below 70% used, from 70%, from 90%. */
export type UsageLevel = 'ok' | 'warn' | 'danger'
export const usageLevel = (usedPercent: number): UsageLevel =>
  usedPercent >= 90 ? 'danger' : usedPercent >= 70 ? 'warn' : 'ok'

/**
 * The limit a ring shows: Codex's own when it lists several, else the first.
 * The 5-hour window is `primary`, the weekly one `secondary`.
 */
export function ringLimit(u: ChatUsage | null): ChatUsageLimit | null {
  if (!u || u.limits.length === 0) return null
  return u.limits.find((l) => l.id === 'codex') ?? u.limits.find((l) => l.primary || l.secondary) ?? u.limits[0]
}
