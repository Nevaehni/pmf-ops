import { app, BrowserWindow, dialog } from 'electron'
import { execFile } from 'node:child_process'
import { createDecipheriv, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { mt } from './locale'
import {
  dbeaverProfiles,
  dedupeParsed,
  heidiSessionsToConnections,
  looksLikeHeidiJson,
  looksLikeHeidiSettings,
  parseDbeaverDataSources,
  parseHeidiJsonSettings,
  parseHeidiSettingsFile,
  parseRegExport,
  tunnelCredential,
  DB_IMPORT_MAX_CONNECTIONS,
  type DbeaverProfile,
  type DbImportCommitResult,
  type DbImportPicked,
  type DbImportScanResult,
  type DbImportSource,
  type DbImportSourceStatus,
  type FoundDbConnection,
  type ParsedDbConnection
} from '../../shared/dbImport'

// Finding DBeaver's and HeidiSQL's saved connections on this computer, and
// holding their passwords until the import says which records they belong to.
// What the rows mean, and why the passwords can be read at all, is in
// shared/dbImport.ts.
//
// Two things happen here that the window must never do itself:
//
//  * READING. The window does not choose a path. The scan looks where each app
//    keeps its settings, and a file the user picks is chosen in a dialog this
//    process opens. Nothing on the IPC surface takes a path.
//  * HOLDING THE PASSWORDS. They are kept here, by row, under a token that
//    expires, and stored by `commitDbImport` under the ids of the records the
//    window made -- through the same function `secrets:set` uses, so an
//    imported password is kept exactly as a typed one is. The window is told
//    only that a row has one.

/** DBeaver's own key for `credentials-config.json`. It is in DBeaver's source
 *  code, which is the point made in shared/dbImport.ts: this file is obscured,
 *  not protected, and DBeaver documents how to read it back. */
const DBEAVER_KEY = Buffer.from('babb4a9f774ab853c96c2d653dfe544a', 'hex')

const MAX_DATA_SOURCES_BYTES = 16 * 1024 * 1024
const MAX_CREDENTIALS_BYTES = 4 * 1024 * 1024
const MAX_HEIDI_FILE_BYTES = 8 * 1024 * 1024
const MAX_PROJECTS = 200

/**
 * How long found passwords wait for the import to say where they go. The
 * dialog renews this while it is open, so it only runs out once the window
 * has gone without saying so -- reloaded, crashed, or asleep past it.
 */
const PENDING_MS = 15 * 60 * 1000

/** Decrypt a DBeaver `credentials-config.json`: AES-128-CBC, the IV in the first 16 bytes. */
export function decryptDbeaverCredentials(bytes: Buffer): unknown {
  if (bytes.length < 32 || bytes.length % 16 !== 0) throw new Error('not a DBeaver credentials file')
  const decipher = createDecipheriv('aes-128-cbc', DBEAVER_KEY, bytes.subarray(0, 16))
  const plain = Buffer.concat([decipher.update(bytes.subarray(16)), decipher.final()])
  return JSON.parse(plain.toString('utf8'))
}

export interface DbeaverRoot {
  path: string
  /** Set on a workspace an upgrade has left behind, so its rows say so. */
  legacy?: string
}

/** A folder's entries, or none when it cannot be listed. */
export type ListDir = (path: string) => string[]

const listDir: ListDir = (path) => {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

/**
 * Where DBeaver keeps its workspace on this OS, the current location first.
 *
 * `DBeaverData/workspace6` since DBeaver 6.1.3; `~/.dbeaver4` before it, which
 * an upgrade migrates but does not delete -- so it is read after the current
 * one, and `dedupeParsed` keeps the current copy of anything found in both.
 * The Microsoft Store package keeps its own under the package's folder, and
 * on Linux the Flatpak and Snap packages each keep their own.
 */
export function dbeaverWorkspaceRoots(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  home: string,
  list: ListDir = listDir
): DbeaverRoot[] {
  const roots: DbeaverRoot[] = []
  if (platform === 'win32') {
    const appData = env.APPDATA || join(home, 'AppData', 'Roaming')
    roots.push({ path: join(appData, 'DBeaverData', 'workspace6') })
    const packages = join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Packages')
    for (const pkg of list(packages).filter((n) => /^DBeaverCorp\./i.test(n))) {
      roots.push({ path: join(packages, pkg, 'LocalCache', 'Roaming', 'DBeaverData', 'workspace6') })
    }
  } else if (platform === 'darwin') {
    roots.push({ path: join(home, 'Library', 'DBeaverData', 'workspace6') })
  } else {
    const dataHome = env.XDG_DATA_HOME || join(home, '.local', 'share')
    roots.push({ path: join(dataHome, 'DBeaverData', 'workspace6') })
    roots.push({ path: join(home, '.var', 'app', 'io.dbeaver.DBeaverCommunity', 'data', 'DBeaverData', 'workspace6') })
    roots.push({ path: join(home, 'snap', 'dbeaver-ce', 'current', '.local', 'share', 'DBeaverData', 'workspace6') })
  }
  roots.push({ path: join(home, '.dbeaver4'), legacy: '.dbeaver4' })
  return roots
}

function readCapped(path: string, max: number): Buffer | null {
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size > max) return null
    return readFileSync(path)
  } catch {
    return null
  }
}

