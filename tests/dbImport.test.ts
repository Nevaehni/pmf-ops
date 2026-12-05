import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  dbeaverKind,
  decodeHeidiPassword,
  dedupeParsed,
  heidiSessionsToConnections,
  looksLikeHeidiJson,
  looksLikeHeidiSettings,
  parseDbeaverDataSources,
  parseHeidiJsonSettings,
  parseHeidiSettingsFile,
  parseJdbcUrl,
  parseRegExport,
  sameDatabase,
  sshTunnelKey,
  tunnelCredential,
  type HeidiKey
} from '../src/shared/dbImport'
import {
  commitDbImport,
  dbeaverCredentialsFile,
  dbeaverWorkspaceRoots,
  decryptDbeaverCredentials,
  discardDbImport,
  heidiSettingsJsonPaths,
  readDbeaverProject,
  readPickedFile,
  resetDbImportsForTests,
  scanDbImport,
  scanHeidiRegistry,
  touchDbImport,
  type DbImportDeps,
  type RegRunner
} from '../src/main/services/dbImport'

// Importing database connections from DBeaver and HeidiSQL. The rows must be
// right, what cannot be imported must say why, and -- the part that matters
// most -- no password may ever be in what main hands the window.

/** What DBeaver writes: AES-128-CBC under its built-in key, the IV first. */
const DBEAVER_KEY = Buffer.from('babb4a9f774ab853c96c2d653dfe544a', 'hex')
function dbeaverEncrypt(value: unknown): Buffer {
  const iv = randomBytes(16)
  const cipher = createCipheriv('aes-128-cbc', DBEAVER_KEY, iv)
  return Buffer.concat([iv, cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
}

/** HeidiSQL's `encrypt`: each character plus a salt digit, as two hex digits, then the digit. */
function heidiEncode(password: string, salt: number): string {
  let out = ''
  for (const ch of password) {
    let n = ch.charCodeAt(0) + salt
    if (n > 255) n -= 255
    out += n.toString(16).toUpperCase().padStart(2, '0')
  }
  return `${out}${salt}`
}

/** HeidiSQL's `encryptUnicode`, for a password with a character past 255: four hex digits a UTF-16 unit, the digit, then 0. */
function heidiEncodeWide(password: string, salt: number): string {
  let out = ''
  for (let i = 0; i < password.length; i++) {
    out += ((password.charCodeAt(i) + salt) % 65_536).toString(16).toUpperCase().padStart(4, '0')
  }
  return `${out}${salt}0`
}

/** UTF-16 with a byte-order mark, which is how `reg export` and regedit write a .reg file. */
const utf16 = (body: string): Buffer => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')])

/** A reg.exe whose HeidiSQL key exports as `body`. */
function regExport(body: string, calls: string[][] = []): RegRunner {
  return async (args) => {
    calls.push(args)
    if (args[0] === 'export') writeFileSync(args[2], utf16(body))
    return { code: 0 }
  }
}

const DATA_SOURCES = {
  folders: {
    Production: {},
    'Production/EU': { parent: 'Production' }
  },
  connections: {
    'postgres-jdbc-1': {
      provider: 'postgresql',
      driver: 'postgres-jdbc',
      name: 'Orders',
      'save-password': true,
      folder: 'Production/EU',
      configuration: {
        host: 'pg.internal',
        port: '5433',
        database: 'orders',
        url: 'jdbc:postgresql://pg.internal:5433/orders',
        type: 'prod',
        'auth-model': 'native',
        handlers: {
          ssh_tunnel: {
            type: 'TUNNEL',
            enabled: true,
            'save-password': true,
            properties: { host: 'bastion.example.com', port: 2222, authType: 'PUBLIC_KEY', keyPath: '/home/me/.ssh/id_ed25519' }
          },
          postgre_ssl: { type: 'CONFIG', enabled: true, properties: { sslmode: 'require' } }
        }
      }
    },
    'mysql8-2': {
      provider: 'mysql',
      driver: 'mariaDB',
      name: 'Shop',
      'save-password': true,
      configuration: {
        host: 'shop.example.com',
        port: '3306',
        database: 'shop',
        handlers: {
          ssh_tunnel: {
            enabled: true,
            properties: { host: 'bastion.example.com', port: 2222, authType: 'PUBLIC_KEY', keyPath: '/home/me/.ssh/id_ed25519' }
          }
        }
      }
    },
    'mssql-3': {
      provider: 'sqlserver',
      driver: 'microsoft',
      name: 'Billing',
      'save-password': false,
      configuration: { url: 'jdbc:sqlserver://sql01:1444;databaseName=billing;encrypt=true' }
    },
    'clickhouse-4': {
      provider: 'generic',
      driver: 'yandex_clickhouse',
      name: 'Events',
      'save-password': true,
      configuration: { host: 'ch.example.com', database: 'default' }
    },
    'oracle-5': {
      provider: 'oracle',
      driver: 'oracle_thin',
      name: 'Legacy ERP',
      configuration: { host: 'erp', port: '1521', database: 'ORCL' }
    },
    'postgres-jdbc-6': {
      provider: 'postgresql',
      driver: 'postgres-jdbc',
      name: 'Analytics',
      'save-password': true,
      configuration: {
        host: 'analytics.example.com',
        'auth-model': 'postgres_pgpass',
        handlers: {
          ssh_tunnel: { enabled: true, 'save-password': true, properties: { host: 'jump.example.com', authType: 'PASSWORD' } }
        }
      }
    }
  }
}

const CREDENTIALS = {
  'postgres-jdbc-1': { '#connection': { user: 'orders_app', password: 'pg-secret-1' }, 'network/ssh_tunnel': { user: 'deploy', password: 'key-passphrase' } },
  'mysql8-2': { '#connection': { user: 'shop', password: 'shop-secret-2' }, 'network/ssh_tunnel': { user: 'deploy' } },
  'clickhouse-4': { '#connection': { user: 'default', password: 'ch-secret-4' } },
  'postgres-jdbc-6': { '#connection': { user: 'analyst' }, 'network/ssh_tunnel': { user: 'ops', password: 'jump-secret-6' } }
}

describe('DBeaver data-sources.json', () => {
  const rows = parseDbeaverDataSources(DATA_SOURCES, CREDENTIALS, 'General')
  const byName = (name: string) => {
    const r = rows.find((x) => x.found.name === name)
    if (!r) throw new Error(`no row ${name}`)
    return r
  }

  it('reads a connection saved as fields, with its folder, TLS and tunnel', () => {
    const r = byName('Orders')
    expect(r.found).toMatchObject({
      source: 'dbeaver',
      origin: 'General',
      kind: 'postgres',
      engine: 'PostgreSQL',
      host: 'pg.internal',
      port: 5433,
      database: 'orders',
      username: 'orders_app',
      ssl: true,
      hasPassword: true,
      folder: ['Production', 'EU'],
      skip: null,
      notes: []
    })
    expect(r.found.ssh).toEqual({
      host: 'bastion.example.com',
      port: 2222,
      username: 'deploy',
      auth: 'key',
      keyPath: '/home/me/.ssh/id_ed25519',
      hasSecret: true
    })
    expect(r.secrets).toEqual({ password: 'pg-secret-1', sshSecret: 'key-passphrase' })
  })

  it('names MariaDB for what it is while importing it as MySQL', () => {
    expect(byName('Shop').found).toMatchObject({ kind: 'mysql', engine: 'MariaDB', username: 'shop' })
  })

  it('takes the address out of a JDBC URL when the connection was saved as one', () => {
    expect(byName('Billing').found).toMatchObject({
      kind: 'mssql',
      host: 'sql01',
      port: 1444,
      database: 'billing',
      ssl: true,
      hasPassword: false,
      notes: ['no-password']
    })
  })

  it('finds ClickHouse under the generic provider, on its HTTP port', () => {
    expect(byName('Events').found).toMatchObject({ kind: 'clickhouse', port: 8123, hasPassword: true })
  })

  it('lists an engine PMF Ops cannot reach, with the reason, and nothing to store', () => {
    const r = byName('Legacy ERP')
    expect(r.found.kind).toBeNull()
    expect(r.found.skip).toEqual({ code: 'engine', engine: 'Oracle' })
    expect(r.found.notes).toEqual([])
  })

  it('says when a connection signs in some other way, and keeps the tunnel password', () => {
    const r = byName('Analytics')
    expect(r.found.notes).toEqual(['no-password', 'other-auth'])
    expect(r.found.ssh).toMatchObject({ host: 'jump.example.com', port: 22, username: 'ops', auth: 'password', hasSecret: true })
    expect(r.secrets).toEqual({ sshSecret: 'jump-secret-6' })
  })

  it('tells a saved password it could not read from one that was never saved', () => {
    const unreadable = parseDbeaverDataSources(DATA_SOURCES, null, 'General', false)
    expect(unreadable.find((r) => r.found.name === 'Orders')?.found.notes).toEqual(['password-unreadable'])
    expect(unreadable.find((r) => r.found.name === 'Billing')?.found.notes).toEqual(['no-password'])
  })

  it('reads the user name older versions kept in the configuration', () => {
    const [r] = parseDbeaverDataSources(
      { connections: { a: { provider: 'mysql', driver: 'mysql5', name: 'Old', configuration: { host: 'h', user: 'root', password: 'pw' } } } },
      null,
      'P'
    )
    expect(r.found).toMatchObject({ username: 'root', hasPassword: true })
    expect(r.secrets.password).toBe('pw')
  })

  it('survives a file that is not what it claims to be', () => {
    const hostile = JSON.parse(
      '{"connections":{"__proto__":{"provider":"postgresql","configuration":{"host":"x"}},"a":null,"b":[1],"c":{"provider":7,"configuration":{"host":{"x":1},"port":"99999"}}}}'
    )
    // A credentials object whose PROTOTYPE holds a login: it must not be read.
    const rows = parseDbeaverDataSources(hostile, { __proto__: { '#connection': { password: 'x' } } }, 'P')
    // `__proto__` as JSON gives is only a connection id like any other.
    expect(rows.map((r) => r.found.name)).toEqual(['x', 'c'])
    expect(rows[0].found).toMatchObject({ kind: 'postgres', host: 'x', hasPassword: false })
    expect(rows[1].found).toMatchObject({ host: '', port: 0, skip: { code: 'engine', engine: '7' } })
    expect(rows.every((r) => r.secrets.password === undefined)).toBe(true)
    expect(({} as Record<string, unknown>).provider).toBeUndefined()
    expect(parseDbeaverDataSources(null, null, 'P')).toEqual([])
    expect(parseDbeaverDataSources({ connections: 'no' }, null, 'P')).toEqual([])
  })
})

describe('DBeaver logins, tunnels and network profiles', () => {
  /** One connection called C, with whatever else the file holds. */
  const one = (connection: Record<string, unknown>, credentials: unknown = null, file: Record<string, unknown> = {}) =>
    parseDbeaverDataSources({ ...file, connections: { c: { provider: 'postgresql', name: 'C', ...connection } } }, credentials, 'P')[0]

  it('lets a login written into the configuration win, as DBeaver does, but not an empty one', () => {
    const stored = { c: { '#connection': { user: 'stored-user', password: 'stored-pass' } } }
    const written = one({ configuration: { host: 'h', user: 'cfg-user', password: 'cfg-pass' } }, stored)
    expect(written.found.username).toBe('cfg-user')
    expect(written.secrets.password).toBe('cfg-pass')
    const empty = one({ configuration: { host: 'h', user: '', password: '' } }, stored)
    expect(empty.found.username).toBe('stored-user')
    expect(empty.secrets.password).toBe('stored-pass')
  })

  it('keeps a password exactly as it was saved, spaces and all', () => {
    expect(one({ configuration: { host: 'h' } }, { c: { '#connection': { password: ' pw ' } } }).secrets.password).toBe(' pw ')
  })

  it('reads a connection saved as a URL from its URL, and one saved as fields from its fields', () => {
    const cfg = { host: 'stale', port: '1', database: 'old', url: 'jdbc:postgresql://fresh:6543/new' }
    expect(one({ configuration: { ...cfg, configurationType: 'URL' } }).found).toMatchObject({ host: 'fresh', port: 6543, database: 'new' })
    expect(one({ configuration: { ...cfg, configurationType: 'MANUAL' } }).found).toMatchObject({ host: 'stale', port: 1, database: 'old' })
  })

  it('counts a tunnel password only when DBeaver was told to save it', () => {
    const handler = { enabled: true, properties: { host: 'b', authType: 'PASSWORD' } }
    const creds = { c: { 'network/ssh_tunnel': { user: 'u', password: 'left-over' } } }
    const unsaved = one({ configuration: { host: 'h', handlers: { ssh_tunnel: handler } } }, creds)
    expect(unsaved.found.ssh).toMatchObject({ username: 'u', hasSecret: false })
    expect(unsaved.secrets.sshSecret).toBeUndefined()
    const saved = one({ configuration: { host: 'h', handlers: { ssh_tunnel: { ...handler, 'save-password': true } } } }, creds)
    expect(saved.found.ssh?.hasSecret).toBe(true)
    expect(saved.secrets.sshSecret).toBe('left-over')
  })

  it('takes the tunnel from the network profile a connection names', () => {
    const file = {
      'network-profiles': {
        Bastion: {
          handlers: {
            ssh_tunnel: { type: 'TUNNEL', enabled: true, 'save-password': true, properties: { host: 'bastion.corp', port: 2200, authType: 'PASSWORD' } }
          }
        },
        Off: { handlers: { ssh_tunnel: { enabled: false, properties: { host: 'unused.example' } } } }
      }
    }
    const creds = {
      'profile:Bastion': { 'network/ssh_tunnel/profile/Bastion': { user: 'jump', password: 'profile-secret' } },
      c: { 'network/ssh_tunnel': { user: 'own', password: 'own-secret' } }
    }
    const handlers = { ssh_tunnel: { enabled: true, 'save-password': true, properties: { host: 'own.example', authType: 'PASSWORD' } } }

    const viaProfile = one({ configuration: { host: 'db', 'config-profile': 'Bastion', handlers } }, creds, file)
    expect(viaProfile.found.ssh).toEqual({ host: 'bastion.corp', port: 2200, username: 'jump', auth: 'password', hasSecret: true })
    expect(viaProfile.secrets.sshSecret).toBe('profile-secret')
    expect(viaProfile.found.notes).not.toContain('ssh-profile-missing')

    // A profile whose tunnel is off leaves the connection's own in place.
    const ownTunnel = one({ configuration: { host: 'db', 'config-profile': 'Off', handlers } }, creds, file)
    expect(ownTunnel.found.ssh).toMatchObject({ host: 'own.example', username: 'own' })
    expect(ownTunnel.secrets.sshSecret).toBe('own-secret')

    // One that is not there is said, not guessed at.
    const lost = one({ configuration: { host: 'db', 'config-profile': 'Gone' } }, creds, file)
    expect(lost.found.ssh).toBeNull()
    expect(lost.found.notes).toContain('ssh-profile-missing')
  })

  it('says what of a tunnel does not come along', () => {
    const tunnel = (properties: Record<string, unknown>) =>
      one({ configuration: { host: 'h', handlers: { ssh_tunnel: { enabled: true, properties: { host: 'b', ...properties } } } } }).found
    expect(tunnel({ authType: 'PASSWORD', 'jumpServer0.enabled': 'true' }).notes).toContain('ssh-jump')
    expect(tunnel({ authType: 'PASSWORD', 'jumpServer0.enabled': false }).notes).not.toContain('ssh-jump')

    const inline = tunnel({ authType: 'PUBLIC_KEY' })
    expect(inline.ssh).toMatchObject({ auth: 'key', hasSecret: false })
    expect(inline.ssh?.keyPath).toBeUndefined()
    expect(inline.notes).toContain('ssh-key-inline')
    // Nothing to give the server: it uses the default key in ~/.ssh, as the note says.
    expect(inline.ssh && tunnelCredential(inline.ssh)).toBeNull()

    expect(tunnel({ authType: 'PUBLIC_KEY', keyPath: 'C:\\keys\\me.ppk' }).notes).toContain('ssh-ppk')

    const noAddress = tunnel({ host: '' })
    expect(noAddress.ssh).toBeNull()
    expect(noAddress.notes).toContain('ssh-incomplete')
  })

  it('says when a proxy or another tunnel is in the way, while it is switched on', () => {
    const proxy = (enabled: boolean) =>
      one({ configuration: { host: 'h', handlers: { socks_proxy: { type: 'PROXY', enabled, properties: { 'socks-host': 'p' } } } } }).found.notes
    expect(proxy(true)).toContain('network-handler')
    expect(proxy(false)).not.toContain('network-handler')
  })

  it('notes certificate files only on an SSL handler that is on', () => {
    const ssl = (enabled: boolean) =>
      one({ configuration: { host: 'h', handlers: { postgre_ssl: { enabled, properties: { 'ssl.ca.cert': '/certs/ca.pem' } } } } }).found
    expect(ssl(true)).toMatchObject({ ssl: true })
    expect(ssl(true).notes).toContain('ssl-files')
    expect(ssl(false)).toMatchObject({ ssl: false })
    expect(ssl(false).notes).not.toContain('ssl-files')
  })
})

describe('DBeaver engines', () => {
  it('maps the providers PMF Ops speaks and names the rest', () => {
    expect(dbeaverKind('postgresql', 'postgres-jdbc')).toEqual({ kind: 'postgres', engine: 'PostgreSQL' })
    expect(dbeaverKind('sqlserver', 'microsoft')).toEqual({ kind: 'mssql', engine: 'SQL Server' })
    expect(dbeaverKind('clickhouse', 'com_clickhouse')).toEqual({ kind: 'clickhouse', engine: 'ClickHouse' })
    expect(dbeaverKind('sqlite', 'sqlite_jdbc')).toEqual({ kind: null, engine: 'SQLite' })
    expect(dbeaverKind('somethingnew', 'drv')).toEqual({ kind: null, engine: 'somethingnew' })
    // A provider id is never looked up on the prototype.
    expect(dbeaverKind('constructor', '')).toEqual({ kind: null, engine: 'constructor' })
  })

  it('tells Sybase apart from SQL Server, which share a provider', () => {
    expect(dbeaverKind('mssql', 'jtds_sybase')).toEqual({ kind: null, engine: 'Sybase' })
    expect(dbeaverKind('mssql', 'mssql_jdbc_ms_new')).toEqual({ kind: 'mssql', engine: 'SQL Server' })
  })
})

describe('JDBC URLs', () => {
  it('reads host, port, database and TLS', () => {
    expect(parseJdbcUrl('jdbc:postgresql://db.example.com:6432/app?sslmode=require')).toEqual({
      host: 'db.example.com',
      port: 6432,
      database: 'app',
      ssl: true
    })
    expect(parseJdbcUrl('jdbc:mysql://a,b:3307/x')).toMatchObject({ host: 'a', port: null, database: 'x' })
    expect(parseJdbcUrl('jdbc:postgresql://[::1]:5432/db')).toMatchObject({ host: '::1', port: 5432 })
    expect(parseJdbcUrl('jdbc:clickhouse://ch:8443/default?ssl=true')).toMatchObject({ host: 'ch', port: 8443, ssl: true })
    expect(parseJdbcUrl('not a url')).toBeNull()
  })
})

describe('HeidiSQL passwords', () => {
  it('reads back what HeidiSQL wrote, whatever salt it picked', () => {
    for (const salt of [1, 5, 9]) {
      expect(decodeHeidiPassword(heidiEncode("it's \"q\" & $x", salt))).toBe("it's \"q\" & $x")
    }
    expect(decodeHeidiPassword(heidiEncode('wachtwoord', 3))).toBe('wachtwoord')
  })

  it('reads the values HeidiSQL is known to have written', () => {
    expect(decodeHeidiPassword('7A6B797A6')).toBe('test')
    expect(decodeHeidiPassword('7C6D7B7C3A8')).toBe('test2')
    expect(decodeHeidiPassword('787769784')).toBe('tset')
    expect(decodeHeidiPassword('802')).toBe('~')
    expect(decodeHeidiPassword('6A6A6A9')).toBe('aaa')
  })

  it('wraps a character that went past 255 back round', () => {
    expect(decodeHeidiPassword(heidiEncode('\u00fa\u00fe', 7))).toBe('\u00fa\u00fe')
  })

  it('reads the wide form HeidiSQL writes for a password with a character past 255', () => {
    for (const password of ['\u20acuro', 'wachtwoord\u20ac', '\u03a9mega \ud83d\ude42']) {
      for (const salt of [1, 9]) expect(decodeHeidiPassword(heidiEncodeWide(password, salt))).toBe(password)
    }
    // A unit pushed past 0xFFFF wraps back round.
    expect(decodeHeidiPassword(heidiEncodeWide('\uffff\u20ac', 3))).toBe('\uffff\u20ac')
  })

  it('reads an empty password, which HeidiSQL stores as the digit alone', () => {
    expect(decodeHeidiPassword('4')).toBe('')
  })

  it('refuses text HeidiSQL did not write, rather than storing a wrong password', () => {
    expect(decodeHeidiPassword('')).toBe('')
    expect(decodeHeidiPassword('plain password')).toBeNull()
    expect(decodeHeidiPassword('ABC')).toBeNull()
    expect(decodeHeidiPassword('ZZ3')).toBeNull()
    // The wide form is four digits a character: this is neither form.
    expect(decodeHeidiPassword('00410')).toBeNull()
  })
})

/** What `reg export` writes for HeidiSQL's key, before it is encoded as UTF-16. */
const REG_EXPORT = [
  'Windows Registry Editor Version 5.00',
  '',
  '[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers]',
  '',
  '[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Local MySQL]',
  '"Host"="127.0.0.1"',
  '"User"="root"',
  `"Password"="${heidiEncode('rootpw', 4)}"`,
  '"Port"="3307"',
  '"NetType"=dword:00000000',
  '"Databases"="shop;crm"',
  '"Comment"="first line',
  'second line, with a \\"quote\\" and [brackets]"',
  '"SSL_Active"=dword:00000001',
  '',
  '[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Klanten]',
  '"Folder"=dword:00000001',
  '',
  '[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Klanten\\Acme PG]',
  '"Host"="10.0.0.5"',
  '"User"="acme"',
  `"Password"="${heidiEncode('acme-pg', 2)}"`,
  '"Port"="5432"',
  '"NetType"=dword:00000009',
  '"SSHtunnelHost"="gw.acme.nl"',
  '"SSHtunnelHostPort"=dword:00000016',
  '"SSHtunnelUser"="beheer"',
  `"SSHtunnelPassword"="${heidiEncode('ssh-pw', 6)}"`,
  '',
  '[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Klanten\\Acme MSSQL]',
  '"Host"="sql.acme.nl"',
  '"NetType"=dword:00000004',
  '"WindowsAuth"=dword:00000001',
  '"User"="ACME\\\\me"',
  '',
  '[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Pipe]',
  '"Host"="."',
  '"NetType"=dword:00000001',
  '',
  '[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Notes db]',
  '"Host"="C:\\\\data\\\\notes.sqlite3"',
  '"NetType"=dword:0000000a',
  '"Layout"=hex:01,02,03,\\',
  '  04,05',
  '',
  '[HKEY_CURRENT_USER\\Software\\Other]',
  '"Host"="not heidisql"',
  ''
].join('\r\n')

describe('HeidiSQL in the registry', () => {
  const keys = parseRegExport(REG_EXPORT)
  const rows = heidiSessionsToConnections(keys, 'the registry')
  const byName = (name: string) => {
    const r = rows.find((x) => x.found.name === name)
    if (!r) throw new Error(`no row ${name}`)
    return r
  }

  it('reads keys, folders, text and numbers, and passes over what it does not need', () => {
    expect(keys.map((k) => k.path.join('/'))).toEqual(['Local MySQL', 'Klanten', 'Klanten/Acme PG', 'Klanten/Acme MSSQL', 'Pipe', 'Notes db'])
    expect(keys[0].values).toMatchObject({
      Host: '127.0.0.1',
      NetType: 0,
      SSL_Active: 1,
      Comment: 'first line\nsecond line, with a "quote" and [brackets]'
    })
    expect(keys[3].values.User).toBe('ACME\\me')
    expect(keys[5].values).toEqual({ Host: 'C:\\data\\notes.sqlite3', NetType: 10 })
  })

  it('turns a session into a connection, with the first database it lists', () => {
    expect(byName('Local MySQL').found).toMatchObject({
      source: 'heidisql',
      kind: 'mysql',
      host: '127.0.0.1',
      port: 3307,
      database: 'shop',
      username: 'root',
      ssl: true,
      hasPassword: true,
      folder: [],
      skip: null
    })
    expect(byName('Local MySQL').secrets).toEqual({ password: 'rootpw' })
  })

  it('keeps the folder and the SSH tunnel its type had on', () => {
    const r = byName('Acme PG')
    expect(r.found).toMatchObject({ kind: 'postgres', folder: ['Klanten'], hasPassword: true })
    expect(r.found.ssh).toEqual({ host: 'gw.acme.nl', port: 22, username: 'beheer', auth: 'password', hasSecret: true })
    expect(r.secrets).toEqual({ password: 'acme-pg', sshSecret: 'ssh-pw' })
  })

  it('imports SQL Server with Windows authentication but says it needs a SQL login', () => {
    expect(byName('Acme MSSQL').found).toMatchObject({ kind: 'mssql', username: '', port: 1433, notes: ['windows-auth'] })
  })

  it('skips a named pipe and SQLite with the reason', () => {
    expect(byName('Pipe').found.skip).toEqual({ code: 'transport', transport: 'a named pipe' })
    expect(byName('Notes db').found.skip).toEqual({ code: 'engine', engine: 'SQLite' })
    expect(rows.find((r) => r.found.name === 'Klanten')).toBeUndefined()
  })

  it('ignores keys outside HeidiSQL', () => {
    expect(parseRegExport('Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Other\\X]\r\n"Host"="a"\r\n')).toEqual([])
  })
})

describe('HeidiSQL session types and switches', () => {
  /** One session called S, at host h. */
  const session = (values: HeidiKey['values']) => heidiSessionsToConnections([{ path: ['S'], values: { Host: 'h', ...values } }], 'file')[0].found

  it('knows the types HeidiSQL added later', () => {
    expect(session({ NetType: 16, SSHtunnelActive: 0 })).toMatchObject({ kind: 'mysql', engine: 'MySQL on RDS', port: 3306, skip: null })
    expect(session({ NetType: 17 }).skip).toEqual({ code: 'engine', engine: 'SQLite' })
    expect(session({ NetType: 19 }).skip).toEqual({ code: 'engine', engine: 'Oracle' })
    expect(session({ NetType: 20 }).skip).toEqual({ code: 'engine', engine: 'Snowflake' })
    expect(session({ NetType: 21 }).skip).toEqual({ code: 'transport', transport: 'ODBC' })
    expect(session({ NetType: 99 }).skip).toEqual({ code: 'engine', engine: 'HeidiSQL type 99' })
  })

  it('brings ClickHouse over on its HTTP port, and says so', () => {
    expect(session({ NetType: 18, Port: '9004' })).toMatchObject({ kind: 'clickhouse', port: 8123, notes: ['no-password', 'clickhouse-port'] })
  })

  it('reads TLS and the tunnel as HeidiSQL does, for sessions older than their switches too', () => {
    // No SSL_Active: TLS was on if a key file was set.
    expect(session({ NetType: 0, SSL_Key: 'C:\\certs\\client.key' })).toMatchObject({ ssl: true, notes: ['no-password', 'ssl-files'] })
    // Switched off, the certificate files left behind are not missed.
    expect(session({ NetType: 0, SSL_Active: 0, SSL_Key: 'C:\\certs\\client.key' })).toMatchObject({ ssl: false, notes: ['no-password'] })
    // No SSHtunnelActive: the "MySQL (SSH tunnel)" type had one...
    expect(session({ NetType: 2, SSHtunnelHost: 'gw' }).ssh).toMatchObject({ host: 'gw', port: 22 })
    // ...and a session saved since then says whether it does.
    expect(session({ NetType: 2, SSHtunnelActive: 0, SSHtunnelHost: 'gw' }).ssh).toBeNull()
    expect(session({ NetType: 4, SSHtunnelActive: 1, SSHtunnelHost: 'gw', SSHtunnelHostPort: 2222 }).ssh).toMatchObject({ host: 'gw', port: 2222 })
    expect(session({ NetType: 0, SSHtunnelHost: 'gw' }).ssh).toBeNull()
    // On, with nowhere to go.
    expect(session({ NetType: 9 })).toMatchObject({ ssh: null, notes: ['no-password', 'ssh-incomplete'] })
  })

  it('says when the tunnel key is a PuTTY file', () => {
    const s = session({ NetType: 0, SSHtunnelActive: 1, SSHtunnelHost: 'gw', SSHtunnelUser: 'u', SSHtunnelPrivateKey: 'C:\\keys\\me.PPK' })
    expect(s.ssh).toEqual({ host: 'gw', port: 22, username: 'u', auth: 'key', keyPath: 'C:\\keys\\me.PPK', hasSecret: false })
    expect(s.notes).toContain('ssh-ppk')
  })

  it('takes a key with a Folder value for a folder, whatever the value is', () => {
    const rows = heidiSessionsToConnections(
      [
        { path: ['Old'], values: { Folder: 0 } },
        { path: ['Old', 'Db'], values: { Host: 'h', NetType: 0 } }
      ],
      'file'
    )
    expect(rows.map((r) => [r.found.name, r.found.folder])).toEqual([['Db', ['Old']]])
  })
})

describe('a HeidiSQL settings file', () => {
  const FILE = [
    'Servers\\Klanten\\Folder<|||>3<|||>1',
    'Servers\\Klanten\\Acme\\Host<|||>1<|||>db.acme.nl',
    'Servers\\Klanten\\Acme\\User<|||>1<|||>acme',
    `Servers\\Klanten\\Acme\\Password<|||>1<|||>${heidiEncode('pw<|||>odd', 5)}`,
    'Servers\\Klanten\\Acme\\NetType<|||>3<|||>8',
    'Servers\\Klanten\\Acme\\Port<|||>1<|||>5432',
    'Servers\\Klanten\\Acme\\Comment<|||>1<|||>line one<}}}><{{{>line two',
    'MainWinMaximized<|||>3<|||>1'
  ].join('\r\n')

  it('is recognised, and reads the same as the registry', () => {
    expect(looksLikeHeidiSettings(FILE)).toBe(true)
    expect(looksLikeHeidiSettings('{"connections":{}}')).toBe(false)
    const rows = heidiSessionsToConnections(parseHeidiSettingsFile(`\uFEFF${FILE}`), 'settings.txt')
    expect(rows).toHaveLength(1)
    expect(rows[0].found).toMatchObject({ name: 'Acme', folder: ['Klanten'], kind: 'postgres', host: 'db.acme.nl', port: 5432 })
    expect(rows[0].secrets.password).toBe('pw<|||>odd')
  })
})

describe("HeidiSQL's settings.json", () => {
  const SETTINGS = {
    MainWinMaximized: true,
    Servers: {
      Klanten: {
        Folder: true,
        Acme: {
          Host: 'db.acme.nl',
          NetType: 9,
          Port: '5432',
          User: 'acme',
          Password: heidiEncode('acme-json', 3),
          SSL_Active: true,
          SSHtunnelActive: false,
          SSHtunnelHost: 'gw.acme.nl'
        }
      },
      Dev: { Host: 'localhost', NetType: 0, LoginPrompt: false }
    }
  }

  it('reads the same tree as the registry, its flags written as booleans', () => {
    expect(looksLikeHeidiJson(SETTINGS)).toBe(true)
    expect(looksLikeHeidiJson({ connections: {} })).toBe(false)
    expect(looksLikeHeidiJson(null)).toBe(false)
    const keys = parseHeidiJsonSettings(SETTINGS)
    expect(keys.map((k) => k.path.join('/'))).toEqual(['Klanten', 'Klanten/Acme', 'Dev'])
    const rows = heidiSessionsToConnections(keys, 'settings.json')
    expect(rows.map((r) => r.found.name)).toEqual(['Acme', 'Dev'])
    expect(rows[0].found).toMatchObject({ folder: ['Klanten'], kind: 'postgres', port: 5432, ssl: true, ssh: null, hasPassword: true })
    expect(rows[0].secrets.password).toBe('acme-json')
    expect(rows[1].found).toMatchObject({ kind: 'mysql', notes: ['no-password'] })
  })

  it('is looked for where each OS keeps it', () => {
    expect(heidiSettingsJsonPaths('win32', { LOCALAPPDATA: 'L' }, 'H')).toEqual([join('L', 'heidisql', 'settings.json')])
    expect(heidiSettingsJsonPaths('linux', {}, '/home/me')).toEqual([join('/home/me', '.config', 'heidisql', 'settings.json')])
    expect(heidiSettingsJsonPaths('linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/me')).toEqual([join('/cfg', 'heidisql', 'settings.json')])
    expect(heidiSettingsJsonPaths('darwin', {}, '/Users/me')).toEqual([
      join('/Users/me', '.config', 'heidisql', 'settings.json'),
      join('/Users/me', 'Library', 'Application Support', 'heidisql', 'settings.json')
    ])
  })
})

describe('for the window', () => {
  it('knows a connection that is already here', () => {
    const r = { kind: 'postgres' as const, host: 'PG.internal', port: 5433, database: 'orders', username: 'orders_app' }
    expect(sameDatabase(r, { ...r, host: 'pg.internal' })).toBe(true)
    expect(sameDatabase(r, { ...r, port: 5432 })).toBe(false)
  })

  it('gives connections that share a tunnel the same key', () => {
    expect(sshTunnelKey({ host: 'B.example', port: 22, username: 'u', auth: 'key', hasSecret: false })).toBe(
      sshTunnelKey({ host: 'b.example', port: 22, username: 'u', auth: 'password', hasSecret: true })
    )
  })

  it('gives a tunnel a credential only when there is one to give', () => {
    const t = { host: 'b', port: 22, username: 'u', hasSecret: true }
    expect(tunnelCredential({ ...t, auth: 'key', keyPath: '/k' })).toBe('key')
    expect(tunnelCredential({ ...t, auth: 'key' })).toBeNull()
    expect(tunnelCredential({ ...t, auth: 'password' })).toBe('password')
    expect(tunnelCredential({ ...t, auth: 'password', hasSecret: false })).toBeNull()
    expect(tunnelCredential({ ...t, auth: 'agent' })).toBeNull()
  })

  it('drops a connection found twice, keeping the first', () => {
    const rows = parseDbeaverDataSources(DATA_SOURCES, CREDENTIALS, 'General')
    expect(dedupeParsed([...rows, ...rows.map((r) => ({ ...r, secrets: {} }))])).toHaveLength(rows.length)
  })
})

// ------------------------------------------------------------------ main

function workspace(home: string, project = 'General', data: unknown = DATA_SOURCES, creds: unknown = CREDENTIALS): string {
  const dir = join(home, '.local', 'share', 'DBeaverData', 'workspace6', project, '.dbeaver')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'data-sources.json'), JSON.stringify(data))
  if (creds) writeFileSync(join(dir, 'credentials-config.json'), dbeaverEncrypt(creds))
  return dir
}

