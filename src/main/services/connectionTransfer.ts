import { app, BrowserWindow, dialog } from 'electron'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { getSecret, isMachineOnlySecret } from './secrets'
import { storedCredential } from './credentialLink'
import { vaultEntriesWithPassword, vaultStatus } from './vault'
import { BACKUP_MAGIC, isSealedEnvelope, openSealed, sealWithPassphrase } from './backup'
import { mt } from './locale'
import { MIN_PASSPHRASE } from '../../shared/backup'
import type { VaultEntry } from '../../shared/vault'
import {
  TRANSFER_MAGIC,
  TRANSFER_VERSION,
  credentialKeysOf,
  remapCredential,
  vaultRefsOf,
  type TransferCommitResult,
  type TransferExportResult,
  type TransferOpenResult,
  type TransferRecord,
  type TransferRecords,
  type TransferWorkspace
} from '../../shared/transfer'

// Exporting and importing a part of an estate. See shared/transfer.ts for what
// a transfer is and how it differs from a backup.
//
// Main does the parts the window cannot: reading credentials out of the
// keychain and the vault, the passphrase seal, and the file dialogs. The
// window decides what goes in and, on import, what the records become, since
// it owns the connection list and the persistence that saves it.

/** A file bigger than this is not something this app wrote. */
const MAX_FILE_BYTES = 64 * 1024 * 1024

/** How long an opened file's credentials wait for the import to say where they go. */
const PENDING_MS = 15 * 60 * 1000

/** What the file holds once opened: the records, and what only main keeps. */
interface Payload extends TransferRecords {
  version: number
  createdAt: string
  app: string
  /** Credential blobs by the key they were kept under. Only in a sealed file. */
  credentials: Record<string, string> | null
  vaultEntries: VaultEntry[] | null
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function recordList(v: unknown): TransferRecord[] | null {
  if (!Array.isArray(v)) return null
  const ok = v.every((r) => isObject(r) && typeof r.id === 'string' && r.id !== '' && typeof r.workspaceId === 'string')
  return ok ? (v as TransferRecord[]) : null
}

function workspaceList(v: unknown): TransferWorkspace[] | null {
  if (!Array.isArray(v)) return null
  const ok = v.every((w) => isObject(w) && typeof w.id === 'string' && w.id !== '' && typeof w.name === 'string')
  return ok ? (v as TransferWorkspace[]).map((w) => ({ id: w.id, name: w.name })) : null
}

/** The records part of a request or a file, or null when any of it is not the shape this writes. */
export function parseRecords(v: unknown): TransferRecords | null {
  if (!isObject(v)) return null
  const workspaces = workspaceList(v.workspaces)
  const folders = recordList(v.folders)
  const servers = recordList(v.servers)
  const databases = recordList(v.databases)
  const tunnels = recordList(v.tunnels)
  if (!workspaces || !folders || !servers || !databases || !tunnels) return null
  const settings = isObject(v.settings) ? v.settings : null
  return { workspaces, folders, servers, databases, tunnels, settings }
}

/**
 * The credentials the given records use, and the vault entries those name.
 *
 * `storedCredential`, not `getSecret`, for a record's own key: on a device
 * that logs in through a synced vault link and keeps no blob of its own, the
 * link IS the credential, and exporting without it would lose it.
 *
 * `vault` is the vault as the master password opened it for this export, or
 * null when there is no vault, in which case a reference into one points at
 * nothing here and the importer drops it.
 */
export function collectCredentials(
  serverIds: string[],
  databaseIds: string[],
  vault: VaultEntry[] | null = null
): { credentials: Record<string, string>; vaultEntries: VaultEntry[] } {
  const credentials: Record<string, string> = {}
  const refs = new Set<string>()
  const add = (key: string, blob: string | null): void => {
    // A record id never starts with the machine-only prefix. Checked anyway:
    // those secrets are bound to this machine and must not leave it, and this
    // is a second place they could.
    if (blob === null || isMachineOnlySecret(key)) return
    credentials[key] = blob
    for (const ref of vaultRefsOf(blob)) refs.add(ref)
  }
  for (const id of serverIds) {
    const [own, rdp] = credentialKeysOf('server', id)
    add(own, storedCredential(own))
    add(rdp, getSecret(rdp))
  }
  for (const id of databaseIds) add(id, storedCredential(id))

  const vaultEntries = refs.size > 0 && vault ? vault.filter((e) => refs.has(e.id)) : []
  return { credentials, vaultEntries }
}

function ownerWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
}

