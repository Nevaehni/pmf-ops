// The commands the chat's "/" menu offers: the provider's own, as the provider
// reports them, never a list written down here.
//
// The chat runs Codex as `codex app-server`. Its terminal UI's slash commands
// (/model, /status, /compact...) are built into that UI and the app-server does
// not list them, so none of them can be discovered, and most of them change the
// terminal itself. What the app-server does list, and runs in a conversation,
// is the user's skills (`skills/list`): system skills that ship with Codex,
// skills from plugins, and the user's own in ~/.codex/skills or a repository.
// A skill is used by naming it in the message as `$name`, which is what the
// Codex terminal inserts too; Codex resolves the name itself.
//
// The list is cached per provider and version (main keeps the file, see
// main/services/chatCommands.ts), shown from the cache at once and refreshed in
// the background when it is older than a day, when the provider's version
// changed, or when the provider says its skills changed. A failed refresh keeps
// the last list; with no list at all the menu offers nothing rather than guess.
//
// Above the skills the menu lists PMF Ops's own commands for the chat, the
// built-ins: /usage and /compact. Those are not Codex's terminal commands but
// app-server methods PMF Ops calls itself, and choosing one runs it. Codex
// has no way to say up front which methods it knows, so a built-in is offered
// until the running Codex answers that it does not know its method; then it is
// recorded against that Codex version and not offered again until Codex changes.
//
// Pure, so it is tested without a window or a Codex.

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})

/** Providers the chat can run. One today. */
export type ChatProvider = 'codex'

export interface ChatCommand {
  /** What is typed after the trigger, and what the menu filters on. */
  name: string
  /** A friendlier name when the provider gives one, else the name. */
  title: string
  /** One line, or '' when the provider gives none. */
  description: string
  /** What selecting it puts in the message box, replacing what was typed. */
  insert: string
  /** Where it comes from, as the provider says: user, repo, system, admin. */
  scope: string | null
}

/** PMF Ops's own chat commands. Choosing one runs it rather than inserting text. */
export interface ChatBuiltin {
  name: 'usage' | 'compact'
  /** The app-server method it calls; it is not offered once Codex says it has none. */
  method: 'account/rateLimits/read' | 'thread/compact/start'
  /** Only for a conversation Codex already has. */
  needsThread: boolean
}

export const CHAT_BUILTINS: readonly ChatBuiltin[] = [
  { name: 'usage', method: 'account/rateLimits/read', needsThread: false },
  { name: 'compact', method: 'thread/compact/start', needsThread: true }
]

const BUILTIN_METHODS = new Set<string>(CHAT_BUILTINS.map((b) => b.method))

/** The built-ins the running provider has not refused, matching what was typed. */
export function availableBuiltins(unsupported: readonly string[], query: string): ChatBuiltin[] {
  const q = query.trim().toLowerCase()
  return CHAT_BUILTINS.filter((b) => !unsupported.includes(b.method)).filter((b) => !q || b.name.includes(q))
}

/** Methods a provider version answered "unknown" to. */
export interface ChatUnsupported {
  version: string | null
  methods: string[]
}

/**
 * The refused methods that still apply: those recorded for the version now
 * running. A different version gets to try again; an unknown one keeps them.
 */
export function effectiveUnsupported(stored: ChatUnsupported | null, version: string | null): string[] {
  if (!stored) return []
  if (version && stored.version !== version) return []
  return stored.methods.slice()
}

/** One provider's list as last read from it. */
export interface ChatCommandCache {
  provider: ChatProvider
  /** The provider's version when the list was read, when it says. */
  version: string | null
  /** Epoch ms. */
  fetchedAt: number
  commands: ChatCommand[]
}

/** What the window is given: the cached list, and whether a refresh is under way. */
export interface ChatCommandsSnapshot {
  provider: ChatProvider
  commands: ChatCommand[]
  /** Epoch ms of the list shown; null when there has never been one. */
  fetchedAt: number | null
  refreshing: boolean
  /** Why the last refresh failed; the list shown is the previous one. */
  error: string | null
  /** Built-in methods the running provider does not know; those built-ins are not offered. */
  unsupported: string[]
}

/** How long a list is trusted before it is read again in the background. */
export const CHAT_COMMANDS_TTL_MS = 24 * 60 * 60_000

const MAX_COMMANDS = 500
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/