function deps(home: string, over: Partial<DbImportDeps> = {}): DbImportDeps {
  return {
    platform: 'linux',
    env: {},
    home,
    reg: async () => ({ code: 1 }),
    tmpDir: home,
    list: () => [],
    pickFile: async () => null,
    ...over
  }
}

const SECRETS = ['pg-secret-1', 'key-passphrase', 'shop-secret-2', 'ch-secret-4', 'jump-secret-6', 'rootpw', 'acme-pg', 'ssh-pw']

describe('DBeaver credentials file', () => {
  it('opens with the key DBeaver uses', () => {
    expect(decryptDbeaverCredentials(dbeaverEncrypt(CREDENTIALS))).toEqual(CREDENTIALS)
  })

  it('refuses what it cannot open', () => {
    expect(() => decryptDbeaverCredentials(Buffer.from('short'))).toThrow()
    expect(() => decryptDbeaverCredentials(randomBytes(64))).toThrow()
  })

  it('is the one paired with each data-sources file', () => {
    expect(dbeaverCredentialsFile(join('p', '.dbeaver', 'data-sources.json'))).toBe(join('p', '.dbeaver', 'credentials-config.json'))
    expect(dbeaverCredentialsFile(join('p', '.dbeaver', 'data-sources-2.json'))).toBe(join('p', '.dbeaver', 'credentials-config-2.json'))
  })
})