export async function exportTransfer(request: unknown): Promise<TransferExportResult> {
  const req = isObject(request) ? request : {}
  const records = parseRecords(req.records)
  if (!records) return { ok: false, code: 'invalid', error: mt('main.transfer.invalidRequest') }
  const withCredentials = req.withCredentials === true
  const passphrase = typeof req.passphrase === 'string' ? req.passphrase : ''
  const masterPassword = typeof req.masterPassword === 'string' ? req.masterPassword : ''
  if ((withCredentials || passphrase !== '') && passphrase.length < MIN_PASSPHRASE) {
    return { ok: false, code: 'passphrase', error: mt('main.backup.passphraseTooShort', { min: MIN_PASSPHRASE }) }
  }

  let credentials: Record<string, string> | null = null
  let vaultEntries: VaultEntry[] | null = null
  if (withCredentials) {
    // Credentials leave this machine in the file, so the vault's master
    // password is asked for here even while the vault is open. A PIN or a
    // fingerprint opens the vault on this device; it is not meant to be enough
    // to carry it away. With no vault there is no master password to ask for.
    let vault: VaultEntry[] | null = null
    if (vaultStatus().exists) {
      const opened = await vaultEntriesWithPassword(masterPassword)
      if (!opened.ok) return { ok: false, code: 'master-password', error: opened.error }
      vault = opened.entries
    }
    const got = collectCredentials(
      records.servers.map((s) => s.id),
      records.databases.map((d) => d.id),
      vault
    )
    credentials = got.credentials
    vaultEntries = got.vaultEntries
  }

  const stamp = new Date().toISOString().slice(0, 10)
  const chosen = await dialog.showSaveDialog(ownerWindow() as BrowserWindow, {
    title: mt('main.transfer.saveDialogTitle'),
    defaultPath: join(app.getPath('downloads'), `pmf-ops-connections-${stamp}.json`),
    filters: [{ name: mt('main.transfer.fileFilter'), extensions: ['json'] }]
  })
  if (chosen.canceled || !chosen.filePath) return { ok: false, cancelled: true }

  const payload: Payload = {
    version: TRANSFER_VERSION,
    createdAt: new Date().toISOString(),
    app: app.getVersion(),
    ...records,
    credentials,
    vaultEntries
  }
  try {
    const bytes =
      passphrase !== ''
        ? await sealWithPassphrase(JSON.stringify(payload), passphrase, TRANSFER_MAGIC)
        : Buffer.from(JSON.stringify({ magic: TRANSFER_MAGIC, version: TRANSFER_VERSION, payload }, null, 2), 'utf8')
    // 0600 whatever it holds: without credentials it still names every host,
    // port and account in the chosen workspaces.
    writeFileSync(chosen.filePath, bytes, { mode: 0o600 })
  } catch (err) {
    return { ok: false, error: mt('main.transfer.writeFailed', { detail: err instanceof Error ? err.message : String(err) }) }
  }
  return {
    ok: true,
    path: chosen.filePath,
    credentials: credentials ? Object.keys(credentials).length : 0,
    vaultEntries: vaultEntries?.length ?? 0,
    encrypted: passphrase !== ''
  }
}

const pending = new Map<string, { credentials: Record<string, string>; expires: number }>()

function prunePending(now = Date.now()): void {
  for (const [token, p] of pending) if (p.expires <= now) pending.delete(token)
}

export function discardTransfer(token: unknown): void {
  if (typeof token === 'string') pending.delete(token)
}

export function resetTransfersForTests(): void {
  pending.clear()
}

function parsePayload(v: unknown, sealed: boolean): Payload | null {
  if (!isObject(v)) return null
  const records = parseRecords(v)
  if (!records) return null
  // A file written without a passphrase never carries a credential, and one
  // that does was not written by this app. Ignored rather than imported:
  // credentials travel sealed or not at all.
  const credentials =
    sealed && isObject(v.credentials)
      ? Object.fromEntries(
          Object.entries(v.credentials).filter(
            (e): e is [string, string] => typeof e[1] === 'string' && !isMachineOnlySecret(e[0])
          )
        )
      : null
  const vaultEntries =
    sealed && Array.isArray(v.vaultEntries)
      ? (v.vaultEntries as unknown[]).filter(
          (e): e is VaultEntry => isObject(e) && typeof e.id === 'string' && typeof e.kind === 'string'
        )
      : null
  return {
    version: typeof v.version === 'number' ? v.version : TRANSFER_VERSION,
    createdAt: typeof v.createdAt === 'string' ? v.createdAt : '',
    app: typeof v.app === 'string' ? v.app : '',
    ...records,
    credentials,
    vaultEntries
  }
}

