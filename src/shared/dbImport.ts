import { DB_DEFAULT_PORT, type DbKind } from './db'

// Database connections from DBeaver and HeidiSQL, found on this computer and
// mapped onto PMF Ops's own records.
//
// ===========================================================================
// WHAT THIS FILE IS, AND WHAT IT IS NOT
// ===========================================================================
//
// Pure: no filesystem, no registry, no crypto. Main finds the files, reads the
// registry and decrypts DBeaver's credentials file (services/dbImport.ts); this
// turns what it read into rows. Both apps' formats are written by somebody else
// and may be old, hand-edited or simply strange, so every lookup is
// `Object.hasOwn`, every list is capped, and nothing either app wrote is ever
// used as an id.
//
// Nothing is written back to either app. Importing is a copy.
//
// ===========================================================================
// THE PASSWORDS
// ===========================================================================
//
// Both apps store saved passwords in a form anyone can read back, and say so:
// DBeaver encrypts `credentials-config.json` with a key that is in its own
// source code, and HeidiSQL shifts each character by a digit it stores next to
// the result. Neither is protection against anything that can read the file,
// which is why reading them is not breaking anything -- and why the import can
// be one click instead of a retyping session.
//
// They are still credentials once read. They stay in MAIN: a row the window
// sees says `hasPassword`, never what it is (`FoundDbConnection` has no field
// that could hold one), and main stores each one under the record the import
// created, through the same path a typed password takes. `HeldSecrets` is the
// main-only half; main keeps it back when it answers the window.
//
// ===========================================================================
// WHAT DOES NOT MAP IS SAID, NEVER DROPPED
// ===========================================================================
//
// DBeaver speaks a hundred engines and PMF Ops six. A connection to one of the
// others is listed with the reason it cannot come along (`skip`), rather than
// missing from a list the user then has to compare against DBeaver's. The same
// for what does come along but not completely (`notes`): a password the other
// app never saved, Windows authentication, a certificate file.

export type DbImportSource = 'dbeaver' | 'heidisql'

export const DB_IMPORT_SOURCES: readonly DbImportSource[] = ['dbeaver', 'heidisql']

/** The SSH server a connection was reached through in the other app. */
export interface FoundSshTunnel {
  host: string
  port: number
  username: string
  auth: 'password' | 'key' | 'agent'
  /** A key file on this computer. A path, shown in the server editor anyway. */
  keyPath?: string
  /** Whether a password (or the key's passphrase) was saved for it. */
  hasSecret: boolean
}

/** Why a connection cannot be imported. */
export type DbImportSkip =
  /** An engine PMF Ops cannot connect to. `engine` is the other app's name for it. */
  | { code: 'engine'; engine: string }
  /** A Windows named pipe, ODBC, or one of SQL Server's other non-TCP transports. */
  | { code: 'transport'; transport: string }
  /** No address to connect to at all. */
  | { code: 'no-host' }

/** Something that does not come along, on a connection that does. */
export type DbImportNote =
  /** The other app did not save a password, so there is none to bring. */
  | 'no-password'
  /** A password was saved, but somewhere this import cannot read it. */
  | 'password-unreadable'
  /** SQL Server with Windows authentication; PMF Ops logs in with a SQL login. */
  | 'windows-auth'
  /** Kerberos, IAM, a pgpass file: an authentication this app does not have. */
  | 'other-auth'
  /** The other app asks for the login every time it connects. */
  | 'login-prompt'
  /** Client certificate or CA files, which are not carried over. */
  | 'ssl-files'
  /** An SSH tunnel was configured without an address, so it is left off. */
  | 'ssh-incomplete'
  /** The SSH tunnel goes through jump hosts, which are not brought over. */
  | 'ssh-jump'
  /** DBeaver keeps the tunnel's private key inside its own settings, not in a file. */
  | 'ssh-key-inline'
  /** The tunnel's key is a PuTTY .ppk file, which PMF Ops does not read. */
  | 'ssh-ppk'
  /** A DBeaver network profile the connection names, and which was not found. */
  | 'ssh-profile-missing'
  /** Some other tunnel or proxy in the way (SOCKS, a cloud tunnel), not brought over. */
  | 'network-handler'
  /** HeidiSQL reached ClickHouse over its MySQL port; PMF Ops speaks HTTP to it. */
  | 'clickhouse-port'

/** One connection, as the WINDOW sees it. There is no field for a value. */
export interface FoundDbConnection {
  /** Unique within one import. Minted by main; never anything the file said. */
  key: string
  source: DbImportSource
  /** Where it was found: a DBeaver project, "registry", or a file's name. */
  origin: string
  name: string
  /** Its folder in the other app, outermost first. */
  folder: string[]
  /** The engine in PMF Ops's terms, or null for one it cannot connect to. */
  kind: DbKind | null
  /** The engine as the other app names it, for display. */
  engine: string
  host: string
  port: number
  database: string
  username: string
  ssl: boolean
  hasPassword: boolean
  ssh: FoundSshTunnel | null
  skip: DbImportSkip | null
  notes: DbImportNote[]
}

