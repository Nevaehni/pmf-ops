import { useApp, type AppSettings } from '../store/app'
import { useVault } from '../store/vault'
import { t } from './i18n'
import { nameKey } from '../../../shared/workspace'
import { credentialKeysOf } from '../../../shared/transfer'
import type { TransferContents, TransferRecord, TransferRecords } from '../../../shared/transfer'
import type { VaultEntry } from '../../../shared/vault'
import type { AuthMethod, DatabaseConn, DbKind, Folder, Hop, Server, Tunnel, TunnelKind, Workspace } from '../types'

// The window's half of a connection transfer (shared/transfer.ts): what goes
// into an export, and how an opened file merges into the connection list.
// Main reads and writes the file and holds the credentials; this decides what
// the records become.

/**
 * The settings a transfer carries: how the app looks and behaves, which means
 * the same on any machine.
 *
 * Anything naming a path, a socket or a record of this machine stays behind,
 * and so does every switch that changes what the app does to servers or how
 * safe this machine is: modules (broadcast, key revocation and sync among
 * them), background sampling, detached jobs, agent forwarding, the local
 * terminal, the vault's auto-lock. A file that turned one of those on would
 * change this machine without anybody here deciding it. A new setting does not
 * travel until it is added here, which is the direction to fail in.
 */
export const PORTABLE_SETTINGS = [
  'switchHiddenWorkspaces',
  'sshMasterIdleMinutes',
  'terminalFontSize',
  'terminalFontFamily',
  'terminalCursorBlink',
  'terminalClickToMove',
  'terminalScheme',
  'terminalCustomSchemes',
  'closeTabOnShellExit',
  'compactDensity',
  'showMonitorStrip',
  'resourceAlertsEnabled',
  'resourceAlertThreshold',
  'resourceAlertThresholds',
  'fleetSamplingIntervalMs',
  'dbSchemaWidth',
  'dbEditorHeight',
  'cicdStepsWidth',
  'cicdDetailHeight',
  'recentCollapsed',
  'localMachineCollapsed',
  'favoritesCollapsed',
  'connectionsCollapsed',
  'hiddenSidebarSections',
  'shortcuts'
] as const satisfies readonly (keyof AppSettings)[]

type PortableKey = (typeof PORTABLE_SETTINGS)[number]

export function portableSettings(settings: AppSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of PORTABLE_SETTINGS) if (settings[key] !== undefined) out[key] = settings[key]
  return out
}

const shapeOf = (v: unknown): string => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v)

/**
 * The portable settings in a file, kept only where each value has the shape
 * this machine's own setting has. A file is data from somewhere else, and a
 * string where a number belongs would break a screen rather than set it.
 */
export function importableSettings(incoming: Record<string, unknown> | null, current: AppSettings): Partial<AppSettings> {
  if (!incoming) return {}
  const out: Record<string, unknown> = {}
  for (const key of PORTABLE_SETTINGS as readonly PortableKey[]) {
    if (!(key in incoming)) continue
    const value = incoming[key]
    const have = current[key]
    const fits =
      have === undefined
        ? ['boolean', 'number', 'string', 'array', 'object'].includes(shapeOf(value))
        : shapeOf(value) === shapeOf(have)
    if (fits) out[key] = value
  }
  return out as Partial<AppSettings>
}

type ExportState = Pick<ReturnType<typeof useApp.getState>, 'workspaces' | 'folders' | 'servers' | 'databases' | 'tunnels' | 'settings'>

function without(record: object, fields: string[]): TransferRecord {
  const copy: Record<string, unknown> = { ...record }
  for (const f of fields) delete copy[f]
  return copy as TransferRecord
}

/** The chosen workspaces' records, as a transfer file carries them. */
export function exportRecords(state: ExportState, workspaceIds: string[], withSettings: boolean): TransferRecords {
  const chosen = new Set(workspaceIds)
  return {
    workspaces: state.workspaces.filter((w) => chosen.has(w.id)).map((w) => ({ id: w.id, name: w.name })),
    folders: state.folders.filter((f) => chosen.has(f.workspaceId)).map((f) => without(f, [])),
    // `status` is this machine's live view of the server, `rev` its save
    // counter, and a demo server belongs to the tour, not the estate.
    servers: state.servers.filter((s) => chosen.has(s.workspaceId) && !s.demo).map((s) => without(s, ['status', 'rev', 'demo'])),
    databases: state.databases.filter((d) => chosen.has(d.workspaceId)).map((d) => without(d, ['rev'])),
    tunnels: state.tunnels.filter((t) => chosen.has(t.workspaceId)).map((t) => without(t, ['status'])),
    settings: withSettings ? portableSettings(state.settings) : null
  }
}

