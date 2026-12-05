// What was run in a database's Query view, and what it returned, for the
// History panel beside the editor. Shared by main (which redacts, caps and
// stores) and the renderer (which records and shows).

import type { DbQueryResult } from './db'

/** A stored result: what the grid showed, cut to a size worth keeping. */
export interface StoredResult {
  kind: NonNullable<DbQueryResult['kind']>
  columns?: string[]
  rows?: unknown[][]
  /** A `json`, `value` or `message` result, as text. */
  text?: string
  /** Rows or text were cut to the caps below. */
  truncated?: true
}

export interface QueryEntry {
  id: string
  /** Epoch ms. */
  at: number
  /** The database connection's id. */
  dbId: string
  /** The database it ran in, when the engine has one. */
  database?: string
  /** The query as run, redacted. */
  text: string
  ok: boolean
  error?: string
  elapsedMs?: number
  rowCount?: number
  /** What it returned. Absent when results are not kept, or it failed. */
  result?: StoredResult
  /** The result was kept and later dropped to fit the size budget. */
  resultDropped?: true
}

export const MAX_QUERY_TEXT = 64 * 1024
export const MAX_RESULT_ROWS = 100
export const MAX_RESULT_BYTES = 64 * 1024
const MAX_ERROR = 4000
const ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * A result cut to the first 100 rows and 64 KB, marked when cut. Rows are cut
 * one at a time from the end until the whole fits, so a wide table keeps as
 * many rows as fit rather than none.
 */
export function storeResult(r: DbQueryResult): StoredResult | undefined {
  if (!r.ok || !r.kind) return undefined
  if (r.kind === 'rows') {
    const all = r.rows ?? []
    let rows = all.slice(0, MAX_RESULT_ROWS)
    let truncated = rows.length < all.length
    const columns = (r.columns ?? []).map(String)
    while (rows.length > 0 && JSON.stringify(rows).length > MAX_RESULT_BYTES) {
      rows = rows.slice(0, Math.max(0, Math.floor(rows.length * 0.8)))
      truncated = true
    }
    return { kind: 'rows', columns, rows, ...(truncated ? { truncated: true } : {}) }
  }
  const raw =
    r.kind === 'json' ? safeJson(r.json) : r.kind === 'message' ? String(r.message ?? '') : safeJson(r.json ?? r.message)
  const text = raw.length > MAX_RESULT_BYTES ? raw.slice(0, MAX_RESULT_BYTES) : raw
  return { kind: r.kind, text, ...(text.length < raw.length ? { truncated: true } : {}) }
}

function safeJson(v: unknown): string {
  try {
    return typeof v === 'string' ? v : (JSON.stringify(v, null, 2) ?? '')
  } catch {
    return String(v)
  }
}

/**
 * Credentials written into a query: `PASSWORD '…'` (PostgreSQL, MySQL),
 * `IDENTIFIED BY '…'` (MySQL, Oracle-style), `WITH PASSWORD = '…'`
 * (SQL Server), and Redis `AUTH` / `CONFIG SET requirepass`. The quoted
 * value is replaced; the statement around it is kept, so it still reads as
 * what it was.
 */
export function redactQueryText(text: string): string {
  return text
    .replace(/\b(PASSWORD\s*=?\s*)(N?'(?:[^']|'')*'|"(?:[^"]|"")*")/gi, "$1'[REDACTED]'")
    .replace(/\b(IDENTIFIED\s+(?:WITH\s+\S+\s+)?BY\s+)(N?'(?:[^']|'')*'|"(?:[^"]|"")*")/gi, "$1'[REDACTED]'")
    .replace(/^(\s*AUTH\s+)(?:\S+\s+)?\S+\s*$/gim, '$1[REDACTED]')
    .replace(/^(\s*CONFIG\s+SET\s+(?:requirepass|masterauth)\s+)\S+/gim, '$1[REDACTED]')
}

function sanitizeResult(v: unknown): StoredResult | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const r = v as Record<string, unknown>
  if (r.kind !== 'rows' && r.kind !== 'json' && r.kind !== 'value' && r.kind !== 'message') return undefined
  const truncated = r.truncated === true ? ({ truncated: true } as const) : {}
  if (r.kind === 'rows') {
    const columns = Array.isArray(r.columns) ? r.columns.map(String).slice(0, 1000) : []
    const rows = Array.isArray(r.rows) ? r.rows.filter(Array.isArray).slice(0, MAX_RESULT_ROWS) : []
    const out: StoredResult = { kind: 'rows', columns, rows: rows as unknown[][], ...truncated }
    return JSON.stringify(out).length > MAX_RESULT_BYTES * 2 ? undefined : out
  }
  const text = typeof r.text === 'string' ? r.text.slice(0, MAX_RESULT_BYTES) : ''
  return { kind: r.kind, text, ...truncated }
}

/** An entry as main will keep it, or null when it is not one. */
export function sanitizeQueryEntry(raw: unknown): QueryEntry | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ID.test(r.id)) return null
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || r.at <= 0) return null
  if (typeof r.dbId !== 'string' || !ID.test(r.dbId)) return null
  if (typeof r.text !== 'string' || !r.text.trim() || r.text.length > MAX_QUERY_TEXT) return null
  const entry: QueryEntry = { id: r.id, at: r.at, dbId: r.dbId, text: r.text, ok: r.ok === true }
  if (typeof r.database === 'string' && r.database.length > 0 && r.database.length <= 256) entry.database = r.database
  if (typeof r.error === 'string' && r.error) entry.error = r.error.slice(0, MAX_ERROR)
  if (typeof r.elapsedMs === 'number' && Number.isFinite(r.elapsedMs) && r.elapsedMs >= 0) entry.elapsedMs = r.elapsedMs
  if (typeof r.rowCount === 'number' && Number.isFinite(r.rowCount) && r.rowCount >= 0) entry.rowCount = r.rowCount
  const result = entry.ok ? sanitizeResult(r.result) : undefined
  if (result) entry.result = result
  else if (r.resultDropped === true) entry.resultDropped = true
  return entry
}
