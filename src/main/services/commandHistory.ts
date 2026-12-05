import { app, safeStorage } from 'electron'
import { lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFileSync } from './atomicWrite'
import { appendLogLine } from './logAppend'
import { redactOutput, redactPatterns } from './secretRedaction'
import { secretsAvailable, secretsBackend } from './secretsBackend'
import {
  MAX_COMMAND_AGE_MS,
  MAX_COMMAND_ENTRIES,
  capOutput,
  isCommandTarget,
  redactCommandLine,
  sanitizeCommandEntry,
  isTrivialCommand,
  type CommandEntry
} from '../../shared/commandHistory'
import { historyLimitOf, keepNewestPerKey, withinBudget } from '../../shared/historyLimit'

/**
 * Terminal command history, kept in main.
 *
 * The same storage contract as the HTTP client's history (httpHistory.ts),
 * for the same reason: each line is sealed with the OS keyring, and without a
 * real keyring (none, or Linux's `basic_text`) the history lives in memory for
 * the session and is never written. Commands are redacted here, whatever the
 * renderer did, before they are kept anywhere. Device-local: never synced,
 * never in a backup, removed by "delete everything".
 *
 * No `ipcMain` here: the handlers are in main/index.ts, where the debug tap
 * sees them.
 */

const FILE_NAME = 'pmf-ops-command-history.jsonl'
const historyFile = (): string => join(app.getPath('userData'), FILE_NAME)
/** Appends between rewrites of the file. The list in memory, which is what
 *  every reader sees, is trimmed on every append; the file catches up here. */
const PRUNE_EVERY = 25

let entries: CommandEntry[] | null = null
let appendsSincePrune = 0
/**
 * Entries to keep per connection, as the user set it. Null until the window
 * has sent it: until then nothing is trimmed by count beyond the old overall
 * cap, so an append that comes before the setting can never cost a user who
 * raised the limit.
 */
let perTarget: number | null = null

export function commandHistorySealed(): boolean {
  return secretsAvailable() && secretsBackend() !== 'basic_text'
}

function lineFor(entry: CommandEntry): string {
  const enc = safeStorage.encryptString(JSON.stringify(entry)).toString('base64')
  return `${JSON.stringify({ t: entry.at, enc })}\n`
}

function decode(line: string): CommandEntry | null {
  try {
    const row = JSON.parse(line) as { t?: unknown; enc?: unknown }
    if (typeof row.t !== 'number' || typeof row.enc !== 'string') return null
    const entry = sanitizeCommandEntry(JSON.parse(safeStorage.decryptString(Buffer.from(row.enc, 'base64'))))
    return entry && entry.at === row.t ? entry : null
  } catch {
    return null
  }
}

const storedSize = (e: CommandEntry): number => JSON.stringify(e).length
const withoutOutput = (e: CommandEntry): CommandEntry => {
  if (e.output === undefined) return e
  const { output: _dropped, ...rest } = e
  return { ...rest, outputDropped: true }
}

/** Newest first, within the age cap, the per-connection limit and the file's
 *  size budget. A later line for the same id (the entry again, with its
 *  output) replaces the earlier one. */
function retain(list: CommandEntry[], now: number): CommandEntry[] {
  const byId = new Map<string, CommandEntry>()
  for (const e of list) byId.set(e.id, e)
  const recent = [...byId.values()].filter((e) => now - e.at <= MAX_COMMAND_AGE_MS).sort((a, b) => b.at - a.at)
  const counted =
    perTarget === null ? recent.slice(0, MAX_COMMAND_ENTRIES) : keepNewestPerKey(recent, (e) => e.target, perTarget)
  return withinBudget(counted, storedSize, withoutOutput)
}

/** Has anything been dropped or slimmed, so the file needs writing again? */
const changed = (before: CommandEntry[], after: CommandEntry[]): boolean =>
  before.length !== after.length || before.some((e, i) => e !== after[i])

/**
 * Apply the limit the user set (Settings → Terminal → Entries to keep). A lower
 * one trims every connection at once; a higher one keeps more from now on.
 * Returns false for a value that is not a limit, which changes nothing.
 */
export function setCommandHistoryLimit(value: unknown): boolean {
  const n = historyLimitOf(value)
  if (n === null) return false
  if (n === perTarget) return true
  perTarget = n
  pruneCommandHistory()
  return true
}

function rewrite(list: CommandEntry[]): void {
  if (!commandHistorySealed()) return
  const file = historyFile()
  if (list.length === 0) {
    rmSync(file, { force: true })
    return
  }
  atomicWriteFileSync(file, [...list].reverse().map(lineFor).join(''))
}