/** The values a row stands for. MAIN ONLY: never returned over IPC. */
export interface HeldSecrets {
  password?: string
  /** The SSH tunnel's password, or its key's passphrase. */
  sshSecret?: string
}

/** A row with its secrets, as the parsers produce it. MAIN ONLY. */
export interface ParsedDbConnection {
  found: Omit<FoundDbConnection, 'key'>
  secrets: HeldSecrets
}

/** How a scan of one source went, for the line under its heading. */
export type DbImportSourceStatus =
  | { source: DbImportSource; state: 'found'; origins: string[] }
  /** Not installed here, installed with nothing saved, or kept where only a picked file reaches. */
  | { source: DbImportSource; state: 'none' }
  | { source: DbImportSource; state: 'error'; error: string }

/** A file the user picked, once read: whose it turned out to be. */
export interface DbImportPicked {
  source: DbImportSource
  name: string
  /** Connections in the file. */
  found: number
  /** Of those, how many were not in the list already. */
  count: number
}

export type DbImportScanResult =
  | {
      ok: true
      /** Pass back to commit, or to add a picked file to the same import. */
      token: string
      sources: DbImportSourceStatus[]
      connections: FoundDbConnection[]
      picked?: DbImportPicked
    }
  | { ok: false; cancelled?: true; error?: string }

/**
 * What the window asks main to store, once it has made the records.
 *
 * Both maps are keyed by `FoundDbConnection.key`. `servers` names a server
 * this import made for an SSH tunnel, keyed by the one connection whose tunnel
 * settings it was made from: several connections often share a tunnel, and
 * the server's credential is that connection's, stored once.
 */
export interface DbImportCommitRequest {
  token: string
  databases: Record<string, string>
  servers: Record<string, string>
}

export interface DbImportCommitResult {
  ok: boolean
  /** How many credentials were stored. */
  stored: number
  /** Record ids whose credential this device refused to store. */
  failed: string[]
  error?: string
}

// ---------------------------------------------------------------------- caps

/** More than anybody keeps in one app; the rest are not read. */
export const DB_IMPORT_MAX_CONNECTIONS = 5_000
const MAX_TEXT = 1_024
const MAX_FOLDER_DEPTH = 16

// ------------------------------------------------------------------ helpers

type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A property the object really has. A file that sets `__proto__` gets nothing. */
function own(o: unknown, key: string): unknown {
  return isRec(o) && Object.hasOwn(o, key) ? o[key] : undefined
}

/** Text, trimmed and capped. Numbers become text; anything else is empty. */
function text(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (typeof v !== 'string') return ''
  return v.trim().slice(0, MAX_TEXT)
}

/** A TCP port, from a number or a string; anything else is `fallback`. */
function portOf(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN
  return Number.isInteger(n) && n > 0 && n < 65_536 ? n : fallback
}

/**
 * An address and port out of a JDBC URL, for a DBeaver connection saved as a
 * URL rather than as fields.
 *
 * Only what is needed to fill the record: host, port, database, and whether
 * TLS was asked for. A URL this cannot read gives nothing, and the row is then
 * skipped for having no address rather than imported with a wrong one.
 */
