import { describe, expect, it } from 'vitest'
import {
  MAX_PAGE_SIZE,
  buildBrowse,
  buildCount,
  buildRowChanges,
  clampPage,
  editBlocker,
  mongoDisplay,
  mongoFilter,
  mongoValue,
  objectLabel,
  parseObjectName,
  qualifiedName,
  quoteIdent,
  toCsv,
  toJsonRows,
  type DbColumn
} from '../src/shared/dbBrowse'

const col = (name: string, type = 'text', extra: Partial<DbColumn> = {}): DbColumn => ({
  name,
  type,
  nullable: true,
  pk: false,
  ...extra
})

const COLS: DbColumn[] = [col('id', 'integer', { pk: true, nullable: false }), col('name'), col('email'), col('photo', 'bytea')]

describe('names are identifiers, whatever they hold', () => {
  it('quotes each engine its own way, doubling the closing quote', () => {
    expect(quoteIdent('postgres', 'a"b')).toBe('"a""b"')
    expect(quoteIdent('mysql', 'a`b')).toBe('`a``b`')
    expect(quoteIdent('clickhouse', 'a`b')).toBe('`a``b`')
    expect(quoteIdent('mssql', 'a]b')).toBe('[a]]b]')
  })

  it('refuses a NUL, which no engine can quote', () => {
    expect(() => quoteIdent('postgres', 'a\0b')).toThrow(/NUL/)
  })

  it('qualifies with the schema when there is one', () => {
    expect(qualifiedName('postgres', { schema: 'audit', name: 'log' })).toBe('"audit"."log"')
    expect(qualifiedName('mysql', { name: 'orders' })).toBe('`orders`')
  })

  it('labels a table by name, and by schema.name outside the default schema', () => {
    expect(objectLabel({ name: 'orders' })).toBe('orders')
    expect(objectLabel({ schema: 'audit', name: 'log' })).toBe('audit.log')
    expect(objectLabel({ schema: 'public', name: 'orders' }, 'postgres')).toBe('orders')
    expect(objectLabel({ schema: 'dbo', name: 'orders' }, 'mssql')).toBe('orders')
    expect(objectLabel({ schema: 'dbo', name: 'orders' }, 'postgres')).toBe('dbo.orders')
  })

  it('reads schema.table, as an agent writes it', () => {
    expect(parseObjectName('audit.log')).toEqual({ schema: 'audit', name: 'log' })
    expect(parseObjectName(' orders ')).toEqual({ name: 'orders' })
    expect(parseObjectName('.x')).toEqual({ name: '.x' })
  })
})

