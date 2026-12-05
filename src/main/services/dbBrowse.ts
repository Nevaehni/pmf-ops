// The Data and Structure views, and the agent tools that browse tables: list
// a database's tables, describe one, read a page of it, count it, and write a
// batch of row edits.
//
// The statements are built in shared/dbBrowse.ts, with every value bound as a
// parameter; this file only runs them, one engine at a time.
//
// Reads use the connection the editor and shell share (ensure()). Edits do not:
// they open a connection of their own (openTransient()), because a BEGIN on the
// shared one would commit, or roll back, a transaction the person has open in
// the editor.

import type { DbConnectConfig } from '../../shared/db'
import {
  DEFAULT_SCHEMA,
  buildBrowse,
  buildCount,
  buildRowChanges,
  editBlocker,
  isSqlKind,
  mongoDisplay,
  mongoFilter,
  type ApplyResult,
  type BrowseRequest,
  type BrowseResult,
  type BuiltStatement,
  type CountResult,
  type DbColumn,
  type DbObject,
  type DbObjectRef,
  type DbTableInfo,
  type MongoValue,
  type RowChange,
  type SqlKind,
  clampPage
} from '../../shared/dbBrowse'
import { ensure, mongoDbName, openTransient, type Conn } from './db'

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

const lower = (row: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v]))

/** One statement with bound parameters, as rows of objects keyed by lowercased column name. */
async function rowsOf(kind: SqlKind, client: any, sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
  if (kind === 'postgres') return ((await client.query(sql, params)).rows as Record<string, unknown>[]).map(lower)
  if (kind === 'mysql') return ((await client.query(sql, params))[0] as Record<string, unknown>[]).map(lower)
  if (kind === 'mssql') {
    const req = client.request()
    params.forEach((p, i) => req.input(`p${i}`, typeof p === 'bigint' ? p.toString() : p))
    return ((await req.query(sql)).recordset as Record<string, unknown>[]).map(lower)
  }
  const res = await client.query({ query: sql, format: 'JSONEachRow', query_params: chParams(params) })
  return ((await res.json()) as Record<string, unknown>[]).map(lower)
}

function chParams(params: unknown[]): Record<string, unknown> {
  return Object.fromEntries(params.map((p, i) => [`p${i}`, p instanceof Date ? p.toISOString() : p]))
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v))
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 't' || v === 'YES' || v === 'yes'

// ---------------------------------------------------------------- objects