/** Text from a file of either app: UTF-16 when it says so with a byte-order mark (a .reg file), else UTF-8. */
function decodeText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le')
  return bytes.toString('utf8').replace(/^\uFEFF/, '')
}

function readJson(path: string, max: number): unknown {
  const bytes = readCapped(path, max)
  if (!bytes) return undefined
  try {
    return JSON.parse(decodeText(bytes))
  } catch {
    return undefined
  }
}

/** `data-sources-2.json` keeps its logins in `credentials-config-2.json`; `data-sources.json` in `credentials-config.json`. */
export function dbeaverCredentialsFile(dataSourcesFile: string): string {
  const suffix = /^data-sources(.*)\.json$/i.exec(basename(dataSourcesFile))?.[1] ?? ''
  return join(dirname(dataSourcesFile), `credentials-config${suffix}.json`)
}

/**
 * A data-sources file's decrypted credentials, and whether they could be read.
 *
 * Unreadable when the file is not there, as well as when it will not open:
 * DBeaver's paid editions can keep passwords in the system's secure storage
 * instead, and a project password encrypts the file with a key of the user's
 * choosing. Either way the rows still import, and a connection that saved its
 * password says it could not be read -- not that there was none.
 */
function credentialsFor(dataSourcesFile: string): { credentials: unknown; readable: boolean } {
  const bytes = readCapped(dbeaverCredentialsFile(dataSourcesFile), MAX_CREDENTIALS_BYTES)
  if (!bytes) return { credentials: null, readable: false }
  try {
    return { credentials: decryptDbeaverCredentials(bytes), readable: true }
  } catch {
    return { credentials: null, readable: false }
  }
}

/**
 * Every connection in one project's data-sources files.
 *
 * The files are read together because a network profile is the project's:
 * defined in one file, with its login in that file's credentials, and used by
 * connections in any of them.
 */
function readDbeaverFiles(paths: string[], origin: string): ParsedDbConnection[] {
  const files = paths.flatMap((path) => {
    const json = readJson(path, MAX_DATA_SOURCES_BYTES)
    return json === undefined ? [] : [{ json, ...credentialsFor(path) }]
  })
  const profiles = new Map<string, DbeaverProfile>()
  for (const f of files) {
    for (const [name, profile] of dbeaverProfiles(f.json, f.credentials)) if (!profiles.has(name)) profiles.set(name, profile)
  }
  return files.flatMap((f) => parseDbeaverDataSources(f.json, f.credentials, origin, f.readable, profiles))
}

