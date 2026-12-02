import { describe, it, expect, beforeEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// PIN unlock against the real vault: the PIN opens the vault on this device and
// nothing else. These pin the counter (spent before it is checked, persisted,
// reset only by a right answer), the clean-up when the stored key can no longer
// work, and that the key never sits on disk in the clear.

const userData = mkdtempSync(join(tmpdir(), 'pmf-ops-vault-pin-'))
const store = vi.hoisted(() => ({ available: true, backend: null as string | null, decryptFails: false }))

vi.mock('electron', () => ({
  app: { getPath: () => userData },
  safeStorage: {
    isEncryptionAvailable: () => store.available,
    // A reversible stand-in for DPAPI: what is under test is the flow.
    encryptString: (s: string) => Buffer.from(`enc:${s}`, 'utf8'),
    decryptString: (b: Buffer) => {
      if (store.decryptFails) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.')
      return b.toString('utf8').replace(/^enc:/, '')
    }
  }
}))
vi.mock('../src/main/services/secretsBackend', () => ({
  secretsAvailable: () => store.available,
  secretsWritable: () => store.available && store.backend !== 'basic_text',
  secretsBackend: () => store.backend
}))
vi.mock('../src/main/services/secrets', () => ({ getSecret: () => null }))

const vault = await import('../src/main/services/vault')
const pins = await import('../src/main/services/vaultPin')

const MASTER = 'a long enough master password'
const PIN = '482916'
const PIN_FILE = join(userData, 'pmf-ops-vault-pin.json')
const VAULT_FILE = join(userData, 'pmf-ops-vault.json')

const failures = (): number => (JSON.parse(readFileSync(PIN_FILE, 'utf8')) as { failures: number }).failures

beforeEach(async () => {
  store.available = true
  store.backend = null
  store.decryptFails = false
  vault.vaultLock()
  rmSync(VAULT_FILE, { force: true })
  pins.disableVaultPin()
  expect((await vault.vaultCreate(MASTER)).ok).toBe(true)
  expect(vault.vaultSave([{ id: 'e1', name: 'db', kind: 'login', password: 'pg-secret' } as never]).ok).toBe(true)
})

async function lockedWithPin(): Promise<void> {
  expect((await pins.enableVaultPin(PIN)).ok).toBe(true)
  vault.vaultLock()
}

describe('setting a PIN', () => {
  it('needs the vault fully open', async () => {
    vault.vaultSecure()
    expect((await pins.enableVaultPin(PIN)).ok).toBe(false)
    vault.vaultLock()
    expect((await pins.enableVaultPin(PIN)).ok).toBe(false)
    expect(pins.vaultPinStatus().enabled).toBe(false)
  })

  it('refuses a PIN that is not 4 to 12 digits', async () => {
    for (const bad of ['123', '1234567890123', '12ab', '']) {
      expect((await pins.enableVaultPin(bad)).ok).toBe(false)
    }
  })

  it('is unavailable without a real keyring', async () => {
    store.backend = 'basic_text'
    const r = await pins.enableVaultPin(PIN)
    expect(r.ok).toBe(false)
    expect(pins.vaultPinStatus()).toMatchObject({ available: false, enabled: false })
  })

  it('never writes the vault key or the PIN in the clear', async () => {
    const key = vault.vaultExportKey()!.key.toString('base64')
    await pins.enableVaultPin(PIN)
    const raw = readFileSync(PIN_FILE, 'utf8')
    expect(raw).not.toContain(key)
    expect(raw).not.toContain(PIN)
    // The sealed part is the safeStorage layer's output, and under it the
    // PIN-encrypted key, not the key itself.
    const sealed = Buffer.from((JSON.parse(raw) as { sealed: string }).sealed, 'base64').toString('utf8')
    expect(sealed.startsWith('enc:')).toBe(true)
    expect(sealed).not.toContain(key)
  })
})

describe('unlocking with the PIN', () => {
  it('opens a locked vault fully', async () => {
    await lockedWithPin()
    expect((await pins.vaultPinUnlock(PIN)).ok).toBe(true)
    expect(vault.vaultStatus().stage).toBe('open')
    expect(vault.vaultList().entries?.map((e) => e.id)).toEqual(['e1'])
  })

  it('counts wrong PINs, says how many are left, and remembers them', async () => {
    await lockedWithPin()
    const r = await pins.vaultPinUnlock('000000')
    expect(r).toMatchObject({ ok: false, attemptsLeft: 4 })
    expect(r.error).toMatch(/Wrong PIN\. 4 tries left/)
    expect(failures()).toBe(1)
    expect(pins.vaultPinStatus().attemptsLeft).toBe(4)
    expect(vault.vaultStatus().stage).toBe('locked')
  })

  it('spends a try before checking it, so an interrupted try still counts', async () => {
    await lockedWithPin()
    const pending = pins.vaultPinUnlock('000000')
    // scrypt is still running; the try must already be on disk.
    await new Promise((r) => setImmediate(r))
    expect(failures()).toBe(1)
    await pending
  })

  it('turns itself off after five wrong PINs', async () => {
    await lockedWithPin()
    for (let i = 0; i < 4; i++) expect((await pins.vaultPinUnlock('000000')).pinOff).toBeUndefined()
    const last = await pins.vaultPinUnlock('000000')
    expect(last).toMatchObject({ ok: false, pinOff: true })
    expect(existsSync(PIN_FILE)).toBe(false)
    // Even the right PIN is no use now.
    expect((await pins.vaultPinUnlock(PIN)).ok).toBe(false)
  })

  it('gives two tries made at once a count each', async () => {
    await lockedWithPin()
    await Promise.all([pins.vaultPinUnlock('000000'), pins.vaultPinUnlock('111111')])
    expect(failures()).toBe(2)
  })

  it('does not count a PIN of the wrong shape', async () => {
    await lockedWithPin()
    expect((await pins.vaultPinUnlock('12')).ok).toBe(false)
    expect(failures()).toBe(0)
  })

  it('starts the count again after the right PIN', async () => {
    await lockedWithPin()
    await pins.vaultPinUnlock('000000')
    await pins.vaultPinUnlock('000000')
    expect((await pins.vaultPinUnlock(PIN)).ok).toBe(true)
    expect(failures()).toBe(0)
  })

  it('starts the count again after the master password', async () => {
    await lockedWithPin()
    await pins.vaultPinUnlock('000000')
    expect((await vault.vaultUnlock(MASTER)).ok).toBe(true)
    pins.clearVaultPinFailures()
    expect(failures()).toBe(0)
  })

  it('does not lock a vault that was only secured when the PIN is wrong', async () => {
    expect((await pins.enableVaultPin(PIN)).ok).toBe(true)
    vault.vaultSecure()
    await pins.vaultPinUnlock('000000')
    // Background work keeps its credentials.
    expect(vault.vaultStatus()).toMatchObject({ unlocked: true, stage: 'secured' })
  })
})

describe('a stored key that can no longer work', () => {
  it('is removed, and says so, after the master password changes', async () => {
    await pins.enableVaultPin(PIN)
    expect((await vault.vaultChangePassword(MASTER, 'another long master password')).ok).toBe(true)
    vault.vaultLock()
    const r = await pins.vaultPinUnlock(PIN)
    expect(r).toMatchObject({ ok: false, pinOff: true })
    expect(r.error).toMatch(/no longer opens this vault/)
    expect(existsSync(PIN_FILE)).toBe(false)
  })

  it('is removed when this device can no longer read it', async () => {
    await lockedWithPin()
    store.decryptFails = true
    const r = await pins.vaultPinUnlock(PIN)
    expect(r).toMatchObject({ ok: false, pinOff: true })
    expect(existsSync(PIN_FILE)).toBe(false)
  })
})

describe('exports read the vault with the master password', () => {
  it('opens the entries with the master password, and only with it', async () => {
    const ok = await vault.vaultEntriesWithPassword(MASTER)
    expect(ok.ok && ok.entries.map((e) => e.id)).toEqual(['e1'])
    expect((await vault.vaultEntriesWithPassword(PIN)).ok).toBe(false)
    expect((await vault.vaultEntriesWithPassword('')).ok).toBe(false)
  })

  it('leaves an open vault open after a wrong password', async () => {
    await vault.vaultEntriesWithPassword('a wrong password entirely')
    expect(vault.vaultStatus().stage).toBe('open')
  })
})