export function parseJdbcUrl(url: string): { host: string; port: number | null; database: string; ssl: boolean } | null {
  const m = /^jdbc:([a-z0-9:]+?):\/\/([^/;?]*)([^?;]*)?(?:[?;](.*))?$/i.exec(url.trim())
  if (!m) return null
  const authority = m[2].replace(/^[^@]*@/, '')
  // A list of hosts (a replica set, a failover pair) keeps its first.
  const first = authority.split(',')[0]
  let host = first
  let port: number | null = null
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(first)
  if (v6) {
    host = v6[1]
    port = v6[2] ? portOf(v6[2], 0) || null : null
  } else {
    const colon = first.lastIndexOf(':')
    if (colon !== -1) {
      host = first.slice(0, colon)
      port = portOf(first.slice(colon + 1), 0) || null
    }
  }
  const params = m[4] ?? ''
  const pairs = new Map<string, string>()
  for (const part of params.split(/[&;]/)) {
    const eq = part.indexOf('=')
    if (eq > 0) pairs.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim())
  }
  // SQL Server names the database as a property, not in the path.
  const path = (m[3] ?? '').replace(/^\//, '')
  let database = path.split('/')[0] ?? ''
  for (const k of ['databasename', 'database']) if (!database && pairs.get(k)) database = pairs.get(k) ?? ''
  const ssl =
    ['true', '1', 'require', 'verify-ca', 'verify-full', 'required'].includes((pairs.get('ssl') ?? '').toLowerCase()) ||
    ['require', 'verify-ca', 'verify-full'].includes((pairs.get('sslmode') ?? '').toLowerCase()) ||
    (pairs.get('encrypt') ?? '').toLowerCase() === 'true' ||
    (pairs.get('usessl') ?? '').toLowerCase() === 'true'
  return { host: text(host), port, database: text(safeDecode(database)), ssl }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

function sameRow(a: Omit<FoundDbConnection, 'key'>, b: Omit<FoundDbConnection, 'key'>): boolean {
  return (
    a.source === b.source &&
    a.name === b.name &&
    a.kind === b.kind &&
    a.engine === b.engine &&
    a.host.toLowerCase() === b.host.toLowerCase() &&
    a.port === b.port &&
    a.database === b.database &&
    a.username === b.username
  )
}

/**
 * One row per connection, dropping repeats.
 *
 * DBeaver keeps the workspace an upgrade migrated FROM, so the same connections
 * are often found twice, and a picked file can hold what a scan already found.
 * A repeat is the same name, in the same app, at the same address for the same
 * user. The first one found is kept, with its password, and the scan looks at
 * the current workspace first.
 */
export function dedupeParsed(rows: ParsedDbConnection[]): ParsedDbConnection[] {
  const out: ParsedDbConnection[] = []
  for (const r of rows) if (!out.some((o) => sameRow(o.found, r.found))) out.push(r)
  return out
}

// ===========================================================================
// DBeaver
// ===========================================================================
//
// A workspace holds projects, and each project keeps its connections in
// `.dbeaver/data-sources*.json` -- usually one file, but DBeaver reads every
// file matching that name, so a scan does too. Saved user names and passwords
// are in the credentials file paired with each, `credentials-config.json` for
// `data-sources.json` and `credentials-config-2.json` for `data-sources-2.json`,
// keyed by connection id; main decrypts it and hands it here as plain JSON.
//
// What follows reads those files the way DBeaver's own DataSourceSerializerModern
// and DataSourceParser do, rule for rule where a rule decides what a user would
// see: which login wins, when a tunnel's password counts, how a network profile
// replaces a connection's own tunnel.

/** DBeaver's provider ids, and the driver ids that name an engine under a generic provider. */
const DBEAVER_KIND: Record<string, DbKind> = {
  postgresql: 'postgres',
  mysql: 'mysql',
  mariadb: 'mysql',
  sqlserver: 'mssql',
  mssql: 'mssql',
  mongodb: 'mongodb',
  mongo: 'mongodb',
  redis: 'redis',
  clickhouse: 'clickhouse'
}

/** What to call an engine PMF Ops cannot connect to, so the reason reads naturally. */
const DBEAVER_ENGINE_NAMES: Record<string, string> = {
  oracle: 'Oracle',
  sqlite: 'SQLite',
  db2: 'Db2',
  db2_zos: 'Db2',
  db2_i: 'Db2',
  h2: 'H2',
  h2gis: 'H2',
  hsqldb: 'HSQLDB',
  derby: 'Derby',
  firebird: 'Firebird',
  snowflake: 'Snowflake',
  duckdb: 'DuckDB',
  exasol: 'Exasol',
  vertica: 'Vertica',
  sybase: 'Sybase',
  informix: 'Informix',
  teradata: 'Teradata',
  bigquery: 'BigQuery',
  athena: 'Athena',
  cassandra: 'Cassandra',
  elasticsearch: 'Elasticsearch',
  csv: 'CSV',
  msaccess: 'Access',
  access: 'Access',
  greenplum: 'Greenplum',
  redshift: 'Redshift',
  cockroachdb: 'CockroachDB',
  yugabyte: 'YugabyteDB',
  databricks: 'Databricks',
  trino: 'Trino',
  presto: 'Presto',
  dameng: 'Dameng',
  kingbase: 'KingbaseES',
  oceanbase: 'OceanBase',
  tidb: 'TiDB',
  singlestore: 'SingleStore',
  neo4j: 'Neo4j',
  couchbase: 'Couchbase',
  dynamodb: 'DynamoDB'
}

const ENGINE_LABEL: Record<DbKind, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  mssql: 'SQL Server',
  mongodb: 'MongoDB',
  redis: 'Redis',
  clickhouse: 'ClickHouse'
}

/** The engine a DBeaver connection is, from its provider and driver ids. */
export function dbeaverKind(provider: string, driver: string): { kind: DbKind | null; engine: string } {
  const p = provider.toLowerCase()
  const d = driver.toLowerCase()
  // DBeaver's old SQL Server provider carries its Sybase drivers too.
  if (d.includes('sybase')) return { kind: null, engine: 'Sybase' }
  if (Object.hasOwn(DBEAVER_KIND, p)) {
    const kind = DBEAVER_KIND[p]
    // MariaDB rides the MySQL provider with a driver of its own; saying so is
    // the difference between "MariaDB" in the list and a puzzled user.
    const engine = d.includes('maria') || p === 'mariadb' ? 'MariaDB' : ENGINE_LABEL[kind]
    return { kind, engine }
  }
  // The generic provider carries engines DBeaver has no plugin for, and
  // ClickHouse sat there before it had one: the driver id is what names it.
  if (d.includes('clickhouse')) return { kind: 'clickhouse', engine: 'ClickHouse' }
  const named = Object.hasOwn(DBEAVER_ENGINE_NAMES, p)
    ? DBEAVER_ENGINE_NAMES[p]
    : Object.hasOwn(DBEAVER_ENGINE_NAMES, d)
      ? DBEAVER_ENGINE_NAMES[d]
      : null
  return { kind: null, engine: named ?? (provider || driver || 'unknown') }
}