/** Every table and view the connection can see, in its current database. */
export async function listObjects(cfg: DbConnectConfig, conn: Conn): Promise<DbObject[]> {
  const kind = cfg.kind
  const c = conn.client
  if (kind === 'postgres') {
    // Partitions are left out: their parent is the table a person browses.
    const rows = await rowsOf(
      kind,
      c,
      `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p','v','m','f')
          AND n.nspname NOT IN ('pg_catalog','information_schema')
          AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
          AND NOT COALESCE((to_jsonb(c) ->> 'relispartition')::boolean, false)
        ORDER BY n.nspname <> 'public', n.nspname, c.relname`
    )
    return rows.map((r) => ({ schema: str(r.schema), name: str(r.name), kind: ['v', 'm'].includes(str(r.kind)) ? 'view' : 'table' }))
  }
  if (kind === 'mysql') {
    const rows = await rowsOf(
      kind,
      c,
      'SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME'
    )
    return rows.map((r) => ({ name: str(r.name), kind: /VIEW/i.test(str(r.type)) ? 'view' : 'table' }))
  }
  if (kind === 'mssql') {
    const rows = await rowsOf(
      kind,
      c,
      `SELECT s.name AS [schema], o.name AS name, o.type AS type
         FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id
        WHERE o.type IN ('U','V') AND o.is_ms_shipped = 0
        ORDER BY CASE WHEN s.name = 'dbo' THEN 0 ELSE 1 END, s.name, o.name`
    )
    return rows.map((r) => ({ schema: str(r.schema), name: str(r.name), kind: str(r.type).trim() === 'V' ? 'view' : 'table' }))
  }
  if (kind === 'clickhouse') {
    const rows = await rowsOf(kind, c, 'SELECT name, engine FROM system.tables WHERE database = currentDatabase() ORDER BY name')
    return rows.map((r) => ({ name: str(r.name), kind: /View$/.test(str(r.engine)) ? 'view' : 'table' }))
  }
  if (kind === 'mongodb') {
    const list = await c.db(mongoDbName(cfg)).listCollections({}, { nameOnly: false }).toArray()
    return (list as { name: string; type?: string }[])
      .filter((x) => !x.name.startsWith('system.'))
      .map((x): DbObject => ({ name: x.name, kind: x.type === 'view' ? 'view' : 'table' }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
  return []
}

export async function dbObjects(cfg: DbConnectConfig, allowPrompt = false): Promise<{ ok: boolean; error?: string; objects?: DbObject[] }> {
  try {
    return { ok: true, objects: await listObjects(cfg, await ensure(cfg, allowPrompt)) }
  } catch (err) {
    return { ok: false, error: msg(err) }
  }
}

// ---------------------------------------------------------------- describe

/** A SQL Server type as it is written: nvarchar(50), decimal(10,2), varchar(max). */
function mssqlType(r: Record<string, unknown>): string {
  const t = str(r.type)
  const len = Number(r.max_length)
  if (/^(n?varchar|n?char|varbinary|binary)$/i.test(t)) {
    if (len === -1) return `${t}(max)`
    return `${t}(${/^n/i.test(t) ? len / 2 : len})`
  }
  if (/^(decimal|numeric)$/i.test(t)) return `${t}(${r.precision},${r.scale})`
  return t
}

function withDefaultSchema(kind: SqlKind, ref: DbObjectRef): DbObjectRef {
  const def = DEFAULT_SCHEMA[kind]
  return ref.schema || !def ? ref : { ...ref, schema: def }
}

async function describeSql(kind: SqlKind, c: any, input: DbObjectRef): Promise<DbTableInfo> {
  const ref = withDefaultSchema(kind, input)
  let columns: DbColumn[] = []
  let view = false
  let estimate: number | undefined
  if (kind === 'postgres') {
    const rel = await rowsOf(
      kind,
      c,
      `SELECT c.oid::bigint AS oid, c.relkind AS kind, c.reltuples AS estimate
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [ref.schema, ref.name]
    )
    if (!rel.length) return { ok: false, error: `There is no table "${ref.schema}.${ref.name}".`, columns: [] }
    const oid = str(rel[0].oid)
    view = ['v', 'm'].includes(str(rel[0].kind))
    const est = Number(rel[0].estimate)
    if (Number.isFinite(est) && est >= 0) estimate = Math.round(est)
    const cols = await rowsOf(
      kind,
      c,
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
              pg_get_expr(d.adbin, d.adrelid) AS def,
              EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY(i.indkey)) AS pk
         FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = $1::bigint::oid AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [oid]
    )
    // Identity and generated columns from information_schema, which has
    // both columns on every version; pg_attribute grew them in 10 and 12.
    const made = await rowsOf(
      kind,
      c,
      `SELECT column_name AS name, is_identity AS identity, is_generated AS gen
         FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`,
      [ref.schema, ref.name]
    )
    const fks = await rowsOf(
      kind,
      c,
      `SELECT a.attname AS col, rn.nspname AS ref_schema, rc.relname AS ref_table, ra.attname AS ref_col
         FROM pg_constraint con
         JOIN pg_class rc ON rc.oid = con.confrelid JOIN pg_namespace rn ON rn.oid = rc.relnamespace
         JOIN LATERAL unnest(con.conkey, con.confkey) AS k(attnum, refnum) ON true
         JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
         JOIN pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = k.refnum
        WHERE con.contype = 'f' AND con.conrelid = $1::bigint::oid`,
      [oid]
    )
    columns = cols.map((r) => {
      const fk = fks.find((f) => f.col === r.name)
      const m = made.find((x) => x.name === r.name)
      const def = r.def === null || r.def === undefined ? null : str(r.def)
      return {
        name: str(r.name),
        type: str(r.type),
        nullable: bool(r.nullable),
        defaultValue: def,
        pk: bool(r.pk),
        generated: str(m?.identity) === 'YES' || (str(m?.gen) !== '' && str(m?.gen) !== 'NEVER') || /^nextval\(/i.test(def ?? ''),
        references: fk ? { schema: str(fk.ref_schema), table: str(fk.ref_table), column: str(fk.ref_col) } : undefined
      }
    })
  } else if (kind === 'mysql') {
    const db = ref.schema ?? null
    const t = await rowsOf(
      kind,
      c,
      'SELECT TABLE_TYPE AS type, TABLE_ROWS AS estimate FROM information_schema.TABLES WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ?',
      [db, ref.name]
    )
    if (!t.length) return { ok: false, error: `There is no table "${ref.name}".`, columns: [] }
    view = /VIEW/i.test(str(t[0].type))
    if (t[0].estimate !== null && t[0].estimate !== undefined) estimate = Number(t[0].estimate)
    const cols = await rowsOf(
      kind,
      c,
      `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def,
              COLUMN_KEY AS ckey, EXTRA AS extra
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ?
        ORDER BY ORDINAL_POSITION`,
      [db, ref.name]
    )
    const fks = await rowsOf(
      kind,
      c,
      `SELECT COLUMN_NAME AS col, REFERENCED_TABLE_SCHEMA AS ref_schema, REFERENCED_TABLE_NAME AS ref_table,
              REFERENCED_COLUMN_NAME AS ref_col, (REFERENCED_TABLE_SCHEMA = DATABASE()) AS same_db
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
      [db, ref.name]
    )
    columns = cols.map((r) => {
      const fk = fks.find((f) => f.col === r.name)
      return {
        name: str(r.name),
        type: str(r.type),
        nullable: str(r.nullable) === 'YES',
        defaultValue: r.def === null || r.def === undefined ? null : str(r.def),
        pk: str(r.ckey) === 'PRI',
        generated: /auto_increment|generated/i.test(str(r.extra)),
        references: fk
          ? { schema: bool(fk.same_db) ? undefined : str(fk.ref_schema), table: str(fk.ref_table), column: str(fk.ref_col) }
          : undefined
      }
    })
  } else if (kind === 'mssql') {
    const qualified = `[${ref.schema!.replace(/]/g, ']]')}].[${ref.name.replace(/]/g, ']]')}]`
    const t = await rowsOf(kind, c, 'SELECT type FROM sys.objects WHERE object_id = OBJECT_ID(@p0)', [qualified])
    if (!t.length) return { ok: false, error: `There is no table "${ref.schema}.${ref.name}".`, columns: [] }
    view = str(t[0].type).trim() === 'V'
    const cols = await rowsOf(
      kind,
      c,
      `SELECT c.name AS name, TYPE_NAME(c.user_type_id) AS type, c.max_length, c.precision, c.scale,
              c.is_nullable AS nullable, c.is_identity AS is_identity, c.is_computed AS is_computed,
              OBJECT_DEFINITION(c.default_object_id) AS def,
              CAST(CASE WHEN EXISTS (SELECT 1 FROM sys.index_columns ic JOIN sys.indexes i
                     ON i.object_id = ic.object_id AND i.index_id = ic.index_id
                  WHERE i.is_primary_key = 1 AND ic.object_id = c.object_id AND ic.column_id = c.column_id)
                THEN 1 ELSE 0 END AS bit) AS pk
         FROM sys.columns c WHERE c.object_id = OBJECT_ID(@p0) ORDER BY c.column_id`,
      [qualified]
    )
    const fks = await rowsOf(
      kind,
      c,
      `SELECT pc.name AS col, rs.name AS ref_schema, rt.name AS ref_table, rc.name AS ref_col
         FROM sys.foreign_key_columns f
         JOIN sys.columns pc ON pc.object_id = f.parent_object_id AND pc.column_id = f.parent_column_id
         JOIN sys.objects rt ON rt.object_id = f.referenced_object_id JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
         JOIN sys.columns rc ON rc.object_id = f.referenced_object_id AND rc.column_id = f.referenced_column_id
        WHERE f.parent_object_id = OBJECT_ID(@p0)`,
      [qualified]
    )
    try {
      const est = await rowsOf(
        kind,
        c,
        'SELECT SUM(row_count) AS n FROM sys.dm_db_partition_stats WHERE object_id = OBJECT_ID(@p0) AND index_id IN (0,1)',
        [qualified]
      )
      if (est[0]?.n !== null && est[0]?.n !== undefined) estimate = Number(est[0].n)
    } catch {
      // Needs VIEW DATABASE STATE, which a reader often lacks. An estimate is a nicety.
    }
    columns = cols.map((r) => {
      const fk = fks.find((f) => f.col === r.name)
      return {
        name: str(r.name),
        type: mssqlType(r),
        nullable: bool(r.nullable),
        defaultValue: r.def === null || r.def === undefined ? null : str(r.def),
        pk: bool(r.pk),
        generated: bool(r.is_identity) || bool(r.is_computed),
        references: fk ? { schema: str(fk.ref_schema), table: str(fk.ref_table), column: str(fk.ref_col) } : undefined
      }
    })
  } else {
    const db = ref.schema
    const where = db ? 'database = {p0:String} AND name = {p1:String}' : 'database = currentDatabase() AND name = {p0:String}'
    const t = await rowsOf(kind, c, `SELECT engine, total_rows FROM system.tables WHERE ${where}`, db ? [db, ref.name] : [ref.name])
    if (!t.length) return { ok: false, error: `There is no table "${ref.name}".`, columns: [] }
    view = /View$/.test(str(t[0].engine))
    if (t[0].total_rows !== null && t[0].total_rows !== undefined) estimate = Number(t[0].total_rows)
    const cols = await rowsOf(
      kind,
      c,
      `SELECT name, type, default_kind, default_expression, is_in_primary_key FROM system.columns
        WHERE ${where.replace('name =', 'table =')} ORDER BY position`,
      db ? [db, ref.name] : [ref.name]
    )
    columns = cols.map((r) => ({
      name: str(r.name),
      type: str(r.type),
      nullable: /^Nullable\(/.test(str(r.type)),
      defaultValue: str(r.default_kind) ? `${str(r.default_kind)} ${str(r.default_expression)}` : null,
      pk: bool(r.is_in_primary_key),
      generated: /^(MATERIALIZED|ALIAS)$/.test(str(r.default_kind))
    }))
  }
  return { ok: true, table: ref, kind: view ? 'view' : 'table', columns, rowEstimate: estimate }
}

/** A BSON value as something a grid can show and IPC can carry. */
export function plainBson(v: unknown): unknown {
  if (v === null || v === undefined || typeof v !== 'object') return v
  if (v instanceof Date) return v
  if (v instanceof Uint8Array) return v
  const type = (v as { _bsontype?: string })._bsontype
  if (type) {
    if (type === 'ObjectId' || type === 'ObjectID') return (v as { toHexString(): string }).toHexString()
    if (type === 'Decimal128' || type === 'Long' || type === 'Int32' || type === 'Double') return (v as { toString(): string }).toString()
    if (type === 'Binary') return (v as { buffer: Uint8Array }).buffer
    return String(v)
  }
  if (Array.isArray(v)) return v.map(plainBson)
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, plainBson(x)]))
}

function bsonTypeName(v: unknown): string {
  if (v === null) return 'null'
  if (v instanceof Date) return 'date'
  if (Array.isArray(v)) return 'array'
  const t = (v as { _bsontype?: string } | undefined)?._bsontype
  if (t) return t === 'ObjectID' ? 'objectId' : t.charAt(0).toLowerCase() + t.slice(1)
  return typeof v === 'object' ? 'object' : typeof v
}

async function describeMongo(cfg: DbConnectConfig, c: any, ref: DbObjectRef): Promise<DbTableInfo> {
  const coll = c.db(mongoDbName(cfg)).collection(ref.name)
  // A sample, because a collection has no schema to read: the fields a
  // hundred documents have, in the order they were first seen.
  const docs = (await coll.aggregate([{ $sample: { size: 100 } }]).toArray()) as Record<string, unknown>[]
  const seen = new Map<string, { types: Set<string>; count: number }>()
  for (const d of docs) {
    for (const [k, v] of Object.entries(d)) {
      const s = seen.get(k) ?? { types: new Set<string>(), count: 0 }
      s.types.add(bsonTypeName(v))
      s.count++
      seen.set(k, s)
    }
  }
  if (!seen.has('_id')) seen.set('_id', { types: new Set(['objectId']), count: docs.length })
  const names = ['_id', ...[...seen.keys()].filter((k) => k !== '_id')]
  let estimate: number | undefined
  try {
    estimate = await coll.estimatedDocumentCount()
  } catch {
    /* a view has no estimate */
  }
  return {
    ok: true,
    table: ref,
    kind: 'table',
    rowEstimate: estimate,
    columns: names.map((n) => {
      const s = seen.get(n)!
      return { name: n, type: [...s.types].join(' | '), nullable: s.count < docs.length || s.types.has('null'), pk: n === '_id' }
    })
  }
}

// Described once per table for a short while: paging through a table asks for
// its columns on every page, and they do not change between two clicks.
const describeCache = new Map<string, { at: number; info: DbTableInfo }>()
const DESCRIBE_TTL_MS = 30_000

const cacheKey = (cfg: DbConnectConfig, ref: DbObjectRef): string =>
  JSON.stringify([cfg.id, cfg.rev ?? 0, cfg.database ?? '', ref.schema ?? '', ref.name])

export async function dbDescribe(cfg: DbConnectConfig, ref: DbObjectRef, allowPrompt = false, fresh = true): Promise<DbTableInfo> {
  try {
    if (!ref?.name) return { ok: false, error: 'Name the table to describe.', columns: [] }
    const key = cacheKey(cfg, ref)
    const hit = describeCache.get(key)
    if (!fresh && hit && Date.now() - hit.at < DESCRIBE_TTL_MS) return hit.info
    const conn = await ensure(cfg, allowPrompt)
    let info: DbTableInfo
    if (isSqlKind(cfg.kind)) info = await describeSql(cfg.kind, conn.client, ref)
    else if (cfg.kind === 'mongodb') info = await describeMongo(cfg, conn.client, ref)
    else return { ok: false, error: 'Redis keeps keys, not tables.', columns: [] }
    if (info.ok) describeCache.set(key, { at: Date.now(), info })
    return info
  } catch (err) {
    return { ok: false, error: msg(err), columns: [] }
  }
}

// ---------------------------------------------------------------- browse

async function runRows(kind: SqlKind, c: any, st: BuiltStatement): Promise<{ columns: string[]; rows: unknown[][] }> {
  if (kind === 'postgres') {
    const res = await c.query({ text: st.sql, values: st.params, rowMode: 'array' })
    return { columns: (res.fields ?? []).map((f: { name: string }) => f.name), rows: res.rows ?? [] }
  }
  if (kind === 'mysql') {
    const [rows, fields] = await c.query({ sql: st.sql, rowsAsArray: true }, st.params)
    return { columns: ((fields ?? []) as { name: string }[]).map((f) => f.name), rows: rows as unknown[][] }
  }
  if (kind === 'mssql') {
    const req = c.request()
    st.params.forEach((p, i) => req.input(`p${i}`, typeof p === 'bigint' ? p.toString() : p))
    const res = await req.query(st.sql)
    const rec = res.recordset ?? []
    const columns = Object.keys(rec.columns ?? {})
    return { columns, rows: rec.map((r: Record<string, unknown>) => columns.map((k) => r[k])) }
  }
  const res = await c.query({ query: st.sql, format: 'JSONCompactEachRowWithNames', query_params: chParams(st.params) })
  const all = (await res.json()) as unknown[][]
  return { columns: (all[0] ?? []) as string[], rows: all.slice(1) }
}

/** Swap each value marker mongoFilter wrote for what it matches: the text, and the number, ObjectId or boolean it spells. */
async function mongoResolve(filter: unknown): Promise<unknown> {
  const { ObjectId } = await import('mongodb')
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('$$v' in v) {
        const m = (v as { $$v: MongoValue }).$$v
        const alts: unknown[] = [m.text]
        if (m.number !== undefined) alts.push(m.number)
        if (m.objectId) alts.push(new ObjectId(m.objectId))
        if (m.boolean !== undefined) alts.push(m.boolean)
        return alts
      }
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    }
    return v
  }
  return walk(filter)
}