/**
 * Every connection in one project's `.dbeaver` folder: `data-sources.json`
 * first, then `data-sources-2.json` and on, so the main file's network
 * profiles are the ones kept when two files name the same.
 */
export function readDbeaverProject(dotDbeaver: string, origin: string): ParsedDbConnection[] {
  let files: string[]
  try {
    files = readdirSync(dotDbeaver)
      .filter((f) => /^data-sources.*\.json$/i.test(f))
      .sort((a, b) => a.length - b.length || a.localeCompare(b))
  } catch {
    return []
  }
  return readDbeaverFiles(
    files.map((f) => join(dotDbeaver, f)),
    origin
  )
}

/** Every project in every DBeaver workspace found on this computer. */
export function scanDbeaver(roots: DbeaverRoot[]): ParsedDbConnection[] {
  const rows: ParsedDbConnection[] = []
  for (const root of roots) {
    let projects: string[]
    try {
      projects = readdirSync(root.path, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
        .slice(0, MAX_PROJECTS)
    } catch {
      continue
    }
    for (const project of projects) {
      const origin = root.legacy ? `${project} (${root.legacy})` : project
      rows.push(...readDbeaverProject(join(root.path, project, '.dbeaver'), origin))
      if (rows.length >= DB_IMPORT_MAX_CONNECTIONS) break
    }
  }
  return dedupeParsed(rows)
}

/** `code` is reg.exe's exit code, or -1 when it could not be run at all. */
export type RegRunner = (args: string[]) => Promise<{ code: number }>

const runReg: RegRunner = (args) =>
  new Promise((resolve) => {
    const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
    execFile(reg, args, { timeout: 15_000, windowsHide: true }, (err) => {
      // A non-zero exit puts the number in `code`; failing to start puts a
      // string there ('ENOENT'), which is a different fact.
      const raw = err ? (err as { code?: unknown }).code : 0
      resolve({ code: typeof raw === 'number' ? raw : -1 })
    })
  })

const HEIDI_KEY = 'HKCU\\Software\\HeidiSQL\\Servers'

/** The name every registry export is written under, and nothing else is. */
const HEIDI_EXPORT = /^pmf-ops-heidisql-[0-9a-f-]{36}\.reg$/i

/** Delete exports an import never got to: one killed between writing and deleting its file. */
function sweepHeidiExports(tmpDir: string): void {
  let names: string[]
  try {
    names = readdirSync(tmpDir).filter((n) => HEIDI_EXPORT.test(n))
  } catch {
    return
  }
  for (const name of names) {
    try {
      rmSync(join(tmpDir, name), { force: true })
    } catch {
      // Held open by something else: the next import tries again.
    }
  }
}

/**
 * HeidiSQL's sessions from the registry. `none` when the key is not there.
 *
 * Read by `reg export` to a file in `tmpDir`, deleted as soon as it is read:
 * the file is UTF-16, so every session name comes through as written, where
 * `reg query` would hand back text in the console's code page. It holds the
 * passwords in HeidiSQL's own form, exactly as the registry does, for as long
 * as it takes to read it -- and one an earlier import left behind, killed
 * mid-read, is deleted first.
 */
export async function scanHeidiRegistry(
  run: RegRunner,
  tmpDir: string
): Promise<{ state: 'found' | 'none'; rows: ParsedDbConnection[] } | { state: 'error'; error: string }> {
  sweepHeidiExports(tmpDir)
  // Exit code 1 is "no such key": HeidiSQL is not installed, or is a portable
  // copy that keeps its settings in a file.
  const there = await run(['query', HEIDI_KEY])
  if (there.code === 1) return { state: 'none', rows: [] }
  if (there.code !== 0) return { state: 'error', error: mt('main.dbImport.registryFailed') }
  const file = join(tmpDir, `pmf-ops-heidisql-${randomUUID()}.reg`)
  try {
    const exported = await run(['export', HEIDI_KEY, file, '/y'])
    const bytes = exported.code === 0 ? readCapped(file, MAX_HEIDI_FILE_BYTES) : null
    if (!bytes) return { state: 'error', error: mt('main.dbImport.registryFailed') }
    const rows = heidiSessionsToConnections(parseRegExport(decodeText(bytes)), mt('main.dbImport.registryOrigin'))
    return { state: rows.length ? 'found' : 'none', rows }
  } finally {
    rmSync(file, { force: true })
  }
}

/**
 * Where HeidiSQL's newer builds keep `settings.json`: the per-user config
 * folder their toolkit picks on each OS, under the app's name. A portable copy
 * keeps it beside the program instead, and is reached by picking the file.
 */
export function heidiSettingsJsonPaths(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): string[] {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return [join(local, 'heidisql', 'settings.json')]
  }
  const config = env.XDG_CONFIG_HOME || join(home, '.config')
  const paths = [join(config, 'heidisql', 'settings.json')]
  if (platform === 'darwin') paths.push(join(home, 'Library', 'Application Support', 'heidisql', 'settings.json'))
  return paths
}

