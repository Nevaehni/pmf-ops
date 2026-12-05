import type { VaultEntry } from '../../shared/vault'
import type { FillSource } from '../../shared/passwordPrompt'

/**
 * The secret for a password prompt in a terminal, looked up in this process
 * and written straight into the session, so it never crosses to the renderer:
 * the renderer names WHICH secret (a vault entry, or the server's own login
 * password) and gets back only whether it was written.
 *
 * Only ever on a person's click. There is no MCP tool, bridge request or CLI
 * command that reaches this, and nothing calls it on its own when a prompt
 * appears. Enter is not sent either: the person sees the prompt take the
 * input and presses Enter themselves.
 */

export type { FillSource }

export type FillLookup =
  | { ok: true; value: string }
  | { ok: false; error: string; locked?: boolean }

export function isFillSource(v: unknown): v is FillSource {
  if (!v || typeof v !== 'object') return false
  const s = v as Record<string, unknown>
  if (s.kind === 'server') return typeof s.serverId === 'string' && s.serverId.length > 0
  if (s.kind === 'vault') return typeof s.entryId === 'string' && s.entryId.length > 0
  return false
}

/**
 * @param entries the vault's entries, or null while it is locked
 * @param stored the server's stored credential blob, as JSON, or null
 */
export function secretForFill(
  source: FillSource,
  entries: VaultEntry[] | null,
  stored: (serverId: string) => string | null | undefined
): FillLookup {
  const fromEntry = (id: string): FillLookup => {
    if (!entries) return { ok: false, error: 'the vault is locked', locked: true }
    const entry = entries.find((e) => e.id === id)
    if (!entry) return { ok: false, error: 'that vault entry no longer exists' }
    // On a key entry the one secret slot is the key's passphrase, which is
    // still the right answer to "Enter passphrase for key".
    if (!entry.password) return { ok: false, error: `“${entry.name}” has no password stored` }
    return { ok: true, value: entry.password }
  }
  if (source.kind === 'vault') return fromEntry(source.entryId)

  const raw = stored(source.serverId)
  if (!raw) return { ok: false, error: 'this server has no stored password' }
  let blob: { vaultEntryId?: string; password?: string }
  try {
    blob = JSON.parse(raw) as typeof blob
  } catch {
    return { ok: false, error: 'this server has no stored password' }
  }
  if (blob.vaultEntryId) {
    if (!entries) return { ok: false, error: 'the vault is locked', locked: true }
    const entry = entries.find((e) => e.id === blob.vaultEntryId)
    // A key's passphrase is not the account's password: sudo would refuse it.
    if (entry?.privateKey) return { ok: false, error: 'this server signs in with a key, so it has no login password stored' }
    return fromEntry(blob.vaultEntryId)
  }
  if (blob.password) return { ok: true, value: blob.password }
  return { ok: false, error: 'this server has no stored password' }
}
