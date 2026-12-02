import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dialog } from 'electron'

// A connection transfer moves part of an estate between machines. Credentials
// may only travel sealed, a sealed file opens only with its passphrase, they
// leave only with the vault's master password (a PIN is not enough), and an
// imported credential lands under the record it was imported as.

vi.mock('../src/main/services/secretsBackend', () => ({ secretsAvailable: () => true, secretsWritable: () => true }))

const vault = vi.hoisted(() => ({
  exists: true,
  stage: 'open' as 'open' | 'secured' | 'locked',
  entries: [] as Record<string, unknown>[],
  master: 'the vault master password'
}))
vi.mock('../src/main/services/vault', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/services/vault')>()
  return {
    ...real,
    vaultStatus: () => ({ exists: vault.exists, unlocked: vault.stage !== 'locked', stage: vault.stage }),
    vaultEntriesForResolve: () => (vault.stage === 'locked' ? null : vault.entries),
    vaultEntriesWithPassword: async (password: string) =>
      password === vault.master
        ? { ok: true as const, entries: vault.entries as never }
        : { ok: false as const, error: password ? 'Incorrect master password.' : 'Enter the master password.' }
  }
})

const { setSecret, deleteSecret } = await import('../src/main/services/secrets')
const { MACHINE_ONLY_SECRET_PREFIX } = await import('../src/main/services/secrets')
const {
  collectCredentials,
  commitTransferCredentials,
  exportTransfer,
  openTransfer,
  resetTransfersForTests
} = await import('../src/main/services/connectionTransfer')
const { sealWithPassphrase } = await import('../src/main/services/backup')
const { remapCredential, vaultRefsOf } = await import('../src/shared/transfer')

const dir = mkdtempSync(join(tmpdir(), 'opsmaxx-transfer-'))
const PASS = 'correct horse battery staple'
const MASTER = 'the vault master password'

const records = {
  workspaces: [{ id: 'w1', name: 'Prod' }],
  folders: [{ id: 'f1', workspaceId: 'w1', name: 'EU', parentId: null, kind: 'server' }],
  servers: [
    { id: 's1', workspaceId: 'w1', name: 'web01', host: '10.0.0.1', port: 22, username: 'root', auth: 'password' },
    { id: 's2', workspaceId: 'w1', name: 'db-host', host: '10.0.0.2', port: 22, username: 'ops', auth: 'key' }
  ],
  databases: [{ id: 'd1', workspaceId: 'w1', name: 'orders', kind: 'postgres', host: '10.0.0.5', port: 5432 }],
  tunnels: [],
  settings: { terminalFontSize: 15 }
}

let n = 0
async function exportTo(request: Record<string, unknown>): Promise<{ path: string; result: Awaited<ReturnType<typeof exportTransfer>> }> {
  const path = join(dir, `export-${n++}.json`)
  vi.spyOn(dialog, 'showSaveDialog').mockResolvedValue({ canceled: false, filePath: path })
  const result = await exportTransfer(request)
  return { path, result }
}

beforeEach(() => {
  resetTransfersForTests()
  vault.exists = true
  vault.stage = 'open'
  vault.entries = [
    { id: 'v-pg', name: 'orders db', kind: 'login', username: 'app', password: 'pg-secret', url: '', notes: '', tags: [], fields: [], createdAt: '', updatedAt: '' }
  ]
  for (const id of ['s1', 's1:rdp', 's2', 'd1']) deleteSecret(id)
  setSecret('s1', JSON.stringify({ password: 'root-pw' }))
  setSecret('s1:rdp', JSON.stringify({ password: 'desktop-pw' }))
  setSecret('s2', JSON.stringify({ keyPath: '/home/me/.ssh/id_ed25519', passphrase: 'key-pass' }))
  setSecret('d1', JSON.stringify({ vaultEntryId: 'v-pg' }))
})

