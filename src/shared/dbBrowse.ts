// Browsing a table without writing SQL: the statements behind the Data view,
// the row editor and the agent tools list_tables, describe_table and
// browse_table.
//
// Everything a person picks -- a column, an operator, a value -- reaches the
// server in one of two ways, and never as text spliced into a statement:
//
//   * names (tables, columns) are quoted as identifiers for the engine, and a
//     column must be one the table was just described as having;
//   * values are bound parameters: $1 for PostgreSQL, ? for MySQL, @p0 for SQL
//     Server, {p0:Type} for ClickHouse. The driver sends them apart from the
//     statement, so a value holding a quote is a value holding a quote.
//
// `display` is the same statement with the values written in, for a person to
// read, copy into the editor, or learn from. It is never what is sent.
//
// MongoDB has no SQL; its filter is a query document built from the same
// filters (mongoFilter below). Redis has no tables, and is not browsed here.

import type { DbKind } from './db'

export type SqlKind = 'postgres' | 'mysql' | 'mssql' | 'clickhouse'
export const SQL_KINDS: readonly SqlKind[] = ['postgres', 'mysql', 'mssql', 'clickhouse']
export const isSqlKind = (k: DbKind): k is SqlKind => (SQL_KINDS as readonly string[]).includes(k)

/** Engines whose tables can be browsed: every SQL engine, and MongoDB's collections. */
export const canBrowse = (k: DbKind): boolean => isSqlKind(k) || k === 'mongodb'

/** A table, view or collection. `schema` is the schema (PostgreSQL, SQL Server) or database (MySQL, ClickHouse). */
export interface DbObjectRef {
  schema?: string
  name: string
}

export interface DbObject extends DbObjectRef {
  kind: 'table' | 'view'
}

export interface DbColumn {
  name: string
  /** As the server names it: `integer`, `varchar(255)`, `Nullable(UInt64)`. */
  type: string
  nullable: boolean
  /** The default as the server writes it, or null for none. */
  defaultValue?: string | null
  /** Part of the primary key. */
  pk: boolean
  /** The row this column points at, for a foreign key. */
  references?: { schema?: string; table: string; column: string }
  /** Filled in by the server (identity, auto_increment, serial): left out of an insert unless given. */
  generated?: boolean
}

export interface DbTableInfo {
  ok: boolean
  error?: string
  table?: DbObjectRef
  kind?: 'table' | 'view'
  columns: DbColumn[]
  /** The server's own estimate, where it keeps one cheaply. Not a count. */
  rowEstimate?: number
}

export type FilterOp =
  | 'eq'
  | 'ne'
  | 'contains'
  | 'not_contains'
  | 'starts'
  | 'ends'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'null'
  | 'not_null'

export const FILTER_OPS: readonly FilterOp[] = [
  'eq',
  'ne',
  'contains',
  'not_contains',
  'starts',
  'ends',
  'gt',
  'gte',
  'lt',
  'lte',
  'null',
  'not_null'
]

/** Operators that take no value. */
export const opTakesValue = (op: FilterOp): boolean => op !== 'null' && op !== 'not_null'

export interface BrowseFilter {
  column: string
  op: FilterOp
  value?: string
}

export interface BrowseSort {
  column: string
  dir: 'asc' | 'desc'
}

export interface BrowseRequest {
  table: DbObjectRef
  filters?: BrowseFilter[]
  /** Text to find in any column. */
  search?: string
  sort?: BrowseSort
  offset?: number
  limit?: number
}

export interface BrowseResult {
  ok: boolean
  error?: string
  columns: string[]
  rows: unknown[][]
  /** A row past `limit` exists: there is a next page. */
  hasMore: boolean
  /** What was run, with its values written in, for a person to read. */
  sql?: string
  elapsedMs?: number
}

export interface CountResult {
  ok: boolean
  error?: string
  count?: number
}

export interface BuiltStatement {
  sql: string
  params: unknown[]
  /** The statement with the values written in. Read it; never run it. */
  display: string
}