describe('a page of a table', () => {
  it('asks for one row more than the page, to know there is a next one, ordered by the key', () => {
    const st = buildBrowse('postgres', { table: { schema: 'public', name: 'customers' }, limit: 100 }, COLS)
    expect(st.sql).toBe('SELECT * FROM "public"."customers" ORDER BY "id" ASC LIMIT 101')
    expect(st.params).toEqual([])
  })

  it('pages with OFFSET, and SQL Server with OFFSET … FETCH, which needs an ORDER BY even without a key', () => {
    expect(buildBrowse('mysql', { table: { name: 't' }, offset: 200, limit: 50 }, COLS).sql).toBe(
      'SELECT * FROM `t` ORDER BY `id` ASC LIMIT 51 OFFSET 200'
    )
    expect(buildBrowse('mssql', { table: { schema: 'dbo', name: 't' }, offset: 50, limit: 50 }, [col('x')]).sql).toBe(
      'SELECT * FROM [dbo].[t] ORDER BY (SELECT NULL) OFFSET 50 ROWS FETCH NEXT 51 ROWS ONLY'
    )
  })

  it('sorts by the chosen column first and the key after, so paging stays stable', () => {
    const st = buildBrowse('postgres', { table: { name: 't' }, sort: { column: 'name', dir: 'desc' } }, COLS)
    expect(st.sql).toContain('ORDER BY "name" DESC, "id" ASC')
  })

  it('binds every value as a parameter, never as text in the statement', () => {
    const evil = "x'; DROP TABLE customers; --"
    for (const kind of ['postgres', 'mysql', 'mssql', 'clickhouse'] as const) {
      const st = buildBrowse(kind, { table: { name: 't' }, filters: [{ column: 'name', op: 'eq', value: evil }] }, COLS)
      expect(st.sql, kind).not.toContain('DROP')
      expect(st.params, kind).toEqual([evil])
      // The display copy writes it as a quoted literal, quote doubled.
      expect(st.display, kind).toContain("'x''; DROP TABLE customers; --'")
    }
  })

  it('uses each engine’s placeholder', () => {
    const f = { table: { name: 't' }, filters: [{ column: 'id', op: 'gt' as const, value: '5' }, { column: 'name', op: 'eq' as const, value: 'a' }] }
    expect(buildBrowse('postgres', f, COLS).sql).toContain('"id" > $1 AND "name" = $2')
    expect(buildBrowse('mysql', f, COLS).sql).toContain('`id` > ? AND `name` = ?')
    expect(buildBrowse('mssql', f, COLS).sql).toContain('[id] > @p0 AND [name] = @p1')
    const ch = buildBrowse('clickhouse', f, [col('id', 'Nullable(UInt64)', { pk: true }), col('name', 'LowCardinality(String)')])
    // Typed from the column, without LowCardinality, which a value cannot be.
    expect(ch.sql).toContain('`id` > {p0:Nullable(UInt64)} AND `name` = {p1:String}')
    expect(ch.display).toContain("`id` > '5' AND `name` = 'a'")
  })

  it('keeps NULLs when filtering a value out, as a person filtering means', () => {
    const st = buildBrowse('postgres', { table: { name: 't' }, filters: [{ column: 'name', op: 'ne', value: 'a' }] }, COLS)
    expect(st.sql).toContain('("name" IS NULL OR "name" <> $1)')
  })

  it('finds text case-insensitively, with % and _ in it meaning themselves', () => {
    const pg = buildBrowse('postgres', { table: { name: 't' }, filters: [{ column: 'name', op: 'contains', value: '100%_x' }] }, COLS)
    expect(pg.sql).toContain('CAST("name" AS TEXT) ILIKE $1')
    expect(pg.params).toEqual(['%100\\%\\_x%'])
    const ms = buildBrowse('mssql', { table: { name: 't' }, filters: [{ column: 'name', op: 'starts', value: '[a]' }] }, COLS)
    expect(ms.sql).toContain("LOWER(CAST([name] AS NVARCHAR(MAX))) LIKE LOWER(@p0) ESCAPE '\\'")
    expect(ms.params).toEqual(['\\[a]%'])
    const my = buildBrowse('mysql', { table: { name: 't' }, filters: [{ column: 'name', op: 'ends', value: 'z' }] }, COLS)
    expect(my.params).toEqual(['%z'])
  })

  it('searches every column a cast can turn into text, and skips bytes', () => {
    const st = buildBrowse('postgres', { table: { name: 't' }, search: 'ann' }, COLS)
    expect(st.sql).toContain('"name"')
    expect(st.sql).not.toContain('"photo"')
    expect(st.sql).toMatch(/WHERE \(.* OR .*\)/)
    expect(st.params.every((p) => p === '%ann%')).toBe(true)
  })

  it('refuses a column the table does not have, and an operator it does not know', () => {
    expect(() => buildBrowse('postgres', { table: { name: 't' }, sort: { column: 'nope', dir: 'asc' } }, COLS)).toThrow(/no column "nope"/)
    expect(() =>
      buildBrowse('postgres', { table: { name: 't' }, filters: [{ column: 'name', op: 'like' as never, value: 'x' }] }, COLS)
    ).toThrow(/Unknown filter/)
    expect(() => buildBrowse('postgres', { table: { name: 't' }, filters: [{ column: 'name', op: 'eq' }] }, COLS)).toThrow(/needs a value/)
  })

  it('takes IS NULL and IS NOT NULL without a value', () => {
    const st = buildBrowse('postgres', { table: { name: 't' }, filters: [{ column: 'email', op: 'null' }, { column: 'name', op: 'not_null' }] }, COLS)
    expect(st.sql).toContain('"email" IS NULL AND "name" IS NOT NULL')
  })

  it('keeps a page between 1 row and the maximum', () => {
    expect(clampPage({ limit: 0 })).toEqual({ offset: 0, limit: 100 })
    expect(clampPage({ limit: 1e9, offset: -5 })).toEqual({ offset: 0, limit: MAX_PAGE_SIZE })
    expect(clampPage({ limit: 25.7, offset: 10.2 })).toEqual({ offset: 10, limit: 25 })
  })

  it('counts with the same filters', () => {
    const st = buildCount('postgres', { table: { name: 't' }, filters: [{ column: 'id', op: 'lte', value: '3' }] }, COLS)
    expect(st.sql).toBe('SELECT COUNT(*) AS "count" FROM "t" WHERE "id" <= $1')
    expect(st.display).toBe(`SELECT COUNT(*) AS "count" FROM "t" WHERE "id" <= '3'`)
  })

  it('writes a MySQL value into display without touching a ? inside a quoted name', () => {
    const st = buildBrowse('mysql', { table: { name: 'what?' }, filters: [{ column: 'name', op: 'eq', value: 'a' }] }, COLS)
    expect(st.display).toContain('FROM `what?` WHERE `name` = \'a\'')
  })
})