describe('exporting', () => {
  it('seals credentials with the passphrase, so the file shows none of them', async () => {
    const { path, result } = await exportTo({ records, withCredentials: true, passphrase: PASS, masterPassword: MASTER })
    expect(result).toMatchObject({ ok: true, credentials: 4, vaultEntries: 1, encrypted: true })
    const raw = readFileSync(path, 'utf8')
    for (const secret of ['root-pw', 'desktop-pw', 'key-pass', 'pg-secret', '10.0.0.1']) expect(raw).not.toContain(secret)
  })

  it('refuses credentials without a passphrase long enough to seal them', async () => {
    const { result } = await exportTo({ records, withCredentials: true, passphrase: 'short' })
    expect(result).toMatchObject({ ok: false, code: 'passphrase' })
  })

  it('writes plain JSON with no credential in it when there is no passphrase', async () => {
    const { path, result } = await exportTo({ records, withCredentials: false, passphrase: '' })
    expect(result).toMatchObject({ ok: true, credentials: 0, encrypted: false })
    const raw = readFileSync(path, 'utf8')
    expect(raw).toContain('web01')
    expect(raw).not.toContain('root-pw')
  })

  it('asks for the master password even while the vault is open', async () => {
    // A PIN opens the vault on this device; it must not be enough to carry the
    // credentials off it.
    const missing = await exportTo({ records, withCredentials: true, passphrase: PASS })
    expect(missing.result).toMatchObject({ ok: false, code: 'master-password' })
    const wrong = await exportTo({ records, withCredentials: true, passphrase: PASS, masterPassword: 'a guess' })
    expect(wrong.result).toMatchObject({ ok: false, code: 'master-password', error: 'Incorrect master password.' })
  })

  it('reads the entries with the master password, so a locked vault exports too', async () => {
    vault.stage = 'locked'
    const { result } = await exportTo({ records, withCredentials: true, passphrase: PASS, masterPassword: MASTER })
    expect(result).toMatchObject({ ok: true, credentials: 4, vaultEntries: 1 })
  })

  it('needs no master password where there is no vault', async () => {
    vault.exists = false
    const { result } = await exportTo({ records, withCredentials: true, passphrase: PASS })
    // The keychain credentials go; the one pointing into a vault points at nothing.
    expect(result).toMatchObject({ ok: true, credentials: 4, vaultEntries: 0 })
  })

  it('does not ask for it without credentials', async () => {
    const { result } = await exportTo({ records, withCredentials: false, passphrase: '' })
    expect(result).toMatchObject({ ok: true })
  })

  it('never carries a machine-only secret', () => {
    const id = `${MACHINE_ONLY_SECRET_PREFIX}backup-passphrase:x`
    setSecret(id, 'bound to this machine')
    const got = collectCredentials([id], [])
    expect('credentials' in got && Object.keys(got.credentials)).toEqual([])
  })

  it('refuses a request that is not the shape it writes', async () => {
    const { result } = await exportTo({ records: { servers: 'all of them' }, withCredentials: false, passphrase: '' })
    expect(result).toMatchObject({ ok: false, code: 'invalid' })
  })
})