function load(now = Date.now()): CommandEntry[] {
  if (entries) return entries
  let loaded: CommandEntry[] = []
  let lines = 0
  const file = historyFile()
  if (commandHistorySealed() && lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() !== true) {
    try {
      const raw = readFileSync(file, 'utf8').split('\n').filter(Boolean)
      lines = raw.length
      loaded = raw.map(decode).filter((e): e is CommandEntry => e !== null)
    } catch {
      /* no file yet */
    }
  }
  entries = retain(loaded, now)
  // Rewritten when lines were dropped or merged, or an output was dropped to
  // fit the budget (the file still holds it until then).
  const latest = new Map(loaded.map((e) => [e.id, e]))
  const slimmed = entries.some((e) => e.outputDropped && latest.get(e.id)?.output !== undefined)
  if (entries.length !== lines || slimmed) {
    try {
      rewrite(entries)
    } catch (err) {
      console.error('[commandHistory] could not rewrite the history file:', err)
    }
  }
  return entries
}

export function pruneCommandHistory(now = Date.now()): void {
  const before = load(now)
  entries = retain(before, now)
  appendsSincePrune = 0
  if (changed(before, entries)) {
    try {
      rewrite(entries)
    } catch (err) {
      console.error('[commandHistory] prune failed:', err)
    }
  }
}

/** Store one command. Resolves to the entry as kept (redacted), or null. */
export function appendCommand(raw: unknown): CommandEntry | null {
  const clean = sanitizeCommandEntry(raw)
  if (!clean || isTrivialCommand(clean.command)) return null
  const { output: _ignored, ...rest } = clean
  const entry: CommandEntry = { ...rest, command: redactPatterns(redactCommandLine(clean.command)) }
  const list = load()
  if (list.some((e) => e.id === entry.id)) return null
  entries = [entry, ...list].sort((a, b) => b.at - a.at)
  if (commandHistorySealed()) {
    try {
      appendLogLine(historyFile(), lineFor(entry))
    } catch (err) {
      console.error('[commandHistory] append refused:', err)
    }
  }
  if (++appendsSincePrune >= PRUNE_EVERY) pruneCommandHistory()
  else entries = retain(entries, Date.now())
  return entry
}

/**
 * Attach what a recorded command printed. Redacted here, whatever the
 * renderer did, and capped. The entry is written again as one more sealed
 * line, which replaces the first when the file is read.
 */
export function setCommandOutput(id: unknown, output: unknown): boolean {
  if (typeof id !== 'string' || typeof output !== 'string') return false
  const list = load()
  const at = list.findIndex((e) => e.id === id)
  if (at === -1) return false
  const text = capOutput(redactOutput(output))
  if (!text.trim()) return false
  const entry: CommandEntry = { ...list[at], output: text }
  list[at] = entry
  if (commandHistorySealed()) {
    try {
      appendLogLine(historyFile(), lineFor(entry))
    } catch (err) {
      console.error('[commandHistory] append refused:', err)
    }
  }
  return true
}

/** Newest first. `targets` limits it to those connections; absent means all. */
export function listCommands(opts: unknown): CommandEntry[] {
  const o = (typeof opts === 'object' && opts !== null ? opts : {}) as Record<string, unknown>
  const limit =
    typeof o.limit === 'number' && Number.isFinite(o.limit) ? Math.min(Math.max(Math.floor(o.limit), 1), 1000) : 200
  const targets = Array.isArray(o.targets) ? new Set(o.targets.filter(isCommandTarget)) : null
  const query = typeof o.query === 'string' ? o.query.slice(0, 200).toLowerCase() : ''
  const out: CommandEntry[] = []
  for (const e of load()) {
    if (targets && !targets.has(e.target)) continue
    if (query && !e.command.toLowerCase().includes(query)) continue
    out.push(e)
    if (out.length >= limit) break
  }
  return out
}

/** Forget one connection's commands, or everything when no target is given. */
export function clearCommandHistory(target?: unknown): void {
  if (isCommandTarget(target)) {
    const list = load()
    entries = list.filter((e) => e.target !== target)
    if (entries.length !== list.length) rewrite(entries)
    return
  }
  entries = []
  appendsSincePrune = 0
  const dir = app.getPath('userData')
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (name.startsWith(FILE_NAME.replace(/\.jsonl$/, ''))) rmSync(join(dir, name), { force: true, recursive: true })
  }
}

export function resetCommandHistoryForTests(): void {
  entries = null
  appendsSincePrune = 0
  perTarget = null
}