export const PAGE_SIZES = [50, 100, 250, 500] as const
export const DEFAULT_PAGE_SIZE = 100
/** The most rows one page may ask for, from a person or an agent. */
export const MAX_PAGE_SIZE = 1000

// ---------------------------------------------------------------- names

/** A name as an identifier the engine reads literally, whatever it holds. */
export function quoteIdent(kind: SqlKind, name: string): string {
  if (name.includes('\0')) throw new Error('A name cannot contain a NUL character.')
  switch (kind) {
    case 'postgres':
      return `"${name.replace(/"/g, '""')}"`
    case 'mssql':
      return `[${name.replace(/]/g, ']]')}]`
    case 'mysql':
    case 'clickhouse':
      return `\`${name.replace(/`/g, '``')}\``
  }
}

export function qualifiedName(kind: SqlKind, ref: DbObjectRef): string {
  return ref.schema ? `${quoteIdent(kind, ref.schema)}.${quoteIdent(kind, ref.name)}` : quoteIdent(kind, ref.name)
}

/** The schema a name with no schema lands in, which the label leaves out. */
export const DEFAULT_SCHEMA: Partial<Record<DbKind, string>> = { postgres: 'public', mssql: 'dbo' }

/** How a table is named to a person: `orders`, or `audit.orders` outside the engine's default schema. */
export function objectLabel(ref: DbObjectRef, kind?: DbKind): string {
  const hide = ref.schema && kind && DEFAULT_SCHEMA[kind] === ref.schema
  return ref.schema && !hide ? `${ref.schema}.${ref.name}` : ref.name
}

/** `a.b` as schema a, table b; anything else as a table in the default schema. Agents pass names like this. */
export function parseObjectName(input: string): DbObjectRef {
  const s = input.trim()
  const dot = s.indexOf('.')
  if (dot > 0 && dot < s.length - 1) return { schema: s.slice(0, dot), name: s.slice(dot + 1) }
  return { name: s }
}

export function sameObject(a: DbObjectRef, b: DbObjectRef): boolean {
  return a.name === b.name && (a.schema ?? '') === (b.schema ?? '')
}

// ---------------------------------------------------------------- values

/** One bound parameter's placeholder. ClickHouse types its parameters; the others infer. */
function placeholder(kind: SqlKind, index: number, chType = 'String'): string {
  switch (kind) {
    case 'postgres':
      return `$${index + 1}`
    case 'mysql':
      return '?'
    case 'mssql':
      return `@p${index}`
    case 'clickhouse':
      return `{p${index}:${chType}}`
  }
}

/** A ClickHouse column type as a parameter type: LowCardinality is storage, not a type a value can be. */
function chParamType(type: string): string {
  let t = type.trim()
  for (;;) {
    const m = /^LowCardinality\((.*)\)$/.exec(t)
    if (!m) break
    t = m[1]
  }
  const nullable = /^Nullable\((.*)\)$/.exec(t)
  if (nullable) {
    const inner = chParamType(nullable[1])
    return `Nullable(${inner})`
  }
  return t || 'String'
}

/** A value as a literal, for `display` only. */
export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number' || typeof v === 'bigint') return String(v)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (v instanceof Date) return `'${v.toISOString()}'`
  return `'${String(v).replace(/'/g, "''")}'`
}