/** A password as written: untrimmed, since a space can be part of one. */
function secretText(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** DBeaver writes its flags as booleans; a hand-edited file may say "true". */
function flag(v: unknown): boolean {
  return v === true || v === 'true'
}

/**
 * A network profile, and the credentials file of the `data-sources*.json` it
 * was saved in -- which is where its tunnel's login is, not necessarily the
 * file of the connection that uses it.
 */
export interface DbeaverProfile {
  config: unknown
  credentials: unknown
}

/** The network profiles one `data-sources*.json` defines, by name. */
export function dbeaverProfiles(dataSources: unknown, credentials: unknown): Map<string, DbeaverProfile> {
  const out = new Map<string, DbeaverProfile>()
  const profiles = own(dataSources, 'network-profiles')
  if (!isRec(profiles)) return out
  for (const name of Object.keys(profiles).slice(0, 1_000)) {
    if (isRec(profiles[name])) out.set(name, { config: profiles[name], credentials })
  }
  return out
}

/**
 * An enabled `ssh_tunnel` handler, read as DBeaver reads it. The login comes
 * from the credentials file -- its password only when the handler says to save
 * one -- or, for a project DBeaver keeps unencrypted, from the handler's own
 * `credentials`; then a `user` or `password` written into the handler itself
 * wins over both.
 */
function dbeaverTunnel(handler: unknown, login: unknown): { ssh: FoundSshTunnel | null; secret: string; notes: DbImportNote[] } {
  const props = own(handler, 'properties')
  const host = text(own(props, 'host'))
  if (!host) return { ssh: null, secret: '', notes: ['ssh-incomplete'] }
  const notes: DbImportNote[] = []
  const stored = isRec(login) ? login : own(handler, 'credentials')
  const username = text(own(handler, 'user')) || text(own(stored, 'user'))
  const secret =
    secretText(own(handler, 'password')) || (flag(own(handler, 'save-password')) ? secretText(own(stored, 'password')) : '')
  const authType = text(own(props, 'authType')).toUpperCase()
  const auth: FoundSshTunnel['auth'] = authType === 'PUBLIC_KEY' ? 'key' : authType === 'AGENT' ? 'agent' : 'password'
  const keyPath = auth === 'key' ? text(own(props, 'keyPath')) : ''
  if (auth === 'key' && !keyPath) notes.push('ssh-key-inline')
  if (/\.ppk$/i.test(keyPath)) notes.push('ssh-ppk')
  // DBeaver dials jump hosts in order while each is enabled, the first one first.
  if (flag(own(props, 'jumpServer0.enabled'))) notes.push('ssh-jump')
  return {
    ssh: {
      host,
      port: portOf(own(props, 'port'), 22),
      username,
      auth,
      ...(keyPath ? { keyPath } : {}),
      hasSecret: secret !== '' && auth !== 'agent'
    },
    secret: auth === 'agent' ? '' : secret,
    notes
  }
}

/** A connection's folder. DBeaver writes the whole path, `Prod/EU`, and splits it on the slash. */
function dbeaverFolder(path: string): string[] {
  return path
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, MAX_FOLDER_DEPTH)
}

/** Every SSL handler DBeaver has names its certificate files with one of these. */
const DBEAVER_SSL_FILES = ['ssl.ca.cert', 'ssl.client.cert', 'ssl.client.key', 'sslrootcert', 'sslcert', 'sslkey']

/**
 * Every connection in one DBeaver `data-sources*.json`.
 *
 * `credentials` is the decrypted credentials file paired with it, or null when
 * there is none or it could not be opened (`credentialsReadable` says which, so
 * a saved password that could not be read is not reported as one that was
 * never saved). `profiles` are the project's network profiles; by default the
 * ones this file defines.
 */