export async function dbBrowse(cfg: DbConnectConfig, req: BrowseRequest, allowPrompt = false): Promise<BrowseResult> {
  const started = Date.now()
  try {
    const info = await dbDescribe(cfg, req.table, allowPrompt, false)
    if (!info.ok) return { ok: false, error: info.error, columns: [], rows: [], hasMore: false }
    const table = info.table ?? req.table
    const { offset, limit } = clampPage(req)
    const conn = await ensure(cfg, allowPrompt)
    if (cfg.kind === 'mongodb') {
      const fields = info.columns.map((c) => c.name)
      const filter = mongoFilter(req.filters, req.search, fields)
      for (const f of req.filters ?? []) {
        if (!fields.includes(f.column) && !f.column.includes('.')) {
          // A field none of the sampled documents had is still a fair thing
          // to ask about: a sample is not a schema.
          fields.push(f.column)
        }
      }
      const sort: Record<string, 1 | -1> = {}
      if (req.sort) sort[req.sort.column] = req.sort.dir === 'desc' ? -1 : 1
      if (!('_id' in sort)) sort._id = 1
      const docs = (await conn.client
        .db(mongoDbName(cfg))
        .collection(table.name)
        .find(await mongoResolve(filter))
        .sort(sort)
        .skip(offset)
        .limit(limit + 1)
        .toArray()) as Record<string, unknown>[]
      const more = docs.length > limit
      const page = docs.slice(0, limit).map((d) => plainBson(d) as Record<string, unknown>)
      const columns = [...fields]
      for (const d of page) for (const k of Object.keys(d)) if (!columns.includes(k)) columns.push(k)
      return {
        ok: true,
        columns,
        rows: page.map((d) => columns.map((k) => (k in d ? d[k] : undefined))),
        hasMore: more,
        sql: mongoDisplay(table.name, filter, sort, offset, limit),
        elapsedMs: Date.now() - started
      }
    }
    if (!isSqlKind(cfg.kind)) return { ok: false, error: 'Redis keeps keys, not tables.', columns: [], rows: [], hasMore: false }
    const st = buildBrowse(cfg.kind, { ...req, table, offset, limit }, info.columns)
    const { columns, rows } = await runRows(cfg.kind, conn.client, st)
    return {
      ok: true,
      columns,
      rows: rows.slice(0, limit),
      hasMore: rows.length > limit,
      sql: st.display,
      elapsedMs: Date.now() - started
    }
  } catch (err) {
    return { ok: false, error: msg(err), columns: [], rows: [], hasMore: false, elapsedMs: Date.now() - started }
  }
}