/** `display`: each placeholder replaced by its value as a literal. */
function withValues(kind: SqlKind, sql: string, params: unknown[]): string {
  if (kind === 'mysql') {
    let i = 0
    // Only the placeholders this module wrote: every literal it writes is a
    // placeholder, and identifiers are backquoted, so a ? outside backquotes
    // is one of ours.
    return sql.replace(/`(?:[^`]|``)*`|\?/g, (m) => (m === '?' ? sqlLiteral(params[i++]) : m))
  }
  const re = kind === 'postgres' ? /\$(\d+)/g : kind === 'mssql' ? /@p(\d+)\b/g : /\{p(\d+):[^{}]*\}/g
  return sql.replace(re, (_m, n: string) => sqlLiteral(params[kind === 'postgres' ? Number(n) - 1 : Number(n)]))
}

/** LIKE's wildcards and its escape, made literal. */
function escapeLike(kind: SqlKind, s: string): string {
  // SQL Server also reads [ as the start of a character class.
  const special = kind === 'mssql' ? /[\\%_[]/g : /[\\%_]/g
  return s.replace(special, (c) => `\\${c}`)
}

// ---------------------------------------------------------------- types

/** A column type that is text when cast, not bytes or a structure a cast refuses. */
function searchable(kind: SqlKind, type: string): boolean {
  const t = type.toLowerCase()
  if (kind === 'mssql') return !/(binary|image|geography|geometry|hierarchyid|sql_variant|xml|timestamp|rowversion)/.test(t)
  if (kind === 'mysql') return !/(blob|binary|geometry|point|polygon|linestring)/.test(t)
  if (kind === 'postgres') return !/^(bytea|tsvector|tsquery)/.test(t)
  return !/(aggregatefunction|nothing)/.test(t)
}

// ---------------------------------------------------------------- browse

interface Builder {
  params: unknown[]
  add(value: unknown, chType?: string): string
}

function builder(kind: SqlKind): Builder {
  const params: unknown[] = []
  return {
    params,
    add(value, chType) {
      params.push(value)
      return placeholder(kind, params.length - 1, chType)
    }
  }
}

function asText(kind: SqlKind, col: string): string {
  switch (kind) {
    case 'postgres':
      return `CAST(${col} AS TEXT)`
    case 'mysql':
      return `CAST(${col} AS CHAR)`
    case 'mssql':
      return `CAST(${col} AS NVARCHAR(MAX))`
    case 'clickhouse':
      return `toString(${col})`
  }
}

/** Case-insensitive "the text of col matches this pattern" ('%x%', 'x%', '%x'). */
function likeExpr(kind: SqlKind, col: string, pattern: string, b: Builder): string {
  if (kind === 'clickhouse') return `${asText(kind, col)} ILIKE ${b.add(pattern)}`
  if (kind === 'postgres') return `${asText(kind, col)} ILIKE ${b.add(pattern)}`
  const escape = kind === 'mssql' ? ` ESCAPE '\\'` : ''
  return `LOWER(${asText(kind, col)}) LIKE LOWER(${b.add(pattern)})${escape}`
}

function filterExpr(kind: SqlKind, f: BrowseFilter, column: DbColumn, b: Builder): string {
  const col = quoteIdent(kind, column.name)
  const value = f.value ?? ''
  const typed = (): string => b.add(value, kind === 'clickhouse' ? chParamType(column.type) : undefined)
  const pattern = (before: string, after: string): string => `${before}${escapeLike(kind, value)}${after}`
  switch (f.op) {
    case 'null':
      return `${col} IS NULL`
    case 'not_null':
      return `${col} IS NOT NULL`
    case 'eq':
      return `${col} = ${typed()}`
    // NULL is not "something else" to SQL, and it is to a person filtering
    // out one value: those rows are kept.
    case 'ne':
      return `(${col} IS NULL OR ${col} <> ${typed()})`
    case 'gt':
      return `${col} > ${typed()}`
    case 'gte':
      return `${col} >= ${typed()}`
    case 'lt':
      return `${col} < ${typed()}`
    case 'lte':
      return `${col} <= ${typed()}`
    case 'contains':
      return likeExpr(kind, col, pattern('%', '%'), b)
    case 'not_contains':
      return `(${col} IS NULL OR NOT (${likeExpr(kind, col, pattern('%', '%'), b)}))`
    case 'starts':
      return likeExpr(kind, col, pattern('', '%'), b)
    case 'ends':
      return likeExpr(kind, col, pattern('%', ''), b)
  }
}

function columnOf(columns: DbColumn[], name: string): DbColumn {
  const c = columns.find((x) => x.name === name)
  if (!c) throw new Error(`There is no column "${name}" in this table.`)
  return c
}

/** The WHERE clause, or '' for none. */
function whereClause(kind: SqlKind, req: BrowseRequest, columns: DbColumn[], b: Builder): string {
  const parts: string[] = []
  for (const f of req.filters ?? []) {
    if (!FILTER_OPS.includes(f.op)) throw new Error(`Unknown filter "${String(f.op)}".`)
    if (opTakesValue(f.op) && (f.value === undefined || f.value === null)) {
      throw new Error(`The filter on "${f.column}" needs a value.`)
    }
    parts.push(filterExpr(kind, f, columnOf(columns, f.column), b))
  }
  const search = req.search?.trim()
  if (search) {
    const cols = columns.filter((c) => searchable(kind, c.type))
    if (cols.length) {
      const pattern = `%${escapeLike(kind, search)}%`
      parts.push(`(${cols.map((c) => likeExpr(kind, quoteIdent(kind, c.name), pattern, b)).join(' OR ')})`)
    }
  }
  return parts.length ? ` WHERE ${parts.join(' AND ')}` : ''
}

function clampLimit(limit: number | undefined): number {
  const n = Math.floor(Number(limit ?? DEFAULT_PAGE_SIZE))
  if (!Number.isFinite(n) || n < 1) return DEFAULT_PAGE_SIZE
  return Math.min(n, MAX_PAGE_SIZE)
}

function clampOffset(offset: number | undefined): number {
  const n = Math.floor(Number(offset ?? 0))
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** The page a request asks for, within bounds: offset 0 or more, 1 to MAX_PAGE_SIZE rows. */
export function clampPage(req: Pick<BrowseRequest, 'offset' | 'limit'>): { offset: number; limit: number } {
  return { offset: clampOffset(req.offset), limit: clampLimit(req.limit) }
}

/**
 * One page of a table: `limit` rows and one more, so whether there is a next
 * page is known without counting.
 *
 * Ordered by the chosen column, or else by the primary key, so paging forward
 * never shows a row twice or skips one. A table with neither comes back in the
 * server's order (SQL Server has to be given some order to page at all).
 */
export function buildBrowse(kind: SqlKind, req: BrowseRequest, columns: DbColumn[]): BuiltStatement {
  if (!req.table?.name) throw new Error('Name the table to browse.')
  const b = builder(kind)
  const from = qualifiedName(kind, req.table)
  const where = whereClause(kind, req, columns, b)
  const order: string[] = []
  if (req.sort) {
    const c = columnOf(columns, req.sort.column)
    order.push(`${quoteIdent(kind, c.name)} ${req.sort.dir === 'desc' ? 'DESC' : 'ASC'}`)
  }
  for (const c of columns.filter((x) => x.pk)) {
    if (req.sort?.column !== c.name) order.push(`${quoteIdent(kind, c.name)} ASC`)
  }
  const limit = clampLimit(req.limit)
  const offset = clampOffset(req.offset)
  let sql: string
  if (kind === 'mssql') {
    const by = order.length ? order.join(', ') : '(SELECT NULL)'
    sql = `SELECT * FROM ${from}${where} ORDER BY ${by} OFFSET ${offset} ROWS FETCH NEXT ${limit + 1} ROWS ONLY`
  } else {
    const by = order.length ? ` ORDER BY ${order.join(', ')}` : ''
    sql = `SELECT * FROM ${from}${where}${by} LIMIT ${limit + 1}${offset ? ` OFFSET ${offset}` : ''}`
  }
  return { sql, params: b.params, display: withValues(kind, sql, b.params) }
}

/** How many rows the filters match. A full count: the person asks for it. */
export function buildCount(kind: SqlKind, req: BrowseRequest, columns: DbColumn[]): BuiltStatement {
  const b = builder(kind)
  const sql = `SELECT COUNT(*) AS ${quoteIdent(kind, 'count')} FROM ${qualifiedName(kind, req.table)}${whereClause(kind, req, columns, b)}`
  return { sql, params: b.params, display: withValues(kind, sql, b.params) }
}

// ---------------------------------------------------------------- editing

/** A cell as a person typed it: text, or NULL. The server converts text to the column's type. */
export type CellInput = string | null

export type RowChange =
  | { type: 'update'; key: Record<string, unknown>; set: Record<string, CellInput> }
  | { type: 'delete'; key: Record<string, unknown> }
  | { type: 'insert'; values: Record<string, CellInput> }

export interface ApplyResult {
  ok: boolean
  error?: string
  /** How many changes were written. All of them, or none. */
  applied?: number
  /** The statements, as run, with their values written in. */
  statements?: string[]
}

/** Engines whose tables PMF Ops edits row by row. ClickHouse changes data as mutations, not rows. */
export const EDITABLE_KINDS: readonly SqlKind[] = ['postgres', 'mysql', 'mssql']

/**
 * Why a table cannot be edited in the grid, or null when it can.
 *
 * A row is found again by its primary key and nothing else: a WHERE built from
 * every column would match a duplicate row too, and update both.
 */
export function editBlocker(kind: DbKind, info: Pick<DbTableInfo, 'kind' | 'columns'>): 'engine' | 'view' | 'no-key' | null {
  if (!(EDITABLE_KINDS as readonly string[]).includes(kind)) return 'engine'
  if (info.kind === 'view') return 'view'
  if (!info.columns.some((c) => c.pk)) return 'no-key'
  return null
}

/** A key value the driver can send back unchanged: a primitive or a date. */
export function usableKeyValue(v: unknown): boolean {
  return (
    v === null ||
    typeof v === 'string' ||
    typeof v === 'number' ||
    typeof v === 'bigint' ||
    typeof v === 'boolean' ||
    v instanceof Date
  )
}

function keyClause(kind: SqlKind, columns: DbColumn[], key: Record<string, unknown>, b: Builder): string {
  const pks = columns.filter((c) => c.pk)
  if (!pks.length) throw new Error('This table has no primary key, so a row cannot be picked out safely.')
  return pks
    .map((c) => {
      if (!(c.name in key)) throw new Error(`The row's "${c.name}" is missing.`)
      const v = key[c.name]
      if (!usableKeyValue(v)) throw new Error(`The row's "${c.name}" cannot be matched exactly.`)
      const col = quoteIdent(kind, c.name)
      return v === null ? `${col} IS NULL` : `${col} = ${b.add(v)}`
    })
    .join(' AND ')
}