export function parseDbeaverDataSources(
  dataSources: unknown,
  credentials: unknown,
  origin: string,
  credentialsReadable = true,
  profiles: Map<string, DbeaverProfile> = dbeaverProfiles(dataSources, credentials)
): ParsedDbConnection[] {
  const connections = own(dataSources, 'connections')
  if (!isRec(connections)) return []
  const out: ParsedDbConnection[] = []
  for (const id of Object.keys(connections).slice(0, DB_IMPORT_MAX_CONNECTIONS)) {
    const c = connections[id]
    if (!isRec(c)) continue
    const cfg = own(c, 'configuration')
    const provider = text(own(c, 'provider'))
    const driver = text(own(c, 'driver'))
    const { kind, engine } = dbeaverKind(provider, driver)

    let host = text(own(cfg, 'host'))
    let port: number | null = own(cfg, 'port') === undefined ? null : portOf(own(cfg, 'port'), 0) || null
    let database = text(own(cfg, 'database'))
    let ssl = false
    // Saved as a URL, the URL is the connection and the fields may be left
    // over from before; saved as fields, a URL only fills what they lack.
    const byUrl = text(own(cfg, 'configurationType')).toUpperCase() === 'URL'
    const url = text(own(cfg, 'url'))
    if (url && (byUrl || !host || !database)) {
      const parsed = parseJdbcUrl(url)
      if (parsed) {
        host = byUrl ? parsed.host || host : host || parsed.host
        port = byUrl ? (parsed.port ?? port) : (port ?? parsed.port)
        database = byUrl ? parsed.database || database : database || parsed.database
        ssl = parsed.ssl
      }
    }

    // The login: the credentials file, or a project DBeaver keeps unencrypted,
    // then a user or password written into the configuration itself, which
    // DBeaver still reads and lets win.
    const creds = own(credentials, id)
    const login = own(creds, '#connection')
    const stored = isRec(login) ? login : own(cfg, 'credentials')
    const username = text(own(cfg, 'user')) || text(own(stored, 'user'))
    const password = secretText(own(cfg, 'password')) || secretText(own(stored, 'password'))
    const savePassword = flag(own(c, 'save-password'))

    const notes: DbImportNote[] = []
    if (!password) {
      if (savePassword && !credentialsReadable) notes.push('password-unreadable')
      else notes.push('no-password')
    }
    const authModel = text(own(cfg, 'auth-model')).toLowerCase()
    if (authModel && authModel !== 'native' && !authModel.endsWith('_native')) notes.push('other-auth')

    // Handlers: the SSH tunnel, SSL, and anything else in the way. A network
    // profile's enabled handlers take the place of the connection's own, as
    // DBeaver puts them in place when it connects.
    const handlers = own(cfg, 'handlers')
    const profileName = text(own(cfg, 'config-profile'))
    const profile = profileName ? profiles.get(profileName) : undefined
    if (profileName && !profile) notes.push('ssh-profile-missing')
    const fromProfile = own(profile?.config, 'handlers')
    const handlerIds = new Set([...(isRec(handlers) ? Object.keys(handlers) : []), ...(isRec(fromProfile) ? Object.keys(fromProfile) : [])])

    let ssh: FoundSshTunnel | null = null
    let sshSecret = ''
    for (const hid of [...handlerIds].slice(0, 50)) {
      const viaProfile = flag(own(own(fromProfile, hid), 'enabled'))
      const h = viaProfile ? own(fromProfile, hid) : own(handlers, hid)
      if (!isRec(h) || !flag(own(h, 'enabled'))) continue
      const props = own(h, 'properties')
      if (/ssl/i.test(hid)) {
        ssl = true
        if (DBEAVER_SSL_FILES.some((k) => text(own(props, k)))) notes.push('ssl-files')
        continue
      }
      if (hid === 'ssh_tunnel') {
        const tunnelLogin = viaProfile
          ? own(own(profile?.credentials, `profile:${profileName}`), `network/${hid}/profile/${profileName}`)
          : own(creds, `network/${hid}`)
        const tunnel = dbeaverTunnel(h, tunnelLogin)
        ssh = tunnel.ssh
        sshSecret = tunnel.secret
        notes.push(...tunnel.notes)
        continue
      }
      const type = text(own(h, 'type')).toUpperCase()
      if (type === 'TUNNEL' || type === 'PROXY') notes.push('network-handler')
    }

    const skip: DbImportSkip | null = kind === null ? { code: 'engine', engine } : !host ? { code: 'no-host' } : null
    out.push({
      found: {
        source: 'dbeaver',
        origin,
        name: text(own(c, 'name')) || host || id.slice(0, 60),
        folder: dbeaverFolder(text(own(c, 'folder'))),
        kind,
        engine,
        host,
        port: port ?? (kind ? DB_DEFAULT_PORT[kind] : 0),
        database,
        username,
        ssl,
        hasPassword: password !== '',
        ssh,
        skip,
        notes: kind === null ? [] : [...new Set(notes)]
      },
      secrets: {
        ...(password ? { password } : {}),
        ...(sshSecret ? { sshSecret } : {})
      }
    })
  }
  return out
}

// ===========================================================================
// HeidiSQL
// ===========================================================================
//
// One session per key under `HKCU\Software\HeidiSQL\Servers`, and a folder
// is a key with a `Folder` value -- HeidiSQL asks only whether the value is
// there. The same keys and values turn up in four other places, all read
// into the same `HeidiKey`s and from there the same way:
//
//  * `reg export` of that key, which is how main reads the registry: a .reg
//    file is UTF-16, where `reg query` writes in whatever code page the
//    console has, and a session called "Café" would not survive that.
//  * `portable_settings.txt`, beside a portable heidisql.exe, and the file
//    "File > Export settings file" writes, which is the same format.
//  * `settings.json`, where HeidiSQL's newer builds keep their settings --
//    the Linux and macOS ones, and on Windows the ones that copy the
//    registry's sessions into it once: the registry's tree as JSON objects.
//  * A .reg file someone exported from regedit by hand.

/** One registry key's values, by name. */
export interface HeidiKey {
  /** The key's path below `Servers`, outermost first. */
  path: string[]
  values: Record<string, string | number>
}

const HEIDI_ROOT = /^HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers(?:\\(.*))?$/i

/** A .reg string value from just past its opening quote: `\\` and `\"` are escapes. */
function readRegString(raw: string): { value: string; closed: boolean } {
  let value = ''
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '\\' && i + 1 < raw.length) value += raw[++i]
    else if (c === '"') return { value, closed: true }
    else value += c
  }
  return { value, closed: false }
}