describe('where DBeaver is looked for', () => {
  it('names each platform’s workspace, then the one an upgrade left behind', () => {
    const none = () => []
    expect(dbeaverWorkspaceRoots('win32', { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'C:\\Users\\me', none).map((r) => r.path)).toEqual([
      join('C:\\Users\\me\\AppData\\Roaming', 'DBeaverData', 'workspace6'),
      join('C:\\Users\\me', '.dbeaver4')
    ])
    expect(dbeaverWorkspaceRoots('darwin', {}, '/Users/me', none)[0].path).toBe(join('/Users/me', 'Library', 'DBeaverData', 'workspace6'))
    const linux = dbeaverWorkspaceRoots('linux', {}, '/home/me', none).map((r) => r.path)
    expect(linux[0]).toBe(join('/home/me', '.local', 'share', 'DBeaverData', 'workspace6'))
    expect(linux.some((p) => p.includes('io.dbeaver.DBeaverCommunity'))).toBe(true)
    expect(linux.some((p) => p.includes(join('snap', 'dbeaver-ce')))).toBe(true)
  })

  it('finds the workspace of the Microsoft Store package too', () => {
    const list = (path: string) => (path === join('L', 'Packages') ? ['DBeaverCorp.DBeaverCE_1abc', 'Microsoft.WindowsTerminal_8w'] : [])
    expect(dbeaverWorkspaceRoots('win32', { APPDATA: 'A', LOCALAPPDATA: 'L' }, 'H', list).map((r) => r.path)).toEqual([
      join('A', 'DBeaverData', 'workspace6'),
      join('L', 'Packages', 'DBeaverCorp.DBeaverCE_1abc', 'LocalCache', 'Roaming', 'DBeaverData', 'workspace6'),
      join('H', '.dbeaver4')
    ])
  })
})

describe('a DBeaver project on disk', () => {
  let dir: string
  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), 'dbimport-project-')), '.dbeaver')
    mkdirSync(dir, { recursive: true })
  })

  it('reads every data-sources file, each with its own credentials, and a profile one defines for another', () => {
    writeFileSync(
      join(dir, 'data-sources.json'),
      JSON.stringify({
        'network-profiles': {
          Bastion: { handlers: { ssh_tunnel: { enabled: true, 'save-password': true, properties: { host: 'bastion.corp', authType: 'PASSWORD' } } } }
        },
        connections: { a: { provider: 'mysql', name: 'First', 'save-password': true, configuration: { host: 'one' } } }
      })
    )
    writeFileSync(
      join(dir, 'credentials-config.json'),
      dbeaverEncrypt({
        a: { '#connection': { user: 'u1', password: 'first-secret' } },
        'profile:Bastion': { 'network/ssh_tunnel/profile/Bastion': { user: 'jump', password: 'profile-secret' } }
      })
    )
    writeFileSync(
      join(dir, 'data-sources-2.json'),
      JSON.stringify({
        connections: { b: { provider: 'postgresql', name: 'Second', 'save-password': true, configuration: { host: 'two', 'config-profile': 'Bastion' } } }
      })
    )
    writeFileSync(join(dir, 'credentials-config-2.json'), dbeaverEncrypt({ b: { '#connection': { user: 'u2', password: 'second-secret' } } }))

    const rows = readDbeaverProject(dir, 'P')
    expect(rows.map((r) => [r.found.name, r.found.username, r.secrets.password])).toEqual([
      ['First', 'u1', 'first-secret'],
      ['Second', 'u2', 'second-secret']
    ])
    expect(rows[1].found.ssh).toMatchObject({ host: 'bastion.corp', username: 'jump', hasSecret: true })
    expect(rows[1].secrets.sshSecret).toBe('profile-secret')
  })

  it('says a saved password could not be read when its credentials file is missing or will not open', () => {
    writeFileSync(join(dir, 'data-sources.json'), JSON.stringify(DATA_SOURCES))
    const notes = () => Object.fromEntries(readDbeaverProject(dir, 'P').map((r) => [r.found.name, r.found.notes]))
    expect(notes()).toMatchObject({ Orders: ['password-unreadable'], Billing: ['no-password'] })
    writeFileSync(join(dir, 'credentials-config.json'), randomBytes(64))
    expect(notes()).toMatchObject({ Orders: ['password-unreadable'], Billing: ['no-password'] })
  })
})