/**
 * The statements for a batch of edits, in order. Each one names exactly one
 * row, by its primary key; the runner checks each touched exactly one and
 * undoes the batch otherwise.
 */
export function buildRowChanges(kind: SqlKind, table: DbObjectRef, columns: DbColumn[], changes: RowChange[]): BuiltStatement[] {
  if (!(EDITABLE_KINDS as readonly string[]).includes(kind)) throw new Error('Rows of this engine are not edited here.')
  const from = qualifiedName(kind, table)
  return changes.map((ch) => {
    const b = builder(kind)
    let sql: string
    if (ch.type === 'update') {
      const names = Object.keys(ch.set)
      if (!names.length) throw new Error('Nothing to change in this row.')
      const set = names.map((n) => `${quoteIdent(kind, columnOf(columns, n).name)} = ${b.add(ch.set[n])}`).join(', ')
      sql = `UPDATE ${from} SET ${set} WHERE ${keyClause(kind, columns, ch.key, b)}`
    } else if (ch.type === 'delete') {
      sql = `DELETE FROM ${from} WHERE ${keyClause(kind, columns, ch.key, b)}`
    } else {
      const names = Object.keys(ch.values)
      for (const n of names) columnOf(columns, n)
      if (!names.length) {
        sql = kind === 'mysql' ? `INSERT INTO ${from} () VALUES ()` : `INSERT INTO ${from} DEFAULT VALUES`
      } else {
        const cols = names.map((n) => quoteIdent(kind, n)).join(', ')
        const vals = names.map((n) => b.add(ch.values[n])).join(', ')
        sql = `INSERT INTO ${from} (${cols}) VALUES (${vals})`
      }
    }
    return { sql, params: b.params, display: withValues(kind, sql, b.params) }
  })
}