/** Sessions from whichever `settings.json` files are there. */
function scanHeidiJson(paths: string[]): ParsedDbConnection[] {
  return paths.flatMap((path) => {
    const json = readJson(path, MAX_HEIDI_FILE_BYTES)
    return looksLikeHeidiJson(json) ? heidiSessionsToConnections(parseHeidiJsonSettings(json), basename(path)) : []
  })
}

/** Where the rows that were kept came from, in the order they were found. */
function originsOf(rows: ParsedDbConnection[]): string[] {
  return [...new Set(rows.map((r) => r.found.origin))]
}

// ------------------------------------------------------------------ holding

interface Held {
  rows: Map<string, ParsedDbConnection & { key: string }>
  sources: DbImportSourceStatus[]
  seq: number
  expires: number
}

const pending = new Map<string, Held>()

function prune(now = Date.now()): void {
  for (const [token, h] of pending) if (h.expires <= now) pending.delete(token)
}

/** Add rows to an import, leaving out any it holds already. Returns how many were new. */
function hold(held: Held, rows: ParsedDbConnection[]): number {
  const have = [...held.rows.values()]
  let added = 0
  for (const r of dedupeParsed([...have, ...rows]).slice(have.length)) {
    if (held.rows.size >= DB_IMPORT_MAX_CONNECTIONS) break
    const key = `${r.found.source}-${++held.seq}`
    held.rows.set(key, { ...r, key })
    added++
  }
  return added
}

/** What the window gets: the rows without their secrets. */
function answer(token: string, held: Held, picked?: DbImportPicked): DbImportScanResult {
  const connections: FoundDbConnection[] = [...held.rows.values()].map(({ key, found }) => ({ ...found, key }))
  return { ok: true, token, sources: held.sources, connections, ...(picked ? { picked } : {}) }
}

export function discardDbImport(token: unknown): void {
  if (typeof token === 'string') pending.delete(token)
}

/** Keep an import's passwords while its dialog is open. False once they are gone. */
export function touchDbImport(token: unknown): boolean {
  prune()
  const held = typeof token === 'string' ? pending.get(token) : undefined
  if (held) held.expires = Date.now() + PENDING_MS
  return !!held
}

export function resetDbImportsForTests(): void {
  pending.clear()
}

export interface DbImportDeps {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  home: string
  reg: RegRunner
  /** Where the registry export is written for the moment it takes to read it. */
  tmpDir: string
  list: ListDir
  /** Asks which file to read; null when the user cancels. */
  pickFile: () => Promise<string | null>
}