describe('editing rows', () => {
  const T = { schema: 'public', name: 'customers' }

  it('changes one row, picked out by its whole primary key', () => {
    const cols = [col('a', 'int', { pk: true }), col('b', 'int', { pk: true }), col('v')]
    const [st] = buildRowChanges('postgres', T, cols, [{ type: 'update', key: { a: 1, b: 2 }, set: { v: 'x', b: null } }])
    expect(st.sql).toBe('UPDATE "public"."customers" SET "v" = $1, "b" = $2 WHERE "a" = $3 AND "b" = $4')
    expect(st.params).toEqual(['x', null, 1, 2])
    expect(st.display).toBe(`UPDATE "public"."customers" SET "v" = 'x', "b" = NULL WHERE "a" = 1 AND "b" = 2`)
  })

  it('deletes by key, and inserts only the columns given', () => {
    const [del, ins, empty] = buildRowChanges('mssql', { schema: 'dbo', name: 't' }, COLS, [
      { type: 'delete', key: { id: 7 } },
      { type: 'insert', values: { name: 'Ann', email: null } },
      { type: 'insert', values: {} }
    ])
    expect(del.sql).toBe('DELETE FROM [dbo].[t] WHERE [id] = @p0')
    expect(ins.sql).toBe('INSERT INTO [dbo].[t] ([name], [email]) VALUES (@p0, @p1)')
    expect(ins.params).toEqual(['Ann', null])
    expect(empty.sql).toBe('INSERT INTO [dbo].[t] DEFAULT VALUES')
    expect(buildRowChanges('mysql', { name: 't' }, COLS, [{ type: 'insert', values: {} }])[0].sql).toBe('INSERT INTO `t` () VALUES ()')
  })

  it('refuses without a key, with part of a key, with a key it cannot match exactly, or with nothing to set', () => {
    expect(() => buildRowChanges('postgres', T, [col('x')], [{ type: 'delete', key: { x: 1 } }])).toThrow(/no primary key/)
    expect(() => buildRowChanges('postgres', T, COLS, [{ type: 'delete', key: {} }])).toThrow(/"id" is missing/)
    expect(() => buildRowChanges('postgres', T, COLS, [{ type: 'delete', key: { id: { a: 1 } } }])).toThrow(/cannot be matched exactly/)
    expect(() => buildRowChanges('postgres', T, COLS, [{ type: 'update', key: { id: 1 }, set: {} }])).toThrow(/Nothing to change/)
    expect(() => buildRowChanges('postgres', T, COLS, [{ type: 'update', key: { id: 1 }, set: { nope: 'x' } }])).toThrow(/no column/)
  })

  it('does not edit ClickHouse or MongoDB rows, views, or tables without a key', () => {
    expect(() => buildRowChanges('clickhouse', T, COLS, [{ type: 'delete', key: { id: 1 } }])).toThrow(/not edited here/)
    expect(editBlocker('clickhouse', { columns: COLS })).toBe('engine')
    expect(editBlocker('mongodb', { columns: COLS })).toBe('engine')
    expect(editBlocker('postgres', { kind: 'view', columns: COLS })).toBe('view')
    expect(editBlocker('postgres', { kind: 'table', columns: [col('x')] })).toBe('no-key')
    expect(editBlocker('mysql', { kind: 'table', columns: COLS })).toBeNull()
  })
})