// ---------------------------------------------------------------- MongoDB

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What a typed value could mean to MongoDB: the text, and the number or ObjectId it spells. */
export interface MongoValue {
  text: string
  number?: number
  objectId?: string
  boolean?: boolean
}

export function mongoValue(text: string): MongoValue {
  const v: MongoValue = { text }
  const t = text.trim()
  if (t !== '' && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(t) && Number.isFinite(Number(t))) v.number = Number(t)
  if (/^[0-9a-f]{24}$/i.test(t)) v.objectId = t.toLowerCase()
  if (t === 'true' || t === 'false') v.boolean = t === 'true'
  return v
}

/**
 * A query document from the filters, with each value written as a marker the
 * main process turns into the real thing: `{ $$v: MongoValue }` matches the
 * text or the number or ObjectId it spells. The renderer and the bridge never
 * hold a driver, so the ObjectId is made where the driver lives.
 */
export function mongoFilter(filters: BrowseFilter[] = [], search?: string, fields: string[] = []): Record<string, unknown> {
  const and: Record<string, unknown>[] = []
  for (const f of filters) {
    if (!FILTER_OPS.includes(f.op)) throw new Error(`Unknown filter "${String(f.op)}".`)
    const v = mongoValue(f.value ?? '')
    const marker = { $$v: v }
    const regex = (src: string): Record<string, unknown> => ({ $regex: src, $options: 'i' })
    const text = escapeRegex(v.text)
    switch (f.op) {
      case 'null':
        and.push({ [f.column]: null })
        break
      case 'not_null':
        and.push({ [f.column]: { $ne: null } })
        break
      case 'eq':
        and.push({ [f.column]: { $in: marker } })
        break
      case 'ne':
        and.push({ [f.column]: { $nin: marker } })
        break
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        and.push({ [f.column]: { [`$${f.op}`]: v.number ?? v.text } })
        break
      case 'contains':
        and.push({ [f.column]: regex(text) })
        break
      case 'not_contains':
        and.push({ [f.column]: { $not: regex(text) } })
        break
      case 'starts':
        and.push({ [f.column]: regex(`^${text}`) })
        break
      case 'ends':
        and.push({ [f.column]: regex(`${text}$`) })
        break
    }
  }
  const s = search?.trim()
  if (s && fields.length) and.push({ $or: fields.map((name) => ({ [name]: { $regex: escapeRegex(s), $options: 'i' } })) })
  if (!and.length) return {}
  return and.length === 1 ? and[0] : { $and: and }
}