/** Where a file's workspace goes: into one already here, or a new one by that name. */
export type ImportTarget = { existing: string } | { create: string }

/** A file workspace goes into the one here with the same name, or a new one. */
export function defaultTargets(contents: TransferContents, workspaces: Workspace[], accessible: (id: string) => boolean): Record<string, ImportTarget> {
  const out: Record<string, ImportTarget> = {}
  for (const w of contents.workspaces) {
    const here = workspaces.find((x) => accessible(x.id) && nameKey(x.name.trim()) === nameKey(w.name.trim()))
    out[w.id] = here ? { existing: here.id } : { create: w.name.trim() || t('settingsPage.transfer.import.fallbackName') }
  }
  return out
}

/** What happens to one record of the file. */
export type Resolution = { reuse: string } | { create: true } | { unresolved: 'workspace' | 'server' | 'invalid' }

const AUTH_METHODS: readonly AuthMethod[] = ['password', 'key', 'agent', 'certificate']
const DB_KINDS: readonly DbKind[] = ['postgres', 'mysql', 'mssql', 'mongodb', 'redis', 'clickhouse']
const TUNNEL_KINDS: readonly TunnelKind[] = ['local', 'remote', 'socks']

/**
 * Whether a record from the file is one this version can build. A file is
 * data from elsewhere, and a database of a kind this app does not have would
 * open onto a screen that cannot draw it.
 */
function buildable(kind: 'server' | 'database' | 'tunnel', r: TransferRecord): boolean {
  if (kind === 'server') return typeof r.host === 'string' && r.host.trim() !== ''
  if (kind === 'database') return DB_KINDS.includes(r.kind as DbKind)
  return TUNNEL_KINDS.includes(r.kind as TunnelKind)
}

export interface ImportPlan {
  folders: { record: TransferRecord; resolution: Resolution }[]
  servers: { record: TransferRecord; resolution: Resolution }[]
  databases: { record: TransferRecord; resolution: Resolution }[]
  tunnels: { record: TransferRecord; resolution: Resolution }[]
}

type PlanState = Pick<ReturnType<typeof useApp.getState>, 'folders' | 'servers' | 'databases' | 'tunnels'>

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const hostKey = (v: unknown): string => str(v).trim().toLowerCase()

/** Same machine, port and account: the same connection, whatever it is called. */
function sameServer(here: Server, file: TransferRecord): boolean {
  return (
    hostKey(here.host) === hostKey(file.host) &&
    here.port === num(file.port, 22) &&
    here.username === str(file.username) &&
    !!here.rdpOnly === (file.rdpOnly === true)
  )
}

function sameDatabase(here: DatabaseConn, file: TransferRecord): boolean {
  return (
    here.kind === file.kind &&
    hostKey(here.host) === hostKey(file.host) &&
    here.port === num(file.port, 0) &&
    here.username === str(file.username) &&
    here.database === str(file.database) &&
    (here.container ?? null) === (typeof file.container === 'string' ? file.container : null)
  )
}

function sameTunnel(here: Tunnel, file: TransferRecord): boolean {
  return here.kind === file.kind && here.listen === str(file.listen) && here.target === str(file.target)
}

/** Parents before children, so a folder is always made after the one it sits in. */
function parentsFirst(folders: TransferRecord[]): TransferRecord[] {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const out: TransferRecord[] = []
  const seen = new Set<string>()
  const visit = (f: TransferRecord, depth: number): void => {
    if (seen.has(f.id) || depth > folders.length) return
    const parent = typeof f.parentId === 'string' ? byId.get(f.parentId) : undefined
    if (parent) visit(parent, depth + 1)
    if (!seen.has(f.id)) {
      seen.add(f.id)
      out.push(f)
    }
  }
  for (const f of folders) visit(f, 0)
  return out
}

/**
 * What each record of the file becomes, before anything is written.
 *
 * Folders always merge by path: a file's "Prod/EU" lands in this workspace's
 * "Prod/EU" when there is one. Connections already here (same host, port and
 * account) are reused rather than added a second time when `skipExisting`,
 * which is also what a database or tunnel of theirs then attaches to. A
 * database or tunnel whose server is neither in the file nor here is not
 * imported: pointed at nothing, it would try a direct route its owner never
 * set up.
 */