/** The first line of a description, clipped for a menu row. */
function oneLine(s: string | null): string {
  const line = (s ?? '').trim().split('\n')[0].trim()
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

/**
 * `skills/list`, read loosely: `{ data: [{ cwd, skills: [...], errors }] }`.
 * Turned-off skills are left out, since Codex will not use them, and a name
 * that appears twice (the same skill seen from two roots) is listed once.
 */
export function readCodexSkills(raw: unknown): ChatCommand[] {
  const entries = Array.isArray(obj(raw).data) ? (obj(raw).data as unknown[]) : []
  const seen = new Set<string>()
  const out: ChatCommand[] = []
  for (const entry of entries) {
    const skills = obj(entry).skills
    if (!Array.isArray(skills)) continue
    for (const rawSkill of skills) {
      const s = obj(rawSkill)
      const name = str(s.name)
      if (!name || !NAME.test(name) || s.enabled === false || seen.has(name)) continue
      seen.add(name)
      const ui = obj(s.interface)
      out.push({
        name,
        title: oneLine(str(ui.displayName)) || name,
        description: oneLine(str(ui.shortDescription) ?? str(s.shortDescription) ?? str(s.description)),
        insert: `$${name} `,
        scope: str(s.scope)
      })
      if (out.length >= MAX_COMMANDS) return out
    }
  }
  return out
}

/** Codex's version from the user agent `initialize` answers with, e.g. "pmf-ops/0.173.0 (Linux...)". */
export function codexVersion(userAgent: unknown): string | null {
  const m = /\/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(str(userAgent) ?? '')
  return m ? m[1] : null
}

/**
 * Whether the list has to be read again: there is none, it is older than the
 * TTL, the provider changed version since, or the provider said it changed.
 * An unknown running version does not by itself make a list stale.
 */
export function needsRefresh(
  cache: ChatCommandCache | null,
  opts: { now: number; version: string | null; invalidated?: boolean; ttlMs?: number }
): boolean {
  if (!cache || opts.invalidated) return true
  if (opts.version && cache.version !== opts.version) return true
  const age = opts.now - cache.fetchedAt
  return age < 0 || age >= (opts.ttlMs ?? CHAT_COMMANDS_TTL_MS)
}

function readCommand(raw: unknown): ChatCommand | null {
  const c = obj(raw)
  const name = str(c.name)
  const insert = str(c.insert)
  if (!name || !NAME.test(name) || !insert) return null
  return { name, title: str(c.title) || name, description: str(c.description) ?? '', insert, scope: str(c.scope) }
}

/** The refused built-in methods in the cache file, checked. */
export function readUnsupportedFile(raw: unknown, provider: ChatProvider): ChatUnsupported | null {
  const u = obj(obj(obj(raw).unsupported)[provider])
  if (!Array.isArray(u.methods)) return null
  const methods = u.methods.filter((m): m is string => typeof m === 'string' && BUILTIN_METHODS.has(m))
  return methods.length ? { version: str(u.version), methods: [...new Set(methods)] } : null
}

/** Whether a method is one of the built-ins' (so worth recording as refused). */
export const isBuiltinMethod = (method: unknown): boolean => typeof method === 'string' && BUILTIN_METHODS.has(method)

/** The cache file, checked: anything malformed is dropped rather than shown. */
export function readCommandCacheFile(raw: unknown): Partial<Record<ChatProvider, ChatCommandCache>> {
  const out: Partial<Record<ChatProvider, ChatCommandCache>> = {}
  const c = obj(obj(raw).codex)
  if (typeof c.fetchedAt === 'number' && Number.isFinite(c.fetchedAt) && Array.isArray(c.commands)) {
    out.codex = {
      provider: 'codex',
      version: str(c.version),
      fetchedAt: c.fetchedAt,
      commands: c.commands.map(readCommand).filter((x): x is ChatCommand => x !== null).slice(0, MAX_COMMANDS)
    }
  }
  return out
}

/**
 * The commands that match what was typed after the trigger: names that start
 * with it first, then names and titles that contain it, then descriptions.
 */
export function filterCommands(commands: readonly ChatCommand[], query: string): ChatCommand[] {
  const q = query.trim().toLowerCase()
  if (!q) return commands.slice()
  const rank = (c: ChatCommand): number => {
    const name = c.name.toLowerCase()
    if (name.startsWith(q)) return 0
    if (name.includes(q) || c.title.toLowerCase().includes(q)) return 1
    if (c.description.toLowerCase().includes(q)) return 2
    return -1
  }
  return commands
    .map((c, i) => ({ c, i, r: rank(c) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c)
}

/**
 * The command being typed at the caret, if any: "/" at the very start of the
 * message, or "$" at the start of a word (Codex's own way of naming a skill),
 * followed by the name so far. `start` is where the trigger is, for replacing.
 */
export function commandTrigger(text: string, caret: number): { start: number; query: string; trigger: '/' | '$' } | null {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)))
  const slash = /^\/([A-Za-z0-9._:-]*)$/.exec(before)
  if (slash) return { start: 0, query: slash[1], trigger: '/' }
  const dollar = /(^|\s)\$([A-Za-z0-9._:-]*)$/.exec(before)
  if (dollar) return { start: before.length - dollar[2].length - 1, query: dollar[2], trigger: '$' }
  return null
}

/** The message with the typed trigger taken out, for a built-in that runs rather than inserts. */
export function removeTrigger(text: string, caret: number, start: number): { text: string; caret: number } {
  const after = text.slice(Math.max(start, Math.min(caret, text.length))).replace(/^\S*/, '')
  const head = text.slice(0, start)
  return { text: head + (head === '' || /\s$/.test(head) ? after.replace(/^\s+/, '') : after), caret: head.length }
}

/** The message with the typed trigger replaced by the command's text, and where the caret goes. */
export function applyCommand(text: string, caret: number, start: number, command: ChatCommand): { text: string; caret: number } {
  const after = text.slice(Math.max(start, Math.min(caret, text.length))).replace(/^\S*/, '')
  const head = text.slice(0, start) + command.insert
  const tail = command.insert.endsWith(' ') ? after.replace(/^ /, '') : after
  return { text: head + tail, caret: head.length }
}