/**
 * A .reg file, as `reg export` and regedit write it, already decoded to text.
 *
 * `[HKEY_CURRENT_USER\Software\HeidiSQL\Servers\Folder\Session]` opens a key, and
 * the lines under it are its values: `"Name"="text"` or `"Name"=dword:00000001`.
 * A text value with a line break in it -- a session's comment -- runs on over
 * the following lines until its closing quote. Other types HeidiSQL never
 * writes, and their continuation lines, are passed over.
 */
export function parseRegExport(body: string): HeidiKey[] {
  const keys: HeidiKey[] = []
  let current: HeidiKey | null = null
  const lines = body.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('[')) {
      const header = /^\[(.*)\]\s*$/.exec(line)
      const m = header ? HEIDI_ROOT.exec(header[1]) : null
      const path = (m?.[1] ?? '').split('\\').filter(Boolean)
      current = path.length > 0 && keys.length < DB_IMPORT_MAX_CONNECTIONS ? { path, values: {} } : null
      if (current) keys.push(current)
      continue
    }
    const v = /^"((?:[^"\\]|\\.)*)"=(.*)$/.exec(line)
    if (!v) continue
    const name = readRegString(`${v[1]}"`).value
    const data = v[2]
    if (data.startsWith('"')) {
      let raw = data.slice(1)
      let read = readRegString(raw)
      while (!read.closed && i + 1 < lines.length) {
        raw += `\n${lines[++i]}`
        read = readRegString(raw)
      }
      if (current) current.values[name] = read.value
    } else if (/^dword:[0-9a-f]{1,8}\s*$/i.test(data)) {
      if (current) current.values[name] = Number.parseInt(data.slice(6), 16)
    } else {
      while (lines[i].endsWith('\\') && i + 1 < lines.length) i++
    }
  }
  return keys
}

const HEIDI_DELIM = '<|||>'

/**
 * A HeidiSQL settings file: `portable_settings.txt`, or what "File > Export
 * settings file" writes.
 *
 * One value per line: `<key path>\<value name><|||><type><|||><data>`, the path
 * relative to `Software\HeidiSQL`. The type is the registry's own number --
 * 1 for text, 3 for a number. Line breaks inside a value are written as
 * placeholders, which matter here only for a session's comment, which is not
 * read.
 */
/**
 * A session's name, unless it is the one HeidiSQL gives every new session
 * ("Unnamed", "Unnamed-1"): that says nothing about which server it is, and a
 * list of them is a list of the same word. The address says what it is.
 */
export function heidiName(name: string, host: string, database: string): string {
  if (name && !/^unnamed(-\d+)?$/i.test(name)) return name
  if (!host) return name
  return database ? `${host}/${database}` : host
}

export function parseHeidiSettingsFile(textBody: string): HeidiKey[] {
  const byPath = new Map<string, HeidiKey>()
  for (const raw of textBody.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const parts = raw.split(HEIDI_DELIM)
    if (parts.length < 3) continue
    const [fullName, type] = parts
    const data = parts.slice(2).join(HEIDI_DELIM)
    const segments = fullName.split('\\')
    if (segments.length < 3 || segments[0].toLowerCase() !== 'servers') continue
    const name = segments[segments.length - 1]
    const path = segments.slice(1, -1).filter(Boolean)
    if (path.length === 0) continue
    const id = path.join('\\')
    let key = byPath.get(id)
    if (!key) {
      if (byPath.size >= DB_IMPORT_MAX_CONNECTIONS) continue
      key = { path, values: {} }
      byPath.set(id, key)
    }
    if (type.trim() === '3') {
      const n = Number(data.trim())
      if (Number.isFinite(n)) key.values[name] = n
    } else {
      key.values[name] = data
    }
  }
  return [...byPath.values()]
}

/** Whether a settings file is HeidiSQL's, by its first value lines. */
export function looksLikeHeidiSettings(textBody: string): boolean {
  return textBody.split(/\r?\n/, 50).some((l) => l.includes(HEIDI_DELIM))
}

/**
 * HeidiSQL's `settings.json`: the registry's tree as JSON, `Servers` at the
 * top and a session's values as its plain members. A flag is a JSON boolean
 * here where the registry has a 0 or 1, and is read as the number.
 */
export function parseHeidiJsonSettings(json: unknown): HeidiKey[] {
  const keys: HeidiKey[] = []
  const walk = (node: Rec, path: string[]): void => {
    if (path.length > MAX_FOLDER_DEPTH) return
    const values: Record<string, string | number> = {}
    const children: [string, Rec][] = []
    for (const name of Object.keys(node)) {
      const v = node[name]
      if (isRec(v)) children.push([name, v])
      else if (typeof v === 'string') values[name] = v
      else if (typeof v === 'number' && Number.isFinite(v)) values[name] = v
      else if (typeof v === 'boolean') values[name] = v ? 1 : 0
    }
    if (path.length > 0) {
      if (keys.length >= DB_IMPORT_MAX_CONNECTIONS) return
      keys.push({ path, values })
    }
    for (const [name, child] of children) walk(child, [...path, name])
  }
  const servers = own(json, 'Servers')
  if (isRec(servers)) walk(servers, [])
  return keys
}