function defaultDeps(): DbImportDeps {
  return {
    platform: process.platform,
    env: process.env,
    home: app.getPath('home'),
    reg: runReg,
    tmpDir: app.getPath('temp'),
    list: listDir,
    pickFile: async () => {
      const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const opts: Electron.OpenDialogOptions = {
        title: mt('main.dbImport.pickTitle'),
        properties: ['openFile'],
        filters: [
          { name: mt('main.dbImport.pickFilter'), extensions: ['json', 'txt', 'reg'] },
          { name: mt('main.dbImport.pickAll'), extensions: ['*'] }
        ]
      }
      const chosen = owner ? await dialog.showOpenDialog(owner, opts) : await dialog.showOpenDialog(opts)
      return chosen.canceled || !chosen.filePaths[0] ? null : chosen.filePaths[0]
    }
  }
}

/**
 * Read one file the user picked: DBeaver's `data-sources*.json`, or HeidiSQL's
 * settings in any of the forms it keeps them -- `portable_settings.txt` or an
 * exported settings file, `settings.json`, or a .reg export of its key.
 */
export function readPickedFile(path: string): { source: DbImportSource; rows: ParsedDbConnection[] } | { error: string } {
  const name = basename(path)
  const notRecognised = { error: mt('main.dbImport.notRecognised', { file: name }) }
  const bytes = readCapped(path, Math.max(MAX_DATA_SOURCES_BYTES, MAX_HEIDI_FILE_BYTES))
  if (!bytes) return { error: mt('main.dbImport.unreadable', { file: name }) }
  const body = decodeText(bytes)
  if (/^\s*\{/.test(body)) {
    let json: unknown
    try {
      json = JSON.parse(body)
    } catch {
      return notRecognised
    }
    if (json && typeof json === 'object' && Object.hasOwn(json, 'connections')) {
      // Its logins are in the credentials file paired with it, in the same
      // folder. In a project's `.dbeaver` folder, the project names it;
      // anywhere else, a copy someone sent, its own name does.
      const folder = dirname(path)
      const project = basename(folder).toLowerCase() === '.dbeaver' ? basename(dirname(folder)) || name : name
      return { source: 'dbeaver', rows: dedupeParsed(readDbeaverFiles([path], project)) }
    }
    if (looksLikeHeidiJson(json)) {
      return { source: 'heidisql', rows: dedupeParsed(heidiSessionsToConnections(parseHeidiJsonSettings(json), name)) }
    }
    return notRecognised
  }
  if (/^(?:Windows Registry Editor|REGEDIT4)/i.test(body)) {
    return { source: 'heidisql', rows: dedupeParsed(heidiSessionsToConnections(parseRegExport(body), name)) }
  }
  if (looksLikeHeidiSettings(body)) {
    return { source: 'heidisql', rows: dedupeParsed(heidiSessionsToConnections(parseHeidiSettingsFile(body), name)) }
  }
  return notRecognised
}

/**
 * Look for connections.
 *
 * Without `pick`, a fresh import: both apps, or only the one `source` names,
 * are looked for where they keep their settings. With `pick`, a file the user chooses is read and added to
 * the import named by `token` (or to a new one), so a HeidiSQL settings file
 * can sit in the same list as what the scan found.
 */
export async function scanDbImport(request: unknown, deps: DbImportDeps = defaultDeps()): Promise<DbImportScanResult> {
  prune()
  const req = request && typeof request === 'object' ? (request as Record<string, unknown>) : {}

  if (req.pick === true) {
    const path = await deps.pickFile()
    if (!path) return { ok: false, cancelled: true }
    const read = readPickedFile(path)
    if ('error' in read) return { ok: false, error: read.error }
    const token = typeof req.token === 'string' && pending.has(req.token) ? req.token : randomUUID()
    const held: Held = pending.get(token) ?? { rows: new Map(), sources: [], seq: 0, expires: 0 }
    held.expires = Date.now() + PENDING_MS
    const added = hold(held, read.rows)
    pending.set(token, held)
    return answer(token, held, { source: read.source, name: basename(path), found: read.rows.length, count: added })
  }

  const sources: DbImportSourceStatus[] = []
  const rows: ParsedDbConnection[] = []
  // One app, when the person said which: the other is not looked at.
  const only = req.source === 'dbeaver' || req.source === 'heidisql' ? req.source : null

  if (only !== 'heidisql') {
    try {
      const dbeaver = scanDbeaver(dbeaverWorkspaceRoots(deps.platform, deps.env, deps.home, deps.list))
      sources.push(dbeaver.length ? { source: 'dbeaver', state: 'found', origins: originsOf(dbeaver) } : { source: 'dbeaver', state: 'none' })
      rows.push(...dbeaver)
    } catch (e) {
      sources.push({ source: 'dbeaver', state: 'error', error: e instanceof Error ? e.message : String(e) })
    }
  }

  // HeidiSQL: `settings.json` where a newer build keeps one, then the registry
  // on Windows. In that order because a newer build copies the registry's
  // sessions into its file once and edits them there, so where both hold a
  // session, the file's is the current one.
  if (only !== 'dbeaver') {
    try {
      const json = scanHeidiJson(heidiSettingsJsonPaths(deps.platform, deps.env, deps.home))
      const registry = deps.platform === 'win32' ? await scanHeidiRegistry(deps.reg, deps.tmpDir) : null
      const found = dedupeParsed([...json, ...(registry && registry.state !== 'error' ? registry.rows : [])])
      if (found.length > 0) sources.push({ source: 'heidisql', state: 'found', origins: originsOf(found) })
      else if (registry?.state === 'error') sources.push({ source: 'heidisql', state: 'error', error: registry.error })
      else sources.push({ source: 'heidisql', state: 'none' })
      rows.push(...found)
    } catch (e) {
      sources.push({ source: 'heidisql', state: 'error', error: e instanceof Error ? e.message : String(e) })
    }
  }

  const token = randomUUID()
  const held: Held = { rows: new Map(), sources, seq: 0, expires: Date.now() + PENDING_MS }
  hold(held, rows)
  pending.set(token, held)
  return answer(token, held)
}

function idMap(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).filter(
      (e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '' && e[1].length <= 200
    )
  )
}