export function planImport(
  contents: TransferContents,
  state: PlanState,
  targets: Record<string, ImportTarget>,
  skipExisting: boolean
): ImportPlan {
  const folderRes = new Map<string, Resolution>()
  const folders = parentsFirst(contents.folders).map((record) => {
    const target = targets[record.workspaceId]
    let resolution: Resolution = { unresolved: 'workspace' }
    if (target) {
      resolution = { create: true }
      const parent = typeof record.parentId === 'string' ? folderRes.get(record.parentId) : undefined
      const parentHere = parent === undefined ? null : 'reuse' in parent ? parent.reuse : undefined
      if ('existing' in target && parentHere !== undefined) {
        const match = state.folders.find(
          (f: Folder) =>
            f.workspaceId === target.existing &&
            f.kind === record.kind &&
            (f.parentId ?? null) === parentHere &&
            nameKey(f.name.trim()) === nameKey(str(record.name).trim())
        )
        if (match) resolution = { reuse: match.id }
      }
    }
    folderRes.set(record.id, resolution)
    return { record, resolution }
  })

  const serverRes = new Map<string, Resolution>()
  const servers = contents.servers.map((record) => {
    const target = targets[record.workspaceId]
    let resolution: Resolution = !buildable('server', record)
      ? { unresolved: 'invalid' }
      : target
        ? { create: true }
        : { unresolved: 'workspace' }
    if (target && skipExisting && 'existing' in target) {
      const match = state.servers.find((s) => s.workspaceId === target.existing && sameServer(s, record))
      if (match) resolution = { reuse: match.id }
    }
    serverRes.set(record.id, resolution)
    return { record, resolution }
  })

  /** A server a record names: one already here, one this import makes, or nothing. */
  const serverRef = (id: unknown): { here: string } | { file: string } | null => {
    if (typeof id !== 'string' || id === '') return null
    const r = serverRes.get(id)
    if (r) return 'reuse' in r ? { here: r.reuse } : 'create' in r ? { file: id } : null
    return state.servers.some((s) => s.id === id) ? { here: id } : null
  }

  const dependent = <T extends Tunnel | DatabaseConn>(
    kind: 'database' | 'tunnel',
    records: TransferRecord[],
    serverField: 'sshServerId' | 'serverId',
    hereList: T[],
    same: (here: T, file: TransferRecord) => boolean
  ): { record: TransferRecord; resolution: Resolution }[] =>
    records.map((record) => {
      if (!buildable(kind, record)) return { record, resolution: { unresolved: 'invalid' } }
      const target = targets[record.workspaceId]
      if (!target) return { record, resolution: { unresolved: 'workspace' } }
      const named = record[serverField]
      const ref = named == null || named === '' ? 'none' : serverRef(named)
      if (ref === null) return { record, resolution: { unresolved: 'server' } }
      if (skipExisting && 'existing' in target && (ref === 'none' || 'here' in ref)) {
        const via = ref === 'none' ? null : ref.here
        const match = hereList.find(
          (h) =>
            h.workspaceId === target.existing &&
            ((h as unknown as Record<string, unknown>)[serverField] ?? null) === via &&
            same(h, record)
        )
        if (match) return { record, resolution: { reuse: match.id } }
      }
      return { record, resolution: { create: true } }
    })

  return {
    folders,
    servers,
    databases: dependent('database', contents.databases, 'sshServerId', state.databases, sameDatabase),
    tunnels: dependent('tunnel', contents.tunnels, 'serverId', state.tunnels, sameTunnel)
  }
}

export interface PlanCounts {
  create: number
  reuse: number
  unresolved: number
}

export function countPlan(rows: { resolution: Resolution }[]): PlanCounts {
  let create = 0
  let reuse = 0
  let unresolved = 0
  for (const { resolution } of rows) {
    if ('create' in resolution) create++
    else if ('reuse' in resolution) reuse++
    else unresolved++
  }
  return { create, reuse, unresolved }
}

/** The vault entries the credentials of the records this import creates would need. */
export function neededVaultEntries(contents: TransferContents, plan: ImportPlan): string[] {
  const refs = new Set<string>()
  const add = (kind: 'server' | 'database', rows: { record: TransferRecord; resolution: Resolution }[]): void => {
    for (const { record, resolution } of rows) {
      if (!('create' in resolution)) continue
      for (const key of credentialKeysOf(kind, record.id)) for (const ref of contents.credentials[key] ?? []) refs.add(ref)
    }
  }
  add('server', plan.servers)
  add('database', plan.databases)
  return [...refs]
}