/** Whether parsed JSON is HeidiSQL's settings rather than some other app's. */
export function looksLikeHeidiJson(json: unknown): boolean {
  return isRec(own(json, 'Servers'))
}

/**
 * HeidiSQL's stored password, read back, as its `decrypt` does.
 *
 * The usual form is each character raised by a salt digit from 1 to 9 and
 * written as two hex digits, with the digit appended; an empty password is
 * the digit alone. A character pushed past 255 wraps by 255, not 256, and is
 * read back the way HeidiSQL reads it -- including its one loss, character
 * 255, which HeidiSQL itself reads back as 0. A password with any character
 * past 255 is written in four hex digits a character instead, with `0` after
 * the salt to say so.
 *
 * Null when the text is in neither form, which is how a value HeidiSQL did not
 * write -- or one this reading is wrong about -- is kept out of the keychain
 * rather than stored as a wrong password.
 */
export function decodeHeidiPassword(stored: string): string | null {
  if (stored === '') return ''
  if (/^(?:[0-9A-Fa-f]{4})+[1-9]0$/.test(stored)) {
    const salt = Number(stored[stored.length - 2])
    let out = ''
    for (let i = 0; i + 4 <= stored.length - 2; i += 4) {
      let code = Number.parseInt(stored.slice(i, i + 4), 16) - salt
      if (code < 0) code += 65_536
      out += String.fromCharCode(code)
    }
    return out
  }
  if (!/^(?:[0-9A-Fa-f]{2})*[1-9]$/.test(stored)) return null
  const salt = Number(stored[stored.length - 1])
  let out = ''
  for (let i = 0; i + 1 < stored.length - 1; i += 2) {
    let code = Number.parseInt(stored.slice(i, i + 2), 16) - salt
    if (code < 0) code += 255
    out += String.fromCharCode(code)
  }
  return out
}

interface HeidiNetType {
  kind: DbKind | null
  engine: string
  /** What it connects through, when that is something PMF Ops cannot use. */
  transport?: string
  /** ClickHouse through its MySQL port, where PMF Ops talks to ClickHouse over HTTP. */
  mysqlProtocol?: true
}

/**
 * HeidiSQL's `NetType`: which engine, and over what. Each number is a
 * `TNetType` member in declaration order, which HeidiSQL only ever appends
 * to; 19 to 21 are the ODBC types of the newer builds.
 */
const HEIDI_NET_TYPES: Record<number, HeidiNetType> = {
  0: { kind: 'mysql', engine: 'MySQL' },
  1: { kind: 'mysql', engine: 'MySQL', transport: 'a named pipe' },
  2: { kind: 'mysql', engine: 'MySQL' },
  3: { kind: 'mssql', engine: 'SQL Server', transport: 'a named pipe' },
  4: { kind: 'mssql', engine: 'SQL Server' },
  5: { kind: 'mssql', engine: 'SQL Server', transport: 'IPX/SPX' },
  6: { kind: 'mssql', engine: 'SQL Server', transport: 'Banyan VINES' },
  7: { kind: 'mssql', engine: 'SQL Server', transport: 'Windows RPC' },
  8: { kind: 'postgres', engine: 'PostgreSQL' },
  9: { kind: 'postgres', engine: 'PostgreSQL' },
  10: { kind: null, engine: 'SQLite' },
  11: { kind: 'mysql', engine: 'ProxySQL admin' },
  12: { kind: null, engine: 'InterBase' },
  13: { kind: null, engine: 'InterBase' },
  14: { kind: null, engine: 'Firebird' },
  15: { kind: null, engine: 'Firebird' },
  16: { kind: 'mysql', engine: 'MySQL on RDS' },
  17: { kind: null, engine: 'SQLite' },
  18: { kind: 'clickhouse', engine: 'ClickHouse', mysqlProtocol: true },
  19: { kind: null, engine: 'Oracle' },
  20: { kind: null, engine: 'Snowflake' },
  21: { kind: 'mssql', engine: 'SQL Server', transport: 'ODBC' }
}

/** Sessions from before HeidiSQL had an SSH switch of its own: these types had it on (`DefaultSshActive`). */
const HEIDI_SSH_BY_DEFAULT = new Set([2, 9, 16])

function heidiText(v: string | number | undefined): string {
  return typeof v === 'string' ? text(v) : typeof v === 'number' ? String(v) : ''
}

/** A flag as HeidiSQL reads one: anything but 0. */
function heidiFlag(v: string | number | undefined): boolean {
  return typeof v === 'number' ? v !== 0 : typeof v === 'string' ? v.trim() !== '' && v.trim() !== '0' : false
}