export async function dbCount(cfg: DbConnectConfig, req: BrowseRequest, allowPrompt = false): Promise<CountResult> {
  try {
    const info = await dbDescribe(cfg, req.table, allowPrompt, false)
    if (!info.ok) return { ok: false, error: info.error }
    const table = info.table ?? req.table
    const conn = await ensure(cfg, allowPrompt)
    if (cfg.kind === 'mongodb') {
      const filter = await mongoResolve(mongoFilter(req.filters, req.search, info.columns.map((c) => c.name)))
      return { ok: true, count: await conn.client.db(mongoDbName(cfg)).collection(table.name).countDocuments(filter) }
    }
    if (!isSqlKind(cfg.kind)) return { ok: false, error: 'Redis keeps keys, not tables.' }
    const st = buildCount(cfg.kind, { ...req, table }, info.columns)
    const { rows } = await runRows(cfg.kind, conn.client, st)
    return { ok: true, count: Number(rows[0]?.[0] ?? 0) }
  } catch (err) {
    return { ok: false, error: msg(err) }
  }
}

// ---------------------------------------------------------------- edit

/**
 * A batch of row edits in one transaction, on a connection of its own.
 *
 * Every statement must touch exactly one row. One that touches none (the row
 * was changed or deleted since it was read) or more than one (the key was not
 * unique after all) undoes the whole batch, and says which.
 */