export async function openTransfer(request: unknown): Promise<TransferOpenResult> {
  const req = isObject(request) ? request : {}
  let path = typeof req.path === 'string' && req.path !== '' ? req.path : ''
  if (!path) {
    const chosen = await dialog.showOpenDialog(ownerWindow() as BrowserWindow, {
      title: mt('main.transfer.openDialogTitle'),
      properties: ['openFile'],
      filters: [{ name: mt('main.transfer.fileFilter'), extensions: ['json'] }]
    })
    if (chosen.canceled || !chosen.filePaths[0]) return { ok: false, cancelled: true }
    path = chosen.filePaths[0]
  }

  let parsed: unknown
  try {
    if (statSync(path).size > MAX_FILE_BYTES) throw new Error('too large')
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return { ok: false, path, code: 'invalid', error: mt('main.transfer.notATransfer', { file: basename(path) }) }
  }
  const magic = isObject(parsed) ? parsed.magic : undefined
  if (magic === BACKUP_MAGIC) return { ok: false, path, code: 'backup', error: mt('main.transfer.isBackup') }
  if (magic !== TRANSFER_MAGIC) {
    return { ok: false, path, code: 'invalid', error: mt('main.transfer.notATransfer', { file: basename(path) }) }
  }

  const sealed = isSealedEnvelope(parsed)
  let payload: Payload | null
  if (sealed) {
    const passphrase = typeof req.passphrase === 'string' ? req.passphrase : ''
    if (!passphrase) return { ok: false, path, needsPassphrase: true }
    let plain: string
    try {
      plain = await openSealed(parsed, passphrase)
    } catch {
      return { ok: false, path, code: 'passphrase', error: mt('main.transfer.wrongPassphrase') }
    }
    try {
      payload = parsePayload(JSON.parse(plain), true)
    } catch {
      payload = null
    }
  } else {
    payload = parsePayload((parsed as Record<string, unknown>).payload, false)
  }
  if (!payload) {
    return { ok: false, path, code: 'invalid', error: mt('main.transfer.notATransfer', { file: basename(path) }) }
  }

  prunePending()
  const credentials = payload.credentials ?? {}
  let token: string | null = null
  if (Object.keys(credentials).length > 0) {
    token = randomUUID()
    pending.set(token, { credentials, expires: Date.now() + PENDING_MS })
  }
  return {
    ok: true,
    path,
    token,
    encrypted: sealed,
    contents: {
      workspaces: payload.workspaces,
      folders: payload.folders,
      servers: payload.servers,
      databases: payload.databases,
      tunnels: payload.tunnels,
      settings: payload.settings,
      createdAt: payload.createdAt,
      app: payload.app,
      vaultEntries: payload.vaultEntries ?? [],
      credentials: Object.fromEntries(Object.entries(credentials).map(([key, blob]) => [key, vaultRefsOf(blob)]))
    }
  }
}

/**
 * Stores an opened file's credentials under the records the import created.
 *
 * `store` is what `secrets:set` does with a credential the window hands over,
 * so an imported one is kept exactly as a typed one is: the sync-trust step,
 * the confirmation, and the vault link the window puts on the record. Single
 * use: the credentials are dropped from memory whether or not this succeeds.
 */
export function commitTransferCredentials(
  request: unknown,
  store: (key: string, value: string) => boolean
): TransferCommitResult {
  prunePending()
  const req = isObject(request) ? request : {}
  const token = typeof req.token === 'string' ? req.token : ''
  const held = pending.get(token)
  pending.delete(token)
  if (!held) return { ok: false, stored: 0, skipped: 0, failed: 0, error: mt('main.transfer.expired') }
  const strings = (v: unknown): Record<string, string> =>
    isObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
  const ids = strings(req.ids)
  const vaultEntries = strings(req.vaultEntries)

  let stored = 0
  let skipped = 0
  let failed = 0
  for (const [key, blob] of Object.entries(held.credentials)) {
    const target = remapCredential(key, blob, ids, vaultEntries)
    if (!target || isMachineOnlySecret(target.key)) {
      skipped++
      continue
    }
    if (store(target.key, target.value)) stored++
    else failed++
  }
  return { ok: failed === 0, stored, skipped, failed }
}
