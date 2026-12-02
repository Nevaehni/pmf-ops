import type { VaultEntry } from './vault'
import { rdpSecretId } from './rdp'

/**
 * A connection transfer: chosen workspaces' connections, and optionally the
 * app's portable settings and the credentials those connections use, in one
 * file that another PMF Ops can MERGE into what it already has.
 *
 * Not a backup. A backup (backup.ts) is everything, and restoring one replaces
 * this machine's estate and relaunches. A transfer is for moving or sharing a
 * part of an estate: importing one adds to what is there, skips what is
 * already there, and never removes anything.
 *
 * Credentials only ever travel sealed with a passphrase, in the same envelope
 * a backup uses. A file written without one is plain JSON with no credential
 * in it, and an importer ignores any it finds in such a file.
 */
export const TRANSFER_MAGIC = 'pmf-ops-transfer'
export const TRANSFER_VERSION = 1

/** A record as the app keeps it, carried whole. */
export type TransferRecord = { id: string; workspaceId: string } & Record<string, unknown>

export interface TransferWorkspace {
  id: string
  name: string
}

/** What the window sends to be written, and what an importer gets back. */
export interface TransferRecords {
  workspaces: TransferWorkspace[]
  folders: TransferRecord[]
  servers: TransferRecord[]
  databases: TransferRecord[]
  tunnels: TransferRecord[]
  settings: Record<string, unknown> | null
}

export interface TransferExportRequest {
  records: TransferRecords
  withCredentials: boolean
  /** Required with credentials. Optional without, and the file is sealed when one is given. */
  passphrase: string
  /** The vault's master password. Required with credentials when a vault exists. */
  masterPassword?: string
}

export type TransferExportResult =
  | { ok: true; path: string; credentials: number; vaultEntries: number; encrypted: boolean }
  | { ok: false; cancelled: true }
  | { ok: false; error: string; code?: 'master-password' | 'passphrase' | 'invalid' }

/**
 * A transfer file as the importer sees it. The credential VALUES stay in main
 * until the import says which records they now belong to: what reaches the
 * window is which keys hold one, and which vault entries each names.
 */
export interface TransferContents extends TransferRecords {
  createdAt: string
  app: string
  vaultEntries: VaultEntry[]
  /** credential key → the vault entry ids that credential names (empty for a keychain one). */
  credentials: Record<string, string[]>
}

export type TransferOpenResult =
  | { ok: true; path: string; token: string | null; encrypted: boolean; contents: TransferContents }
  | { ok: false; cancelled: true }
  | { ok: false; path: string; needsPassphrase: true }
  | { ok: false; path?: string; error: string; code?: 'backup' | 'invalid' | 'passphrase' }

export interface TransferCommitRequest {
  token: string
  /** file record id → the id it was imported as. Only records this import created. */
  ids: Record<string, string>
  /** file vault entry id → the entry it was imported as, or the identical one already here. */
  vaultEntries: Record<string, string>
}

export interface TransferCommitResult {
  ok: boolean
  stored: number
  /** Not stored because they belong to a record that was not imported, or name an entry that was not. */
  skipped: number
  /** Stored nowhere: the keychain refused them. */
  failed: number
  error?: string
}

/** The keys a record's credentials are kept under. A server's desktop login has its own. */
export function credentialKeysOf(kind: 'server' | 'database', id: string): string[] {
  return kind === 'server' ? [id, rdpSecretId(id)] : [id]
}

const VAULT_REF_FIELDS = ['vaultEntryId', 'vaultUriEntryId'] as const

/** The vault entries a stored credential names, in the fields credentialLink.ts reads. */
export function vaultRefsOf(blob: string | null): string[] {
  if (!blob) return []
  try {
    const parsed = JSON.parse(blob) as Record<string, unknown>
    return VAULT_REF_FIELDS.map((f) => parsed[f]).filter((v): v is string => typeof v === 'string' && v !== '')
  } catch {
    return []
  }
}

/**
 * A credential from a transfer file, rewritten for the record it was imported
 * as: the key it is kept under, and every vault entry it names. Null when its
 * record was not created by this import, or when it names an entry the import
 * did not bring, since a credential pointing at nothing logs in as nothing.
 */
export function remapCredential(
  key: string,
  blob: string,
  ids: Record<string, string>,
  vaultEntries: Record<string, string>
): { key: string; value: string } | null {
  const rdp = key.endsWith(':rdp')
  const base = rdp ? key.slice(0, -':rdp'.length) : key
  const to = ids[base]
  if (!to) return null
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(blob) as Record<string, unknown>
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  for (const field of VAULT_REF_FIELDS) {
    const ref = parsed[field]
    if (typeof ref !== 'string' || ref === '') continue
    const mapped = vaultEntries[ref]
    if (!mapped) return null
    parsed[field] = mapped
  }
  return { key: rdp ? rdpSecretId(to) : to, value: JSON.stringify(parsed) }
}