export async function dbApplyChanges(
  cfg: DbConnectConfig,
  table: DbObjectRef,
  changes: RowChange[],
  allowPrompt = false
): Promise<ApplyResult> {
  if (!Array.isArray(changes) || changes.length === 0) return { ok: false, error: 'There is nothing to save.' }
  if (!isSqlKind(cfg.kind)) return { ok: false, error: 'Rows of this engine are not edited here.' }
  const kind = cfg.kind
  let conn: Conn | null = null
  try {
    const info = await dbDescribe(cfg, table, allowPrompt, true)
    if (!info.ok) return { ok: false, error: info.error }
    const blocked = editBlocker(kind, info)
    if (blocked) return { ok: false, error: blockerText(blocked) }
    const statements = buildRowChanges(kind, info.table ?? table, info.columns, changes)
    conn = await openTransient(cfg, allowPrompt)
    const c = conn.client
    const touched = async (st: BuiltStatement, tx: any): Promise<number> => {
      if (kind === 'postgres') return (await c.query(st.sql, st.params)).rowCount ?? 0
      if (kind === 'mysql') {
        const [res] = await c.query(st.sql, st.params)
        const r = res as { affectedRows?: number; info?: string }
        // Without CLIENT_FOUND_ROWS MySQL counts changed rows, and an update
        // that writes the value already there changes none. It still matched.
        const matched = /Rows matched:\s*(\d+)/.exec(r.info ?? '')
        return matched ? Number(matched[1]) : (r.affectedRows ?? 0)
      }
      const req = tx.request()
      st.params.forEach((p, i) => req.input(`p${i}`, typeof p === 'bigint' ? p.toString() : p))
      return (await req.query(st.sql)).rowsAffected?.[0] ?? 0
    }
    let tx: any = null
    if (kind === 'postgres') await c.query('BEGIN')
    else if (kind === 'mysql') await c.beginTransaction()
    else {
      const mod: any = await import('mssql')
      const sql: any = mod.default ?? mod
      tx = new sql.Transaction(c)
      await tx.begin()
    }
    const rollback = async (): Promise<void> => {
      try {
        if (kind === 'postgres') await c.query('ROLLBACK')
        else if (kind === 'mysql') await c.rollback()
        else await tx.rollback()
      } catch {
        /* the connection is closed below either way */
      }
    }
    for (let i = 0; i < statements.length; i++) {
      let n: number
      try {
        n = await touched(statements[i], tx)
      } catch (err) {
        await rollback()
        return { ok: false, error: `Change ${i + 1} of ${statements.length} failed, so none were saved: ${msg(err)}` }
      }
      if (n !== 1) {
        await rollback()
        const why =
          n === 0
            ? 'it matched no row: the row was changed or deleted since it was shown'
            : `it matched ${n} rows instead of one`
        return { ok: false, error: `Change ${i + 1} of ${statements.length} was not saved, and neither were the others: ${why}.` }
      }
    }
    if (kind === 'postgres') await c.query('COMMIT')
    else if (kind === 'mysql') await c.commit()
    else await tx.commit()
    return { ok: true, applied: statements.length, statements: statements.map((s) => s.display) }
  } catch (err) {
    return { ok: false, error: msg(err) }
  } finally {
    if (conn) await conn.close().catch(() => undefined)
  }
}

export function blockerText(b: NonNullable<ReturnType<typeof editBlocker>>): string {
  if (b === 'engine') return 'Rows of this engine are not edited here.'
  if (b === 'view') return 'This is a view, which is not edited row by row.'
  return 'This table has no primary key, so a row cannot be picked out safely to change it.'
}