describe('scanning and committing', () => {
  let home: string
  beforeEach(() => {
    resetDbImportsForTests()
    home = mkdtempSync(join(tmpdir(), 'dbimport-'))
  })

  it('finds both apps and hands the window no password at all', async () => {
    workspace(home)
    const tmp = mkdtempSync(join(tmpdir(), 'dbimport-tmp-'))
    const r = await scanDbImport(
      {},
      deps(home, { platform: 'win32', env: { APPDATA: join(home, '.local', 'share') }, reg: regExport(REG_EXPORT), tmpDir: tmp })
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.sources).toEqual([
      { source: 'dbeaver', state: 'found', origins: ['General'] },
      { source: 'heidisql', state: 'found', origins: ['the registry'] }
    ])
    expect(r.connections.filter((c) => c.source === 'dbeaver')).toHaveLength(6)
    expect(r.connections.filter((c) => c.source === 'heidisql')).toHaveLength(5)
    expect(new Set(r.connections.map((c) => c.key)).size).toBe(r.connections.length)
    const wire = JSON.stringify(r)
    for (const s of SECRETS) expect(wire).not.toContain(s)
    expect(wire).not.toContain(heidiEncode('rootpw', 4))
    // The export the registry was read from is gone.
    expect(readdirSync(tmp)).toEqual([])
  })

  it('says when neither app has anything here', async () => {
    const r = await scanDbImport({}, deps(home))
    expect(r.ok && r.sources).toEqual([
      { source: 'dbeaver', state: 'none' },
      { source: 'heidisql', state: 'none' }
    ])
  })

  it('says when the registry could not be read', async () => {
    const r = await scanDbImport({}, deps(home, { platform: 'win32', reg: async () => ({ code: -1 }) }))
    expect(r.ok && r.sources[1]).toEqual({ source: 'heidisql', state: 'error', error: "HeidiSQL's settings in the registry could not be read." })
  })

  it('finds what an upgrade left behind once, under the current workspace', async () => {
    workspace(home)
    const legacy = join(home, '.dbeaver4', 'General', '.dbeaver')
    mkdirSync(legacy, { recursive: true })
    writeFileSync(join(legacy, 'data-sources.json'), JSON.stringify(DATA_SOURCES))
    writeFileSync(join(legacy, 'credentials-config.json'), dbeaverEncrypt(CREDENTIALS))
    const r = await scanDbImport({}, deps(home))
    if (!r.ok) throw new Error('scan failed')
    expect(r.connections).toHaveLength(6)
    expect(r.connections.every((c) => c.origin === 'General')).toBe(true)
    expect(r.sources[0]).toEqual({ source: 'dbeaver', state: 'found', origins: ['General'] })
  })

  it('finds HeidiSQL’s settings.json where a newer build keeps it', async () => {
    const dir = join(home, 'cfg', 'heidisql')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ Servers: { Dev: { Host: 'localhost', NetType: 0, Password: heidiEncode('dev-pw', 2) } } }))
    const r = await scanDbImport({}, deps(home, { env: { XDG_CONFIG_HOME: join(home, 'cfg') } }))
    if (!r.ok) throw new Error('scan failed')
    expect(r.sources[1]).toEqual({ source: 'heidisql', state: 'found', origins: ['settings.json'] })
    expect(r.connections).toMatchObject([{ name: 'Dev', source: 'heidisql', origin: 'settings.json', hasPassword: true }])
    expect(JSON.stringify(r)).not.toContain('dev-pw')
  })

  it('takes a session in both settings.json and the registry from settings.json', async () => {
    const local = join(home, 'Local')
    mkdirSync(join(local, 'heidisql'), { recursive: true })
    writeFileSync(
      join(local, 'heidisql', 'settings.json'),
      JSON.stringify({
        Servers: {
          'Local MySQL': { Host: '127.0.0.1', NetType: 0, Port: '3307', User: 'root', Databases: 'shop;crm', SSL_Active: true, Password: heidiEncode('newer', 5) }
        }
      })
    )
    const r = await scanDbImport({}, deps(home, { platform: 'win32', env: { APPDATA: join(home, 'Roaming'), LOCALAPPDATA: local }, reg: regExport(REG_EXPORT) }))
    if (!r.ok) throw new Error('scan failed')
    expect(r.sources[1]).toEqual({ source: 'heidisql', state: 'found', origins: ['settings.json', 'the registry'] })
    const mine = r.connections.filter((c) => c.name === 'Local MySQL')
    expect(mine).toHaveLength(1)
    expect(mine[0].origin).toBe('settings.json')
    const stored: Record<string, string> = {}
    commitDbImport({ token: r.token, databases: { [mine[0].key]: 'db-1' }, servers: {} }, (id, v) => ((stored[id] = v), true))
    expect(JSON.parse(stored['db-1'])).toEqual({ password: 'newer' })
  })

  it('stores each password under the record it became, and a shared tunnel once', async () => {
    workspace(home)
    const r = await scanDbImport({}, deps(home))
    if (!r.ok) throw new Error('scan failed')
    const key = (name: string) => r.connections.find((c) => c.name === name)!.key
    const stored: Record<string, string> = {}
    const res = commitDbImport(
      {
        token: r.token,
        databases: { [key('Orders')]: 'db-1', [key('Shop')]: 'db-2', [key('Billing')]: 'db-3', [key('Analytics')]: 'db-4' },
        servers: { [key('Orders')]: 's-1', [key('Shop')]: 's-1', [key('Analytics')]: 's-2' }
      },
      (id, value) => {
        stored[id] = value
        return true
      }
    )
    expect(res).toEqual({ ok: true, stored: 4, failed: [] })
    expect(JSON.parse(stored['db-1'])).toEqual({ password: 'pg-secret-1' })
    expect(JSON.parse(stored['db-2'])).toEqual({ password: 'shop-secret-2' })
    expect(stored['db-3']).toBeUndefined()
    expect(stored['db-4']).toBeUndefined()
    expect(JSON.parse(stored['s-1'])).toEqual({ keyPath: '/home/me/.ssh/id_ed25519', passphrase: 'key-passphrase' })
    expect(JSON.parse(stored['s-2'])).toEqual({ password: 'jump-secret-6' })
  })

  it('is single use, and reports what this device would not store', async () => {
    workspace(home)
    const r = await scanDbImport({}, deps(home))
    if (!r.ok) throw new Error('scan failed')
    const k = r.connections.find((c) => c.name === 'Orders')!.key
    expect(commitDbImport({ token: r.token, databases: { [k]: 'db-1' }, servers: {} }, () => false)).toEqual({
      ok: false,
      stored: 0,
      failed: ['db-1']
    })
    const again = commitDbImport({ token: r.token, databases: { [k]: 'db-1' }, servers: {} }, () => true)
    expect(again.ok).toBe(false)
    expect(again.stored).toBe(0)
  })

  it('adds a picked file to the same import', async () => {
    const dir = workspace(join(home, 'other-machine'), 'Klant')
    const r1 = await scanDbImport({}, deps(home))
    if (!r1.ok) throw new Error('scan failed')
    const r2 = await scanDbImport({ pick: true, token: r1.token }, deps(home, { pickFile: async () => join(dir, 'data-sources.json') }))
    expect(r2.ok && r2.token).toBe(r1.token)
    expect(r2.ok && r2.picked).toEqual({ source: 'dbeaver', name: 'data-sources.json', found: 6, count: 6 })
    expect(r2.ok && r2.connections.every((c) => c.origin === 'Klant')).toBe(true)
    // The credentials beside the picked file came along.
    const stored: Record<string, string> = {}
    if (!r2.ok) return
    const k = r2.connections.find((c) => c.name === 'Orders')!.key
    commitDbImport({ token: r2.token, databases: { [k]: 'db-9' }, servers: {} }, (id, v) => ((stored[id] = v), true))
    expect(JSON.parse(stored['db-9']).password).toBe('pg-secret-1')
  })

  it('names a picked data-sources.json by its project, or by itself outside one', async () => {
    const loose = join(home, 'Downloads')
    mkdirSync(loose, { recursive: true })
    writeFileSync(join(loose, 'data-sources.json'), JSON.stringify(DATA_SOURCES))
    writeFileSync(join(loose, 'credentials-config.json'), dbeaverEncrypt(CREDENTIALS))
    const read = readPickedFile(join(loose, 'data-sources.json'))
    expect('rows' in read && [...new Set(read.rows.map((r) => r.found.origin))]).toEqual(['data-sources.json'])
    // The credentials beside it still came along.
    expect('rows' in read && read.rows.find((r) => r.found.name === 'Orders')?.secrets.password).toBe('pg-secret-1')
  })

  it('adds nothing when the picked file holds what was found already', async () => {
    const dir = workspace(home)
    const r1 = await scanDbImport({}, deps(home))
    if (!r1.ok) throw new Error('scan failed')
    const r2 = await scanDbImport({ pick: true, token: r1.token }, deps(home, { pickFile: async () => join(dir, 'data-sources.json') }))
    expect(r2.ok && r2.picked).toEqual({ source: 'dbeaver', name: 'data-sources.json', found: 6, count: 0 })
    expect(r2.ok && r2.connections).toEqual(r1.connections)
  })

  it('keeps the passwords while the dialog says so, and not after', async () => {
    workspace(home)
    const r = await scanDbImport({}, deps(home))
    if (!r.ok) throw new Error('scan failed')
    expect(touchDbImport(r.token)).toBe(true)
    expect(touchDbImport('not-a-token')).toBe(false)
    expect(touchDbImport(42)).toBe(false)
    discardDbImport(r.token)
    expect(touchDbImport(r.token)).toBe(false)
  })

  it('runs out when nothing renews it', async () => {
    workspace(home)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const r = await scanDbImport({}, deps(home))
      if (!r.ok) throw new Error('scan failed')
      vi.setSystemTime(Date.now() + 10 * 60_000)
      expect(touchDbImport(r.token)).toBe(true)
      vi.setSystemTime(Date.now() + 10 * 60_000)
      expect(touchDbImport(r.token)).toBe(true)
      vi.setSystemTime(Date.now() + 16 * 60_000)
      expect(touchDbImport(r.token)).toBe(false)
      const k = r.connections[0].key
      expect(commitDbImport({ token: r.token, databases: { [k]: 'db-1' }, servers: {} }, () => true)).toMatchObject({
        ok: false,
        stored: 0
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('stores nothing for a tunnel that signs in with an agent', async () => {
    workspace(
      home,
      'General',
      {
        connections: {
          a: {
            provider: 'postgresql',
            name: 'Agent',
            configuration: { host: 'h', handlers: { ssh_tunnel: { enabled: true, 'save-password': true, properties: { host: 'b', authType: 'AGENT' } } } }
          }
        }
      },
      { a: { 'network/ssh_tunnel': { user: 'u', password: 'ignored' } } }
    )
    const r = await scanDbImport({}, deps(home))
    if (!r.ok) throw new Error('scan failed')
    expect(r.connections[0].ssh).toMatchObject({ auth: 'agent', hasSecret: false })
    const stored: string[] = []
    const k = r.connections[0].key
    expect(commitDbImport({ token: r.token, databases: {}, servers: { [k]: 's-1' } }, (id) => (stored.push(id), true))).toEqual({
      ok: true,
      stored: 0,
      failed: []
    })
    expect(stored).toEqual([])
  })

  it('reads a HeidiSQL settings file, and refuses one that is neither app’s', () => {
    const heidi = join(home, 'portable_settings.txt')
    writeFileSync(heidi, `Servers\\Dev\\Host<|||>1<|||>localhost\r\nServers\\Dev\\NetType<|||>3<|||>0\r\n`)
    expect(readPickedFile(heidi)).toMatchObject({ source: 'heidisql', rows: [{ found: { name: 'Dev', kind: 'mysql' } }] })
    const junk = join(home, 'notes.txt')
    writeFileSync(junk, 'hello')
    expect(readPickedFile(junk)).toHaveProperty('error')
    const otherJson = join(home, 'package.json')
    writeFileSync(otherJson, '{"name":"x"}')
    expect(readPickedFile(otherJson)).toHaveProperty('error')
    expect(readPickedFile(join(home, 'not-there.json'))).toHaveProperty('error')
  })

  it('reads HeidiSQL’s settings.json and a .reg export when one is picked', () => {
    const json = join(home, 'settings.json')
    writeFileSync(json, JSON.stringify({ Servers: { Dev: { Host: 'localhost', NetType: 0 } } }))
    expect(readPickedFile(json)).toMatchObject({ source: 'heidisql', rows: [{ found: { name: 'Dev', origin: 'settings.json' } }] })

    const reg = join(home, 'heidisql.reg')
    writeFileSync(reg, utf16(REG_EXPORT))
    const read = readPickedFile(reg)
    expect('rows' in read && read.rows.map((r) => r.found.name)).toEqual(['Local MySQL', 'Acme PG', 'Acme MSSQL', 'Pipe', 'Notes db'])
    expect('rows' in read && read.rows[0].secrets.password).toBe('rootpw')

    const regedit4 = join(home, 'old.reg')
    writeFileSync(regedit4, 'REGEDIT4\r\n\r\n[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Dev]\r\n"Host"="localhost"\r\n"NetType"=dword:00000000\r\n')
    expect(readPickedFile(regedit4)).toMatchObject({ source: 'heidisql', rows: [{ found: { name: 'Dev' } }] })
  })

  it('cancelling the file dialog changes nothing', async () => {
    expect(await scanDbImport({ pick: true }, deps(home))).toEqual({ ok: false, cancelled: true })
  })
})

describe('the HeidiSQL registry read', () => {
  let tmp: string
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'dbimport-reg-'))
  })

  it('tells "not installed" from "could not read"', async () => {
    expect(await scanHeidiRegistry(async () => ({ code: 1 }), tmp)).toEqual({ state: 'none', rows: [] })
    expect((await scanHeidiRegistry(async () => ({ code: -1 }), tmp)).state).toBe('error')
    // There, but the export failed.
    expect((await scanHeidiRegistry(async (args) => ({ code: args[0] === 'query' ? 0 : 1 }), tmp)).state).toBe('error')
  })

  it('exports the key as UTF-16, so a name in any script comes through, and deletes the file', async () => {
    const calls: string[][] = []
    const body = [
      'Windows Registry Editor Version 5.00',
      '',
      '[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Caf\u00e9 \u6771\u4eac]',
      '"Host"="h"',
      '"NetType"=dword:00000000',
      ''
    ].join('\r\n')
    const r = await scanHeidiRegistry(regExport(body, calls), tmp)
    expect(r.state === 'found' && r.rows[0].found.name).toBe('Caf\u00e9 \u6771\u4eac')
    expect(calls.map((c) => c.slice(0, 2))).toEqual([
      ['query', 'HKCU\\Software\\HeidiSQL\\Servers'],
      ['export', 'HKCU\\Software\\HeidiSQL\\Servers']
    ])
    expect(calls[1][2].startsWith(tmp)).toBe(true)
    expect(readdirSync(tmp)).toEqual([])
  })

  it('deletes the export when reading it went wrong too', async () => {
    const r = await scanHeidiRegistry(async (args) => {
      if (args[0] === 'export') writeFileSync(args[2], 'partial')
      return { code: args[0] === 'export' ? 5 : 0 }
    }, tmp)
    expect(r.state).toBe('error')
    expect(readdirSync(tmp)).toEqual([])
  })

  it('deletes an export an earlier import was killed before deleting, and nothing else', async () => {
    const left = 'pmf-ops-heidisql-0b7e3c2a-1d4f-4e8a-9c6b-5a2d7f1e3b90.reg'
    writeFileSync(join(tmp, left), utf16(REG_EXPORT))
    writeFileSync(join(tmp, 'pmf-ops-heidisql-notes.reg'), 'not ours to delete')
    writeFileSync(join(tmp, 'other.reg'), 'not ours either')
    expect(await scanHeidiRegistry(async () => ({ code: 1 }), tmp)).toEqual({ state: 'none', rows: [] })
    expect(readdirSync(tmp).sort()).toEqual(['other.reg', 'pmf-ops-heidisql-notes.reg'])
  })

  it('says none for a key that holds only folders', async () => {
    const body = 'Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers\\Empty]\r\n"Folder"=dword:00000001\r\n'
    expect(await scanHeidiRegistry(regExport(body), tmp)).toEqual({ state: 'none', rows: [] })
  })
})