describe('MongoDB filters', () => {
  it('matches a typed value as text and as the number or ObjectId it spells', () => {
    expect(mongoValue('42')).toEqual({ text: '42', number: 42 })
    expect(mongoValue('65a1b2c3d4e5f60718293a4b')).toEqual({ text: '65a1b2c3d4e5f60718293a4b', objectId: '65a1b2c3d4e5f60718293a4b' })
    expect(mongoValue('true')).toEqual({ text: 'true', boolean: true })
    expect(mongoValue('12abc')).toEqual({ text: '12abc' })
  })

  it('builds a query document, with regexes escaped and case-insensitive', () => {
    expect(mongoFilter([])).toEqual({})
    expect(mongoFilter([{ column: 'name', op: 'contains', value: 'a.b' }])).toEqual({ name: { $regex: 'a\\.b', $options: 'i' } })
    expect(mongoFilter([{ column: 'n', op: 'gt', value: '5' }, { column: 'x', op: 'null' }])).toEqual({
      $and: [{ n: { $gt: 5 } }, { x: null }]
    })
    expect(mongoFilter([{ column: '_id', op: 'eq', value: '1' }])).toEqual({ _id: { $in: { $$v: { text: '1', number: 1 } } } })
    expect(mongoFilter([], 'ann', ['name', 'email'])).toEqual({
      $or: [{ name: { $regex: 'ann', $options: 'i' } }, { email: { $regex: 'ann', $options: 'i' } }]
    })
  })

  it('shows the find as a person would type it in the Query tab', () => {
    const f = mongoFilter([{ column: '_id', op: 'eq', value: '65a1b2c3d4e5f60718293a4b' }])
    expect(JSON.parse(mongoDisplay('users', f, { name: 1 }, 20, 10))).toEqual({
      find: 'users',
      filter: { _id: { $in: ['65a1b2c3d4e5f60718293a4b', { $oid: '65a1b2c3d4e5f60718293a4b' }] } },
      sort: { name: 1 },
      skip: 20,
      limit: 10
    })
  })
})

describe('export', () => {
  it('writes CSV with quoting where a field needs it', () => {
    const csv = toCsv(['a', 'b,c'], [[1, 'x"y'], [null, ' lead'], ['multi\nline', undefined]], String)
    expect(csv).toBe('a,"b,c"\r\n1,"x""y"\r\n," lead"\r\n"multi\nline",\r\n')
  })

  it('writes JSON objects keyed by column', () => {
    expect(JSON.parse(toJsonRows(['id', 'n'], [[1, 'a'], [2, undefined]], (v) => v))).toEqual([
      { id: 1, n: 'a' },
      { id: 2, n: null }
    ])
  })
})
