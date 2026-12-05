import { describe, it, expect, beforeEach, vi } from 'vitest'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import {
  MAX_RESULT_ROWS,
  redactQueryText,
  sanitizeQueryEntry,
  storeResult
} from '../src/shared/queryHistory'

/**
 * Database query history: what a Query view ran, and what it returned, kept
 * sealed on this device, redacted, and within the user's limit per database.
 */

const keyring = { available: true, backend: null as string | null }
vi.mock('../src/main/services/secretsBackend', () => ({
  secretsAvailable: () => keyring.available,
  secretsWritable: () => keyring.available && keyring.backend !== 'basic_text',
  secretsBackend: () => keyring.backend
}))

const { appendQuery, clearQueryHistory, listQueries, resetQueryHistoryForTests, setQueryHistoryLimit } = await import(
  '../src/main/services/queryHistory'
)

safeStorage.encryptString = (s: string) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a))
safeStorage.decryptString = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8')

const FILE = join(app.getPath('userData'), 'pmf-ops-query-history.jsonl')

describe('credentials written into a query', () => {
  it('are removed, and the statement around them kept', () => {
    expect(redactQueryText("CREATE USER app WITH PASSWORD 's3cret';")).toBe("CREATE USER app WITH PASSWORD '[REDACTED]';")
    expect(redactQueryText("ALTER USER 'a'@'%' IDENTIFIED BY 'pw''x';")).toBe("ALTER USER 'a'@'%' IDENTIFIED BY '[REDACTED]';")
    expect(redactQueryText("CREATE USER x IDENTIFIED WITH mysql_native_password BY 'pw'")).toBe(
      "CREATE USER x IDENTIFIED WITH mysql_native_password BY '[REDACTED]'"
    )
    expect(redactQueryText("CREATE LOGIN app WITH PASSWORD = N'Pa55'")).toBe("CREATE LOGIN app WITH PASSWORD = '[REDACTED]'")
    expect(redactQueryText('AUTH default hunter2')).toBe('AUTH [REDACTED]')
    expect(redactQueryText('CONFIG SET requirepass hunter2')).toBe('CONFIG SET requirepass [REDACTED]')
  })

  it('leaves an ordinary query alone', () => {
    const q = "SELECT * FROM users WHERE password_reset = 'no'"
    expect(redactQueryText(q)).toBe(q)
  })
})

describe('a stored result', () => {
  it('keeps the first 100 rows and says it was cut', () => {
    const rows = Array.from({ length: 150 }, (_, i) => [i, `name ${i}`])
    const r = storeResult({ ok: true, kind: 'rows', columns: ['id', 'name'], rows })!
    expect(r.rows).toHaveLength(MAX_RESULT_ROWS)
    expect(r.truncated).toBe(true)
  })

  it('keeps as many wide rows as fit in 64 KB rather than none', () => {
    const rows = Array.from({ length: 50 }, () => ['x'.repeat(4000)])
    const r = storeResult({ ok: true, kind: 'rows', columns: ['blob'], rows })!
    expect(r.rows!.length).toBeGreaterThan(0)
    expect(JSON.stringify(r.rows).length).toBeLessThanOrEqual(64 * 1024)
    expect(r.truncated).toBe(true)
  })

  it('is absent for a failed query', () => {
    expect(storeResult({ ok: false, error: 'syntax error' })).toBeUndefined()
  })

  it('keeps a JSON answer as text', () => {
    expect(storeResult({ ok: true, kind: 'json', json: { n: 1 } })).toEqual({ kind: 'json', text: '{\n  "n": 1\n}' })
  })
})

describe('the stored history', () => {
  beforeEach(() => {
    keyring.available = true
    keyring.backend = null
    rmSync(FILE, { force: true })
    resetQueryHistoryForTests()
  })

  let clock = Date.now() - 60_000
  const add = (text: string, dbId = 'db-1', extra: Record<string, unknown> = {}): ReturnType<typeof appendQuery> =>
    appendQuery({ id: `q-${Math.random().toString(36).slice(2, 10)}`, at: ++clock, dbId, text, ok: true, ...extra })

  it('keeps queries sealed and redacted, newest first, per database', () => {
    add('SELECT 1')
    add("ALTER ROLE app PASSWORD 'abc123'")
    add('SELECT 2', 'db-2')
    expect(listQueries({ dbId: 'db-1' }).map((e) => e.text)).toEqual(["ALTER ROLE app PASSWORD '[REDACTED]'", 'SELECT 1'])
    const disk = readFileSync(FILE, 'utf8')
    expect(disk).not.toContain('SELECT')
    expect(disk).not.toContain('abc123')
  })

  it('keeps the result, and reads it back after a restart', () => {
    add('SELECT id FROM t', 'db-1', { rowCount: 2, result: { kind: 'rows', columns: ['id'], rows: [[1], [2]] } })
    resetQueryHistoryForTests()
    expect(listQueries({ dbId: 'db-1' })[0].result).toEqual({ kind: 'rows', columns: ['id'], rows: [[1], [2]] })
  })

  it('records a failure with its error and no result', () => {
    add('SELEC 1', 'db-1', { ok: false, error: 'syntax error at "SELEC"', result: { kind: 'rows', rows: [] } })
    const [e] = listQueries({ dbId: 'db-1' })
    expect(e.ok).toBe(false)
    expect(e.error).toContain('syntax error')
    expect(e.result).toBeUndefined()
  })

  it('removes the oldest of a database when a new one would go over the limit', () => {
    setQueryHistoryLimit(20)
    for (let i = 0; i < 21; i++) add(`SELECT ${i}`)
    add('SELECT 0', 'db-2')
    const kept = listQueries({ dbId: 'db-1' }).map((e) => e.text)
    expect(kept).toHaveLength(20)
    expect(kept).not.toContain('SELECT 0')
    expect(listQueries({ dbId: 'db-2' })).toHaveLength(1)
  })

  it('writes nothing to disk without a real keyring', () => {
    keyring.backend = 'basic_text'
    add('SELECT 1')
    expect(listQueries({ dbId: 'db-1' })).toHaveLength(1)
    expect(existsSync(FILE)).toBe(false)
  })

  it('clears one database, or everything', () => {
    add('SELECT 1', 'db-1')
    add('SELECT 2', 'db-2')
    clearQueryHistory('db-1')
    expect(listQueries({ dbId: 'db-1' })).toHaveLength(0)
    expect(listQueries({ dbId: 'db-2' })).toHaveLength(1)
    clearQueryHistory()
    expect(listQueries({ dbId: 'db-2' })).toHaveLength(0)
    expect(existsSync(FILE)).toBe(false)
  })

  it('refuses an entry that is not one', () => {
    expect(sanitizeQueryEntry({ id: 'x', at: 1, dbId: 'db', text: '   ', ok: true })).toBeNull()
    expect(sanitizeQueryEntry({ id: '../x', at: 1, dbId: 'db', text: 'SELECT 1', ok: true })).toBeNull()
  })
})