/**
 * Store the import's passwords under the records the window made.
 *
 * `store` is what `secrets:set` does with a credential the window hands over.
 * Single use: the passwords are dropped from memory whether or not this
 * succeeds, and rows the window did not import are dropped with them.
 */
export function commitDbImport(request: unknown, store: (id: string, value: string) => boolean): DbImportCommitResult {
  prune()
  const req = request && typeof request === 'object' ? (request as Record<string, unknown>) : {}
  const token = typeof req.token === 'string' ? req.token : ''
  const held = pending.get(token)
  pending.delete(token)
  if (!held) return { ok: false, stored: 0, failed: [], error: mt('main.dbImport.expired') }

  let stored = 0
  const failed: string[] = []
  const put = (id: string, blob: Record<string, string>): void => {
    if (store(id, JSON.stringify(blob))) stored++
    else failed.push(id)
  }

  for (const [key, dbId] of Object.entries(idMap(req.databases))) {
    const row = held.rows.get(key)
    if (row?.secrets.password) put(dbId, { password: row.secrets.password })
  }

  // Several connections usually share one tunnel, and the window made one
  // server for them. Its credential is the first such row's, stored once.
  const done = new Set<string>()
  for (const [key, serverId] of Object.entries(idMap(req.servers))) {
    if (done.has(serverId)) continue
    const row = held.rows.get(key)
    const ssh = row?.found.ssh
    if (!row || !ssh) continue
    done.add(serverId)
    const secret = row.secrets.sshSecret
    const kind = tunnelCredential(ssh)
    if (kind === 'key' && ssh.keyPath) put(serverId, { keyPath: ssh.keyPath, ...(secret ? { passphrase: secret } : {}) })
    else if (kind === 'password' && secret) put(serverId, { password: secret })
  }
  return { ok: failed.length === 0, stored, failed }
}
