import { app, safeStorage } from 'electron'
import { lstatSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFileSync } from './atomicWrite'
import { appendLogLine } from './logAppend'
import { redactPatterns } from './secretRedaction'
import { secretsAvailable, secretsBackend } from './secretsBackend'
import { redactQueryText, sanitizeQueryEntry, type QueryEntry } from '../../shared/queryHistory'
import { historyLimitOf, keepNewestPerKey, withinBudget } from '../../shared/historyLimit'

/**
 * Database query history, kept in main: what was run in a Query view and what
 * it returned, for the History panel beside the editor.
 *
 * The same storage contract as the terminal's command history
 * (commandHistory.ts): each line sealed with the OS keyring, and without a
 * real keyring the history lives in memory for the session and is never
 * written. Query text is redacted here, whatever the renderer did. Results are
 * the user's own data and are not redacted, but they are sealed with the rest.
 * Device-local: never synced, never in a backup, removed by "delete everything".
 *
 * At most Settings → Terminal → Entries to keep per database connection, and
 * the file within the shared size budget (shared/historyLimit.ts).
 */

const FILE_NAME = 'pmf-ops-query-history.jsonl'
const historyFile = (): string => join(app.getPath('userData'), FILE_NAME)
/** Appends between rewrites of the file; the list in memory is trimmed on each. */
const REWRITE_EVERY = 25
/** Until the window says otherwise: the setting's default. */
const DEFAULT_PER_DB = 200
const MAX_AGE_MS = 90 * 86_400_000

let entries: QueryEntry[] | null = null
let appendsSinceRewrite = 0
let perDb: number | null = null

export function queryHistorySealed(): boolean {
  return secretsAvailable() && secretsBackend() !== 'basic_text'
}

function lineFor(entry: QueryEntry): string {
  const enc = safeStorage.encryptString(JSON.stringify(entry)).toString('base64')
  return `${JSON.stringify({ t: entry.at, enc })}\n`
}

function decode(line: string): QueryEntry | null {
  try {
    const row = JSON.parse(line) as { t?: unknown; enc?: unknown }
    if (typeof row.t !== 'number' || typeof row.enc !== 'string') return null
    const entry = sanitizeQueryEntry(JSON.parse(safeStorage.decryptString(Buffer.from(row.enc, 'base64'))))
    return entry && entry.at === row.t ? entry : null
  } catch {
    return null
  }
}

const storedSize = (e: QueryEntry): number => JSON.stringify(e).length
const withoutResult = (e: QueryEntry): QueryEntry => {
  if (e.result === undefined) return e
  const { result: _dropped, ...rest } = e
  return { ...rest, resultDropped: true }
}

/** Newest first, within the age cap, the per-database limit and the budget. */
function retain(list: QueryEntry[], now: number): QueryEntry[] {
  const byId = new Map<string, QueryEntry>()
  for (const e of list) byId.set(e.id, e)
  const recent = [...byId.values()].filter((e) => now - e.at <= MAX_AGE_MS).sort((a, b) => b.at - a.at)
  // Until the window has sent the limit, nothing is trimmed by count that the
  // default would keep twice over: the user may have raised it.
  const counted = keepNewestPerKey(recent, (e) => e.dbId, perDb ?? DEFAULT_PER_DB * 25)
  return withinBudget(counted, storedSize, withoutResult)
}

function rewrite(list: QueryEntry[]): void {
  if (!queryHistorySealed()) return
  const file = historyFile()
  if (list.length === 0) {
    rmSync(file, { force: true })
    return
  }
  atomicWriteFileSync(file, [...list].reverse().map(lineFor).join(''))
}

function load(now = Date.now()): QueryEntry[] {
  if (entries) return entries
  let loaded: QueryEntry[] = []
  let lines = 0
  const file = historyFile()
  if (queryHistorySealed() && lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() !== true) {
    try {
      const raw = readFileSync(file, 'utf8').split('\n').filter(Boolean)
      lines = raw.length
      loaded = raw.map(decode).filter((e): e is QueryEntry => e !== null)
    } catch {
      /* no file yet */
    }
  }
  entries = retain(loaded, now)
  const latest = new Map(loaded.map((e) => [e.id, e]))
  const slimmed = entries.some((e) => e.resultDropped && latest.get(e.id)?.result !== undefined)
  if (entries.length !== lines || slimmed) {
    try {
      rewrite(entries)
    } catch (err) {
      console.error('[queryHistory] could not rewrite the history file:', err)
    }
  }
  return entries
}

const changed = (before: QueryEntry[], after: QueryEntry[]): boolean =>
  before.length !== after.length || before.some((e, i) => e !== after[i])

export function pruneQueryHistory(now = Date.now()): void {
  const before = load(now)
  entries = retain(before, now)
  appendsSinceRewrite = 0
  if (changed(before, entries)) {
    try {
      rewrite(entries)
    } catch (err) {
      console.error('[queryHistory] prune failed:', err)
    }
  }
}

/** Settings → Terminal → Entries to keep, per database connection. */
export function setQueryHistoryLimit(value: unknown): boolean {
  const n = historyLimitOf(value)
  if (n === null) return false
  if (n === perDb) return true
  perDb = n
  pruneQueryHistory()
  return true
}

/** Store one query. Resolves to the entry as kept (redacted), or null. */
export function appendQuery(raw: unknown): QueryEntry | null {
  const clean = sanitizeQueryEntry(raw)
  if (!clean) return null
  const entry: QueryEntry = {
    ...clean,
    text: redactPatterns(redactQueryText(clean.text)),
    ...(clean.error ? { error: redactPatterns(clean.error) } : {})
  }
  const list = load()
  if (list.some((e) => e.id === entry.id)) return null
  entries = retain([entry, ...list], Date.now())
  if (queryHistorySealed()) {
    try {
      appendLogLine(historyFile(), lineFor(entry))
    } catch (err) {
      console.error('[queryHistory] append refused:', err)
    }
  }
  if (++appendsSinceRewrite >= REWRITE_EVERY) pruneQueryHistory()
  return entry
}

/** Newest first, for one database connection, optionally filtered by text. */
export function listQueries(opts: unknown): QueryEntry[] {
  const o = (typeof opts === 'object' && opts !== null ? opts : {}) as Record<string, unknown>
  if (typeof o.dbId !== 'string') return []
  const limit =
    typeof o.limit === 'number' && Number.isFinite(o.limit) ? Math.min(Math.max(Math.floor(o.limit), 1), 5000) : 500
  const query = typeof o.query === 'string' ? o.query.slice(0, 200).toLowerCase() : ''
  const out: QueryEntry[] = []
  for (const e of load()) {
    if (e.dbId !== o.dbId) continue
    if (query && !e.text.toLowerCase().includes(query)) continue
    out.push(e)
    if (out.length >= limit) break
  }
  return out
}

/** Forget one database's queries, or everything when no id is given. */
export function clearQueryHistory(dbId?: unknown): void {
  if (typeof dbId === 'string') {
    const list = load()
    entries = list.filter((e) => e.dbId !== dbId)
    if (entries.length !== list.length) rewrite(entries)
    return
  }
  entries = []
  appendsSinceRewrite = 0
  rmSync(historyFile(), { force: true })
}

/** For tests: forget what is in memory, so the next read loads the file. */
export function resetQueryHistoryForTests(): void {
  entries = null
  appendsSinceRewrite = 0
  perDb = null
}