describe('opening', () => {
  it('asks for the passphrase of a sealed file, and refuses a wrong one', async () => {
    const { path } = await exportTo({ records, withCredentials: true, passphrase: PASS, masterPassword: MASTER })
    expect(await openTransfer({ path })).toEqual({ ok: false, path, needsPassphrase: true })
    expect(await openTransfer({ path, passphrase: 'not the passphrase' })).toMatchObject({ ok: false, code: 'passphrase' })
  })

  it('hands the window the records and which credentials exist, never their values', async () => {
    const { path } = await exportTo({ records, withCredentials: true, passphrase: PASS, masterPassword: MASTER })
    const r = await openTransfer({ path, passphrase: PASS })
    if (!r.ok) throw new Error('did not open')
    expect(r.token).toBeTruthy()
    expect(r.contents.servers.map((s) => s.name)).toEqual(['web01', 'db-host'])
    expect(r.contents.credentials).toEqual({ s1: [], 's1:rdp': [], s2: [], d1: ['v-pg'] })
    expect(r.contents.vaultEntries.map((e) => e.id)).toEqual(['v-pg'])
    const shown = JSON.stringify(r.contents.credentials)
    for (const secret of ['root-pw', 'desktop-pw', 'key-pass']) expect(shown).not.toContain(secret)
  })

  it('says a backup is a backup, rather than that it is not a file it knows', async () => {
    const path = join(dir, 'a.spbackup')
    writeFileSync(path, await sealWithPassphrase('{}', PASS, 'opsmaxx-backup'))
    expect(await openTransfer({ path, passphrase: PASS })).toMatchObject({ ok: false, code: 'backup' })
  })

  it('ignores credentials in a file that was not sealed', async () => {
    const path = join(dir, 'planted.json')
    writeFileSync(
      path,
      JSON.stringify({ magic: 'opsmaxx-transfer', version: 1, payload: { ...records, credentials: { s1: '{"password":"x"}' } } })
    )
    const r = await openTransfer({ path })
    expect(r).toMatchObject({ ok: true, token: null })
    if (r.ok) expect(r.contents.credentials).toEqual({})
  })

  it('refuses anything that is not a transfer file', async () => {
    const path = join(dir, 'other.json')
    writeFileSync(path, JSON.stringify({ hello: 'world' }))
    expect(await openTransfer({ path })).toMatchObject({ ok: false, code: 'invalid' })
  })
})

describe('storing an import', () => {
  async function opened(): Promise<string> {
    const { path } = await exportTo({ records, withCredentials: true, passphrase: PASS, masterPassword: MASTER })
    const r = await openTransfer({ path, passphrase: PASS })
    if (!r.ok || !r.token) throw new Error('did not open')
    return r.token
  }

  it('stores each credential under the record it became, desktop login included, and points it at the new vault entry', async () => {
    const token = await opened()
    const stored: Record<string, string> = {}
    const r = commitTransferCredentials(
      { token, ids: { s1: 's-new1', d1: 'db-new1' }, vaultEntries: { 'v-pg': 'v-new' } },
      (key, value) => {
        stored[key] = value
        return true
      }
    )
    expect(r).toEqual({ ok: true, stored: 3, skipped: 1, failed: 0 })
    expect(JSON.parse(stored['s-new1'])).toEqual({ password: 'root-pw' })
    expect(JSON.parse(stored['s-new1:rdp'])).toEqual({ password: 'desktop-pw' })
    expect(JSON.parse(stored['db-new1'])).toEqual({ vaultEntryId: 'v-new' })
    // s2 was already here, so its credential was not brought.
    expect(Object.keys(stored)).not.toContain('s2')
  })

  it('drops a credential naming a vault entry the import did not bring', async () => {
    const token = await opened()
    const stored: string[] = []
    const r = commitTransferCredentials({ token, ids: { d1: 'db-new1' }, vaultEntries: {} }, (key) => {
      stored.push(key)
      return true
    })
    expect(stored).toEqual([])
    expect(r.skipped).toBe(4)
  })

  it('is single use', async () => {
    const token = await opened()
    commitTransferCredentials({ token, ids: {}, vaultEntries: {} }, () => true)
    expect(commitTransferCredentials({ token, ids: { s1: 'x' }, vaultEntries: {} }, () => true)).toMatchObject({ ok: false })
  })

  it('counts what the keychain refused', async () => {
    const token = await opened()
    const r = commitTransferCredentials({ token, ids: { s1: 'a', s2: 'b' }, vaultEntries: {} }, () => false)
    expect(r).toMatchObject({ ok: false, stored: 0, failed: 3 })
  })
})

describe('the credential helpers', () => {
  it('reads both vault reference fields', () => {
    expect(vaultRefsOf(JSON.stringify({ vaultEntryId: 'a', vaultUriEntryId: 'b', password: 'p' }))).toEqual(['a', 'b'])
    expect(vaultRefsOf('not json')).toEqual([])
  })

  it('leaves a credential of a record that was not created where it was', () => {
    expect(remapCredential('s9', '{"password":"p"}', { s1: 'x' }, {})).toBeNull()
  })
})