/** A MongoDB find as a person would type it in the Query tab, for `display`. */
export function mongoDisplay(collection: string, filter: unknown, sort: Record<string, 1 | -1> | undefined, skip: number, limit: number): string {
  const plain = JSON.stringify(filter, (_k, val) => {
    if (val && typeof val === 'object' && '$$v' in val) {
      const v = (val as { $$v: MongoValue }).$$v
      const alts: unknown[] = [v.text]
      if (v.number !== undefined) alts.push(v.number)
      if (v.objectId) alts.push({ $oid: v.objectId })
      if (v.boolean !== undefined) alts.push(v.boolean)
      return alts
    }
    return val
  })
  const cmd: Record<string, unknown> = { find: collection, filter: JSON.parse(plain) }
  if (sort && Object.keys(sort).length) cmd.sort = sort
  if (skip) cmd.skip = skip
  cmd.limit = limit
  return JSON.stringify(cmd)
}

// ---------------------------------------------------------------- export

/** Rows as CSV (RFC 4180): every field quoted when it needs to be, CRLF between rows. */
export function toCsv(columns: string[], rows: unknown[][], cell: (v: unknown) => string): string {
  const field = (s: string): string => (/[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  const lines = [columns.map(field).join(',')]
  for (const r of rows) lines.push(r.map((v) => (v === null || v === undefined ? '' : field(cell(v)))).join(','))
  return lines.join('\r\n') + '\r\n'
}

/** Rows as a JSON array of objects, keyed by column. */
export function toJsonRows(columns: string[], rows: unknown[][], cell: (v: unknown) => unknown): string {
  return JSON.stringify(
    rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] === undefined ? null : cell(r[i])]))),
    null,
    2
  )
}