/** Sessions out of HeidiSQL's keys: every key that is not a folder. */
export function heidiSessionsToConnections(keys: HeidiKey[], origin: string): ParsedDbConnection[] {
  const out: ParsedDbConnection[] = []
  for (const k of keys) {
    const v = k.values
    if (Object.hasOwn(v, 'Folder')) continue
    // A key with no values at all is a folder HeidiSQL never marked, or debris.
    if (Object.keys(v).length === 0) continue
    const netType = typeof v.NetType === 'number' ? v.NetType : Number(heidiText(v.NetType) || 0)
    const net: HeidiNetType = Object.hasOwn(HEIDI_NET_TYPES, netType)
      ? HEIDI_NET_TYPES[netType]
      : { kind: null, engine: `HeidiSQL type ${netType}` }
    const host = heidiText(v.Host)
    const kind = net.kind
    const rawPassword = heidiText(v.Password)
    const password = rawPassword ? decodeHeidiPassword(rawPassword) : ''
    const notes: DbImportNote[] = []
    const windowsAuth = heidiFlag(v.WindowsAuth)
    const prompt = heidiFlag(v.LoginPrompt)
    if (windowsAuth && kind === 'mssql') notes.push('windows-auth')
    if (prompt) notes.push('login-prompt')
    if (password === null) notes.push('password-unreadable')
    else if (password === '' && !windowsAuth && !prompt) notes.push('no-password')
    // Read as HeidiSQL reads them: the switch when it is there, and for older
    // sessions without one, what their type or key file implied.
    const ssl = Object.hasOwn(v, 'SSL_Active') ? heidiFlag(v.SSL_Active) : heidiText(v.SSL_Key) !== ''
    const sshOn = Object.hasOwn(v, 'SSHtunnelActive') ? heidiFlag(v.SSHtunnelActive) : HEIDI_SSH_BY_DEFAULT.has(netType)
    // Certificate files left over on a session with TLS off are not used, so not missed.
    if (ssl && (heidiText(v.SSL_Key) || heidiText(v.SSL_Cert) || heidiText(v.SSL_CA))) notes.push('ssl-files')
    if (net.mysqlProtocol) notes.push('clickhouse-port')

    let ssh: FoundSshTunnel | null = null
    let sshSecret: string | undefined
    if (sshOn) {
      const sshHost = heidiText(v.SSHtunnelHost)
      if (!sshHost) notes.push('ssh-incomplete')
      else {
        const keyPath = heidiText(v.SSHtunnelPrivateKey)
        const rawSsh = heidiText(v.SSHtunnelPassword)
        const decoded = rawSsh ? (decodeHeidiPassword(rawSsh) ?? '') : ''
        if (/\.ppk$/i.test(keyPath)) notes.push('ssh-ppk')
        ssh = {
          host: sshHost,
          port: portOf(v.SSHtunnelHostPort, 22),
          username: heidiText(v.SSHtunnelUser),
          auth: keyPath ? 'key' : 'password',
          ...(keyPath ? { keyPath } : {}),
          hasSecret: decoded !== ''
        }
        if (decoded) sshSecret = decoded
      }
    }

    const databases = heidiText(v.Databases)
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
    const name = k.path[k.path.length - 1]
    const skip: DbImportSkip | null =
      kind === null
        ? { code: 'engine', engine: net.engine }
        : net.transport
          ? { code: 'transport', transport: net.transport }
          : !host
            ? { code: 'no-host' }
            : null
    out.push({
      found: {
        source: 'heidisql',
        origin,
        name: heidiName(text(name), host, databases[0] ?? ''),
        folder: k.path.slice(0, -1).map(text),
        kind,
        engine: net.engine,
        host,
        // ClickHouse's MySQL port is no use to an HTTP client: its own default is.
        port: net.mysqlProtocol || !kind ? (kind ? DB_DEFAULT_PORT[kind] : 0) : portOf(v.Port, DB_DEFAULT_PORT[kind]),
        database: databases[0] ?? '',
        username: windowsAuth ? '' : heidiText(v.User),
        ssl,
        hasPassword: !!password,
        ssh,
        skip,
        notes: skip ? [] : notes
      },
      secrets: {
        ...(password ? { password } : {}),
        ...(sshSecret ? { sshSecret } : {})
      }
    })
  }
  return out
}

// ===========================================================================
// For the window
// ===========================================================================

/** The address and login a row shares with an existing record, if it is already here. */
export function sameDatabase(
  a: { kind: DbKind | null; host: string; port: number; database: string; username: string },
  b: { kind: DbKind; host: string; port: number; database: string; username: string }
): boolean {
  return (
    a.kind === b.kind &&
    a.host.trim().toLowerCase() === b.host.trim().toLowerCase() &&
    a.port === b.port &&
    a.database.trim() === b.database.trim() &&
    a.username.trim() === b.username.trim()
  )
}

/** What identifies an SSH tunnel, so connections sharing one get one server. */
export function sshTunnelKey(t: FoundSshTunnel): string {
  return `${t.username}@${t.host.toLowerCase()}:${t.port}`
}

/**
 * What an imported tunnel's server is given to sign in with: its key file, or
 * its saved password. Null when there is nothing to store -- an agent, or a
 * password that was not saved. Main stores by this and the window counts by
 * it, so the two never disagree about which servers got a credential.
 */
export function tunnelCredential(t: FoundSshTunnel): 'key' | 'password' | null {
  if (t.auth === 'key' && t.keyPath) return 'key'
  if (t.auth === 'password' && t.hasSecret) return 'password'
  return null
}