export interface ImportReport {
  workspaces: number
  folders: number
  servers: PlanCounts
  databases: PlanCounts
  tunnels: PlanCounts
  settings: number
  vaultEntries: number
  credentials: { stored: number; skipped: number; failed: number; error?: string }
}

export interface ApplyOptions {
  targets: Record<string, ImportTarget>
  skipExisting: boolean
  withSettings: boolean
  withCredentials: boolean
  /** From the opened file. Null when it carried no credentials. */
  token: string | null
}

const recordFields = (r: TransferRecord): Record<string, unknown> => r as Record<string, unknown>

/**
 * Writes an import: workspaces, folders, connections, settings, then the vault
 * entries and credentials of the connections it created.
 *
 * Records go through the store's own add actions, so an imported server is
 * built exactly as one typed into Add Server is, and the persistence that
 * watches the store saves it. Credentials are stored by main, under the ids
 * the records were given here; a connection that was reused keeps its own.
 */
export async function applyImport(contents: TransferContents, options: ApplyOptions): Promise<ImportReport> {
  const app = useApp.getState()
  const plan = planImport(contents, app, options.targets, options.skipExisting)
  // addDatabase opens what it adds, which is right for one typed in and wrong
  // for twenty arriving in a file.
  const openBefore = { openDatabaseIds: app.openDatabaseIds, activeDatabaseId: app.activeDatabaseId }

  const workspaceIds: Record<string, string> = {}
  let workspaces = 0
  for (const w of contents.workspaces) {
    const target = options.targets[w.id]
    if (!target) continue
    if ('existing' in target) workspaceIds[w.id] = target.existing
    else {
      workspaceIds[w.id] = useApp.getState().addWorkspace(target.create)
      workspaces++
    }
  }

  const folderIds: Record<string, string> = {}
  let folders = 0
  for (const { record, resolution } of plan.folders) {
    if ('reuse' in resolution) folderIds[record.id] = resolution.reuse
    else if ('create' in resolution) {
      const parent = typeof record.parentId === 'string' ? (folderIds[record.parentId] ?? null) : null
      const kind = record.kind === 'database' ? 'database' : 'server'
      folderIds[record.id] = useApp
        .getState()
        .addFolder(str(record.name).trim() || t('settingsPage.transfer.import.fallbackName'), parent, kind, workspaceIds[record.workspaceId])
      folders++
    }
  }
  const folderOf = (id: unknown): string | null => (typeof id === 'string' ? (folderIds[id] ?? null) : null)

  const serverIds: Record<string, string> = {}
  const created: Record<string, string> = {}
  for (const { record, resolution } of plan.servers) {
    if ('reuse' in resolution) serverIds[record.id] = resolution.reuse
    if (!('create' in resolution)) continue
    const r = recordFields(record)
    const id = useApp.getState().addServer({
      workspaceId: workspaceIds[record.workspaceId],
      folderId: folderOf(r.folderId),
      name: str(r.name).trim() || str(r.host),
      host: str(r.host),
      port: num(r.port, 22),
      username: str(r.username) || 'root',
      auth: AUTH_METHODS.includes(r.auth as AuthMethod) ? (r.auth as AuthMethod) : 'key',
      tags: Array.isArray(r.tags) ? r.tags.filter((x): x is string => typeof x === 'string') : [],
      os: str(r.os) || 'Linux',
      // Hops still name the file's server ids here; they are pointed at the
      // records they became once every server exists.
      route: Array.isArray(r.route) ? (r.route as Hop[]) : [],
      // A VPN profile is not part of a transfer, so a server that rode one
      // arrives direct, which addServer's own default says is the safe one.
      vpnProfileId: null,
      ...(r.sftpOnly === true ? { sftpOnly: true } : {}),
      ...(r.rdp && typeof r.rdp === 'object' ? { rdp: r.rdp as Server['rdp'] } : {}),
      ...(r.rdpOnly === true ? { rdpOnly: true } : {}),
      ...(r.cloud && typeof r.cloud === 'object' ? { cloud: r.cloud as Server['cloud'] } : {})
    })
    serverIds[record.id] = id
    created[record.id] = id
  }

  // A hop names a server: one this import made or reused, one already here by
  // that id, or nothing, and then it is dialled by its own address and key.
  const hopTarget = (id: unknown): string | null => {
    if (typeof id !== 'string' || id === '') return null
    return serverIds[id] ?? (useApp.getState().servers.some((s) => s.id === id) ? id : null)
  }
  const createdIds = new Set(Object.values(created))
  useApp.setState((s) => ({
    servers: s.servers.map((sv) =>
      createdIds.has(sv.id) && sv.route.length > 0
        ? { ...sv, route: sv.route.map((h) => ({ ...h, serverId: hopTarget(h.serverId) })) }
        : sv
    )
  }))

  const serverFor = (id: unknown): string | null => {
    if (typeof id !== 'string' || id === '') return null
    return serverIds[id] ?? (useApp.getState().servers.some((s) => s.id === id) ? id : null)
  }

  for (const { record, resolution } of plan.databases) {
    if (!('create' in resolution)) continue
    const r = recordFields(record)
    created[record.id] = useApp.getState().addDatabase({
      workspaceId: workspaceIds[record.workspaceId],
      name: str(r.name).trim() || str(r.host),
      kind: r.kind as DbKind,
      host: str(r.host),
      port: num(r.port, 0),
      username: str(r.username),
      database: str(r.database),
      ssl: r.ssl === true,
      ...(typeof r.tlsVerify === 'boolean' ? { tlsVerify: r.tlsVerify } : {}),
      uri: r.uri === true,
      folderId: folderOf(r.folderId),
      sshServerId: serverFor(r.sshServerId),
      ...(typeof r.container === 'string' ? { container: r.container } : {}),
      vpnProfileId: null
    })
  }

  for (const { record, resolution } of plan.tunnels) {
    if (!('create' in resolution)) continue
    const r = recordFields(record)
    useApp.getState().addTunnel({
      workspaceId: workspaceIds[record.workspaceId],
      name: str(r.name).trim() || 'Tunnel',
      kind: r.kind as TunnelKind,
      serverId: serverFor(r.serverId),
      listen: str(r.listen),
      target: str(r.target)
    })
  }
  useApp.setState(openBefore)

  let settings = 0
  if (options.withSettings) {
    const patch = importableSettings(contents.settings, useApp.getState().settings)
    settings = Object.keys(patch).length
    if (settings > 0) useApp.getState().setSettings(patch)
  }

  const report: ImportReport = {
    workspaces,
    folders,
    servers: countPlan(plan.servers),
    databases: countPlan(plan.databases),
    tunnels: countPlan(plan.tunnels),
    settings,
    vaultEntries: 0,
    credentials: { stored: 0, skipped: 0, failed: 0 }
  }

  const api = window.opsmaxx?.transfer
  if (!options.token || !api) return report
  if (!options.withCredentials) {
    await api.discard(options.token)
    return report
  }

  // The vault entries those credentials name. One already here under the same
  // id IS that entry (this machine exported it, or sync brought it), and is
  // used rather than copied. A new one belongs to the workspace it belonged to
  // in the file, mapped, or else to the workspace of a connection that uses it:
  // never shared more widely than it was.
  const vaultEntries: Record<string, string> = {}
  const vault = useVault.getState()
  const needed = neededVaultEntries(contents, plan)
  if (needed.length > 0 && vault.stage === 'open') {
    const homeOf = (ref: string): string | undefined => {
      for (const [kind, rows] of [
        ['server', plan.servers],
        ['database', plan.databases]
      ] as const) {
        for (const { record, resolution } of rows) {
          if (!('create' in resolution)) continue
          const keys = credentialKeysOf(kind, record.id)
          if (keys.some((k) => (contents.credentials[k] ?? []).includes(ref))) return workspaceIds[record.workspaceId]
        }
      }
      return undefined
    }
    for (const ref of needed) {
      if (useVault.getState().entries.some((e) => e.id === ref)) {
        vaultEntries[ref] = ref
        continue
      }
      const entry = contents.vaultEntries.find((e) => e.id === ref)
      if (!entry) continue
      // A new id and new dates: this machine has never had this entry.
      const fields: Partial<VaultEntry> = { ...entry }
      delete fields.id
      delete fields.createdAt
      delete fields.updatedAt
      const workspaceId = entry.workspaceId ? (workspaceIds[entry.workspaceId] ?? homeOf(ref)) : undefined
      const id = await useVault.getState().createEntry(entry.kind, { ...fields, workspaceId })
      if (id) {
        vaultEntries[ref] = id
        report.vaultEntries++
      }
    }
  }

  const result = await api.commit({ token: options.token, ids: created, vaultEntries })
  report.credentials = { stored: result.stored, skipped: result.skipped, failed: result.failed, error: result.error }
  return report
}
