import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The cached database connection: what happens when the server hangs up on
 * it, and when the database picker chooses another database.
 *
 * Both used to be ignored. A MySQL server that closed an idle connection left
 * the dead client in the cache, and every read after that failed with "Can't
 * add new command when connection is in closed state" until the tab was
 * closed. Choosing another database changed nothing, because the cached client
 * stayed in the database it was opened in.
 */

interface FakeMysql extends EventEmitter {
  connection: EventEmitter & { _closing?: boolean }
  queries: string[]
  query: (sql: string) => Promise<unknown>
  end: () => Promise<void>
}

const made: FakeMysql[] = []
const pgMade: { database?: string; ended: boolean; client: EventEmitter }[] = []

vi.mock('mysql2/promise', () => ({
  createConnection: async (): Promise<FakeMysql> => {
    const core = new EventEmitter() as FakeMysql['connection']
    const c = Object.assign(new EventEmitter(), {
      connection: core,
      queries: [] as string[],
      query: async (sql: string) => {
        c.queries.push(sql)
        return [[]]
      },
      end: async () => {}
    }) as FakeMysql
    made.push(c)
    return c
  }
}))

vi.mock('pg', () => ({
  Client: class extends EventEmitter {
    record: { database?: string; ended: boolean; client: EventEmitter }
    constructor(opts: { database?: string }) {
      super()
      this.record = { database: opts.database, ended: false, client: this }
      pgMade.push(this.record)
    }
    async connect(): Promise<void> {}
    async end(): Promise<void> {
      this.record.ended = true
    }
  }
}))

const { ensure, dbClose, quoteMysqlIdent } = await import('../src/main/services/db')

const mysqlCfg = { id: 'db-1', kind: 'mysql' as const, host: 'db', port: 3306, username: 'u', password: 'p', database: '', rev: 1 }
const pgCfg = { id: 'db-2', kind: 'postgres' as const, host: 'db', port: 5432, username: 'u', password: 'p', database: 'one', rev: 1 }

beforeEach(async () => {
  await dbClose('db-1')
  await dbClose('db-2')
  made.length = 0
  pgMade.length = 0
})

describe('a connection the server hung up on', () => {
  it('is replaced on the next use, not handed out dead', async () => {
    const first = await ensure(mysqlCfg)
    expect(await ensure(mysqlCfg)).toBe(first)
    // What mysql2 does when the server closes an idle connection.
    made[0].connection.emit('error', Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' }))
    const second = await ensure(mysqlCfg)
    expect(second).not.toBe(first)
    expect(made).toHaveLength(2)
  })

  it('is replaced when the driver has marked it closing, before any event arrives', async () => {
    await ensure(mysqlCfg)
    made[0].connection._closing = true
    await ensure(mysqlCfg)
    expect(made).toHaveLength(2)
  })

  it('is listened to, so a dropped connection is not an uncaught error', async () => {
    const first = await ensure(pgCfg)
    // An EventEmitter throws an 'error' nobody listens for.
    expect(() => pgMade[0].client.emit('error', new Error('Connection terminated unexpectedly'))).not.toThrow()
    expect(await ensure(pgCfg)).not.toBe(first)
  })
})

describe('choosing another database', () => {
  it('moves a MySQL connection with USE, quoting the name', async () => {
    await ensure(mysqlCfg)
    await ensure({ ...mysqlCfg, database: 'nis`prod' })
    expect(made).toHaveLength(1)
    expect(made[0].queries).toContain('USE `nis``prod`')
    // Asked again for the same database: nothing to do.
    await ensure({ ...mysqlCfg, database: 'nis`prod' })
    expect(made[0].queries.filter((q) => q.startsWith('USE'))).toHaveLength(1)
  })

  it('opens a new PostgreSQL connection, since one cannot change database', async () => {
    await ensure(pgCfg)
    await ensure({ ...pgCfg, database: 'two' })
    expect(pgMade.map((p) => p.database)).toEqual(['one', 'two'])
    expect(pgMade[0].ended).toBe(true)
  })

  it('quotes a MySQL identifier as one name', () => {
    expect(quoteMysqlIdent('a`b')).toBe('`a``b`')
  })
})
