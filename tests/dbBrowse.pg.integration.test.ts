import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DbConnectConfig } from '../src/shared/db'

/**
 * The Data view's statements against a real PostgreSQL, where quoting,
 * parameters and the catalogue queries either work or do not.
 *
 * Runs when PMF_OPS_TEST_PG names a server (host:port, user postgres, trust
 * authentication) and skips otherwise. The fixture it builds is a database of
 * its own, dropped at the end:
 *
 *   PMF_OPS_TEST_PG=127.0.0.1:54329 npx vitest run tests/dbBrowse.pg.integration.test.ts
 */
const target = process.env.PMF_OPS_TEST_PG
const [host, port] = (target ?? '').split(':')
const DB = `pmf_ops_browse_${process.pid}`

const cfg: DbConnectConfig = { id: 'browse-it', kind: 'postgres', host, port: Number(port) || 5432, username: 'postgres', database: DB }

const admin = async (sql: string, database = 'postgres'): Promise<void> => {
  const { Client } = await import('pg')
  const c = new Client({ host, port: Number(port) || 5432, user: 'postgres', database })
  await c.connect()
  try {
    await c.query(sql)
  } finally {
    await c.end()
  }
}

describe.skipIf(!target)('browsing a real PostgreSQL', () => {
  let svc: typeof import('../src/main/services/dbBrowse')
  let db: typeof import('../src/main/services/db')

  beforeAll(async () => {
    await admin(`DROP DATABASE IF EXISTS ${DB}`)
    await admin(`CREATE DATABASE ${DB}`)
    await admin(
      `CREATE TABLE customers (id serial PRIMARY KEY, name text NOT NULL, email text, active boolean DEFAULT true, "odd ""name""" text);
       CREATE TABLE orders (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, customer_id int REFERENCES customers(id), total numeric(10,2));
       CREATE VIEW active_customers AS SELECT * FROM customers WHERE active;
       CREATE SCHEMA audit; CREATE TABLE audit.log (id serial PRIMARY KEY, msg text);
       CREATE TABLE pairs (a int, b int, v text, PRIMARY KEY (a, b));
       CREATE TABLE nokey (x int);
       INSERT INTO customers (name, email, active) SELECT 'Customer ' || g, 'c' || g || '@example.com', g % 3 <> 0 FROM generate_series(1, 230) g;
       INSERT INTO customers (name, email) VALUES ('O''Brien 100% _real_', NULL);
       INSERT INTO orders (customer_id, total) SELECT (g % 50) + 1, g * 1.5 FROM generate_series(1, 120) g;
       INSERT INTO audit.log (msg) VALUES ('hello'), ('world');
       INSERT INTO pairs VALUES (1, 1, 'a'), (1, 2, 'b'), (2, 1, 'c');`,
      DB
    )
    svc = await import('../src/main/services/dbBrowse')
    db = await import('../src/main/services/db')
  })

  afterAll(async () => {
    await db?.dbClose(cfg.id)
    await admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`)
  })

  it('lists tables and views in every schema, public first', async () => {
    const r = await svc.dbObjects(cfg)
    expect(r.ok).toBe(true)
    const names = r.objects!.map((o) => `${o.schema}.${o.name}:${o.kind}`)
    expect(names.slice(0, 5)).toEqual([
      'public.active_customers:view',
      'public.customers:table',
      'public.nokey:table',
      'public.orders:table',
      'public.pairs:table'
    ])
    expect(names).toContain('audit.log:table')
  })

  it('describes columns, the key, identity columns and foreign keys', async () => {
    const info = await svc.dbDescribe(cfg, { name: 'orders' })
    expect(info.ok).toBe(true)
    expect(info.table).toEqual({ schema: 'public', name: 'orders' })
    const byName = Object.fromEntries(info.columns.map((c) => [c.name, c]))
    expect(byName.id).toMatchObject({ type: 'bigint', pk: true, generated: true, nullable: false })
    expect(byName.customer_id.references).toEqual({ schema: 'public', table: 'customers', column: 'id' })
    expect(byName.total.type).toBe('numeric(10,2)')
    const customers = await svc.dbDescribe(cfg, { name: 'customers' })
    expect(customers.columns.find((c) => c.name === 'id')?.generated).toBe(true)
    expect(customers.columns.find((c) => c.name === 'active')?.defaultValue).toBe('true')
    expect((await svc.dbDescribe(cfg, { name: 'active_customers' })).kind).toBe('view')
    expect((await svc.dbDescribe(cfg, { schema: 'audit', name: 'log' })).columns.map((c) => c.name)).toEqual(['id', 'msg'])
    expect((await svc.dbDescribe(cfg, { name: 'missing' })).error).toMatch(/no table "public.missing"/)
  })

  it('pages through a table in key order, and knows when there is more', async () => {
    const first = await svc.dbBrowse(cfg, { table: { name: 'customers' }, limit: 100 })
    expect(first.ok).toBe(true)
    expect(first.rows).toHaveLength(100)
    expect(first.hasMore).toBe(true)
    expect(first.rows[0][0]).toBe(1)
    const last = await svc.dbBrowse(cfg, { table: { name: 'customers' }, limit: 100, offset: 200 })
    expect(last.rows).toHaveLength(31)
    expect(last.hasMore).toBe(false)
    expect(last.columns).toEqual(['id', 'name', 'email', 'active', 'odd "name"'])
  })

  it('filters, sorts and searches with the values bound, quotes and wildcards included', async () => {
    const odd = await svc.dbBrowse(cfg, { table: { name: 'customers' }, search: "o'brien 100%" })
    expect(odd.rows.map((r) => r[1])).toEqual(["O'Brien 100% _real_"])
    // An underscore is a letter here, not LIKE's any-character.
    expect((await svc.dbBrowse(cfg, { table: { name: 'customers' }, filters: [{ column: 'name', op: 'contains', value: '_' }] })).rows).toHaveLength(1)
    const filtered = await svc.dbBrowse(cfg, {
      table: { name: 'customers' },
      filters: [
        { column: 'id', op: 'lte', value: '10' },
        { column: 'active', op: 'eq', value: 'false' }
      ],
      sort: { column: 'id', dir: 'desc' }
    })
    expect(filtered.rows.map((r) => r[0])).toEqual([9, 6, 3])
    expect(filtered.sql).toContain(`"id" <= '10' AND "active" = 'false'`)
    const nulls = await svc.dbBrowse(cfg, { table: { name: 'customers' }, filters: [{ column: 'email', op: 'null' }] })
    expect(nulls.rows).toHaveLength(1)
    const notThat = await svc.dbCount(cfg, { table: { name: 'customers' }, filters: [{ column: 'email', op: 'ne', value: 'c1@example.com' }] })
    // The NULL email is kept: it is not that address either.
    expect(notThat.count).toBe(230)
    const evil = await svc.dbBrowse(cfg, { table: { name: 'customers' }, filters: [{ column: 'name', op: 'eq', value: "x'; DROP TABLE customers; --" }] })
    expect(evil.ok).toBe(true)
    expect(evil.rows).toHaveLength(0)
    expect((await svc.dbCount(cfg, { table: { name: 'customers' } })).count).toBe(231)
  })

  it('reads a column whose name needs quoting, and a table in another schema', async () => {
    const r = await svc.dbBrowse(cfg, { table: { name: 'customers' }, filters: [{ column: 'odd "name"', op: 'null' }], limit: 1 })
    expect(r.ok).toBe(true)
    expect((await svc.dbBrowse(cfg, { table: { schema: 'audit', name: 'log' } })).rows.map((x) => x[1])).toEqual(['hello', 'world'])
  })

  it('says what is wrong with a value of the wrong type, rather than failing quietly', async () => {
    const r = await svc.dbBrowse(cfg, { table: { name: 'customers' }, filters: [{ column: 'id', op: 'eq', value: 'abc' }] })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/invalid input syntax for type integer/)
  })

  it('saves a batch of edits in one transaction, by key', async () => {
    const r = await svc.dbApplyChanges(cfg, { name: 'pairs' }, [
      { type: 'update', key: { a: 1, b: 2 }, set: { v: 'B' } },
      { type: 'delete', key: { a: 2, b: 1 } },
      { type: 'insert', values: { a: '3', b: '3', v: null } }
    ])
    expect(r).toMatchObject({ ok: true, applied: 3 })
    expect(r.statements?.[0]).toBe(`UPDATE "public"."pairs" SET "v" = 'B' WHERE "a" = 1 AND "b" = 2`)
    const rows = (await svc.dbBrowse(cfg, { table: { name: 'pairs' } })).rows
    expect(rows).toEqual([
      [1, 1, 'a'],
      [1, 2, 'B'],
      [3, 3, null]
    ])
  })

  it('undoes the whole batch when one change finds no row', async () => {
    const r = await svc.dbApplyChanges(cfg, { name: 'pairs' }, [
      { type: 'update', key: { a: 1, b: 1 }, set: { v: 'changed' } },
      { type: 'delete', key: { a: 9, b: 9 } }
    ])
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Change 2 of 2 was not saved, and neither were the others: it matched no row/)
    const row = (await svc.dbBrowse(cfg, { table: { name: 'pairs' }, filters: [{ column: 'a', op: 'eq', value: '1' }, { column: 'b', op: 'eq', value: '1' }] })).rows[0]
    expect(row[2]).toBe('a')
  })

  it('undoes the batch when the server refuses a change, and says which', async () => {
    const r = await svc.dbApplyChanges(cfg, { name: 'customers' }, [
      { type: 'update', key: { id: 1 }, set: { name: 'Renamed' } },
      { type: 'update', key: { id: 2 }, set: { name: null } }
    ])
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Change 2 of 2 failed, so none were saved: .*null value/)
    expect((await svc.dbBrowse(cfg, { table: { name: 'customers' }, limit: 1 })).rows[0][1]).toBe('Customer 1')
  })

  it('will not edit a view or a table without a key', async () => {
    expect((await svc.dbApplyChanges(cfg, { name: 'active_customers' }, [{ type: 'delete', key: { id: 1 } }])).error).toMatch(/view/)
    expect((await svc.dbApplyChanges(cfg, { name: 'nokey' }, [{ type: 'insert', values: { x: '1' } }])).error).toMatch(/no primary key/)
  })
})
