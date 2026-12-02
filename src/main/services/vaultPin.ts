import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { atomicWriteFileSync } from './atomicWrite'
import { secretsAvailable, secretsBackend } from './secretsBackend'
import { vaultExportKey, vaultStatus, vaultUnlockWithKey } from './vault'
import {
  VAULT_PIN_ATTEMPTS,
  VAULT_PIN_MAX,
  VAULT_PIN_MIN,
  vaultPinValid,
  type VaultPinStatus,
  type VaultPinUnlockResult,
  type VaultResult
} from '../../shared/vault'

/**
 * PIN unlock: the vault opens on this device with a short PIN instead of the
 * master password.
 *
 * The vault's derived key is stored wrapped twice: AES-256-GCM under a key that
 * scrypt derives from the PIN, and the result sealed again with safeStorage
 * (DPAPI on Windows, the keychain on macOS, libsecret on Linux). Neither the PIN
 * nor the master password is stored.
 *
 * What that protects, and what it does not:
 *
 *   Someone at the keyboard gets VAULT_PIN_ATTEMPTS tries. Each try is counted
 *   on disk BEFORE it is checked, so closing the app in the middle of one still
 *   spends it, and the last wrong PIN deletes the file.
 *
 *   A copy of the file is useless on another machine or OS account, because
 *   safeStorage will not open it there.
 *
 *   Anything that runs as this OS user CAN open the safeStorage layer and then
 *   try every PIN offline, where no counter applies. A PIN is too short to win
 *   that, so the PIN opens the vault on this device and does nothing else:
 *   setting one, and every export that carries credentials, still takes the
 *   master password.
 */

const FILE = join(app.getPath('userData'), 'pmf-ops-vault-pin.json')

// The vault's own work factor (vault.ts). More would buy little: at the
// keyboard the counter is what protects a PIN, and offline its length is.
const KDF = { N: 32768, r: 8, p: 3, keylen: 32, maxmem: 96 * 1024 * 1024 }

interface PinFile {
  version: 1
  /** scrypt salt for the PIN. */
  salt: string
  /** The vault's salt, so a key for another vault is recognised as stale. */
  vaultSalt: string
  /** safeStorage ciphertext of the PIN-sealed vault key (a JSON `Sealed`). */
  sealed: string
  /** Wrong PINs since the last right one. */
  failures: number
}

interface Sealed {
  iv: string
  tag: string
  data: string
}

const TOO_MANY = 'Too many wrong PINs. PIN unlock is off; use the master password.'
const STALE =
  'The PIN no longer opens this vault: the master password changed or the vault was replaced. ' +
  'PIN unlock is off. Unlock with the master password and set a new PIN.'
const UNREADABLE = 'This device can no longer read the PIN key. PIN unlock is off; use the master password.'
const BAD_FORMAT = `A PIN is ${VAULT_PIN_MIN} to ${VAULT_PIN_MAX} digits.`

function read(): PinFile | null {
  try {
    if (!existsSync(FILE)) return null
    const f = JSON.parse(readFileSync(FILE, 'utf8')) as Partial<PinFile>
    if (f?.version !== 1 || typeof f.salt !== 'string' || typeof f.vaultSalt !== 'string' || typeof f.sealed !== 'string') {
      return null
    }
    // A counter that is not a count is read as spent: failing closed costs one
    // master-password unlock, failing open would hand out fresh tries.
    const failures = Number.isInteger(f.failures) && (f.failures as number) >= 0 ? (f.failures as number) : VAULT_PIN_ATTEMPTS
    return { version: 1, salt: f.salt, vaultSalt: f.vaultSalt, sealed: f.sealed, failures }
  } catch {
    return null
  }
}

function write(f: PinFile): void {
  atomicWriteFileSync(FILE, JSON.stringify(f))
}

function remove(): void {
  rmSync(FILE, { force: true })
}

function derive(pin: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pin, salt, KDF.keylen, { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: KDF.maxmem }, (err, dk) =>
      err ? reject(err) : resolve(dk as Buffer)
    )
  })
}

function isSealed(v: unknown): v is Sealed {
  const s = v as Partial<Sealed> | null
  return !!s && typeof s.iv === 'string' && typeof s.tag === 'string' && typeof s.data === 'string'
}

// One PIN operation at a time. Two tries in flight would both read the same
// counter and both write it plus one, which is a free try each time.
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn)
  queue = run.catch(() => undefined)
  return run
}

/** Whether this device can keep a PIN key at all, and why not. */
export function vaultPinSupport(): { available: boolean; reason?: string } {
  if (!secretsAvailable()) return { available: false, reason: 'this system has no secure storage.' }
  // Linux's fallback when no keyring answered: Electron seals with a fixed
  // key, so the safeStorage layer would protect nothing.
  if (secretsBackend() === 'basic_text') return { available: false, reason: 'no system keyring was found.' }
  return { available: true }
}

export function vaultPinStatus(): VaultPinStatus {
  const support = vaultPinSupport()
  const f = read()
  return {
    available: support.available,
    ...(support.reason ? { reason: support.reason } : {}),
    enabled: f !== null,
    attemptsLeft: f ? Math.max(0, VAULT_PIN_ATTEMPTS - f.failures) : VAULT_PIN_ATTEMPTS
  }
}

/**
 * Store the vault key under `pin`. Needs the vault fully open, because the key
 * stored is the one in memory; the IPC handler opens it with the master
 * password first, so a PIN can never be set with a PIN.
 */
export function enableVaultPin(pin: string): Promise<VaultResult> {
  return serial(async () => {
    if (!vaultPinValid(pin)) return { ok: false, error: BAD_FORMAT }
    const support = vaultPinSupport()
    if (!support.available) return { ok: false, error: `PIN unlock is not available: ${support.reason}` }
    if (vaultStatus().stage !== 'open') return { ok: false, error: 'Unlock the vault first.' }
    const exported = vaultExportKey()
    if (!exported) return { ok: false, error: 'Unlock the vault first.' }
    let pinKey: Buffer | null = null
    try {
      const salt = randomBytes(16)
      pinKey = await derive(pin, salt)
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', pinKey, iv)
      const data = Buffer.concat([cipher.update(exported.key), cipher.final()])
      const sealed: Sealed = {
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64')
      }
      write({
        version: 1,
        salt: salt.toString('base64'),
        vaultSalt: exported.salt.toString('base64'),
        sealed: safeStorage.encryptString(JSON.stringify(sealed)).toString('base64'),
        failures: 0
      })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: `Could not save the PIN: ${(err as Error).message}` }
    } finally {
      pinKey?.fill(0)
      exported.key.fill(0)
    }
  })
}

export function disableVaultPin(): VaultResult {
  try {
    remove()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `Could not turn off PIN unlock: ${(err as Error).message}` }
  }
}

/**
 * The master password opened the vault, which proves more than a PIN does, so
 * the wrong PINs before it stop counting.
 */
export function clearVaultPinFailures(): void {
  const f = read()
  if (f && f.failures > 0) write({ ...f, failures: 0 })
}

export function vaultPinUnlock(pin: string): Promise<VaultPinUnlockResult> {
  return serial(() => attempt(pin))
}

async function attempt(pin: string): Promise<VaultPinUnlockResult> {
  const file = read()
  if (!file) return { ok: false, pinOff: true, error: 'PIN unlock is not set up. Use the master password.' }
  // Not counted: a PIN of the wrong shape cannot be the right one, so refusing
  // it tells nobody anything.
  if (!vaultPinValid(pin)) return { ok: false, error: BAD_FORMAT }
  if (file.failures >= VAULT_PIN_ATTEMPTS) {
    remove()
    return { ok: false, pinOff: true, error: TOO_MANY }
  }

  const tries = file.failures + 1
  // Spent before it is checked, so a try cut short still counts.
  write({ ...file, failures: tries })

  let sealed: Sealed
  try {
    const parsed: unknown = JSON.parse(safeStorage.decryptString(Buffer.from(file.sealed, 'base64')))
    if (!isSealed(parsed)) throw new Error('not a sealed key')
    sealed = parsed
  } catch {
    // Not the PIN's fault and never going to work: the OS store changed under
    // it, or the file was edited.
    remove()
    return { ok: false, pinOff: true, error: UNREADABLE }
  }

  const pinKey = await derive(pin, Buffer.from(file.salt, 'base64'))
  let key: Buffer
  try {
    const decipher = createDecipheriv('aes-256-gcm', pinKey, Buffer.from(sealed.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'))
    key = Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()])
  } catch {
    const left = VAULT_PIN_ATTEMPTS - tries
    if (left <= 0) {
      remove()
      return { ok: false, pinOff: true, error: TOO_MANY }
    }
    return { ok: false, attemptsLeft: left, error: left === 1 ? 'Wrong PIN. 1 try left.' : `Wrong PIN. ${left} tries left.` }
  } finally {
    pinKey.fill(0)
  }

  try {
    // The vault's GCM tag decides, as for every stored key: one that does not
    // open the file cannot half-open the vault.
    const opened = vaultUnlockWithKey(key, Buffer.from(file.vaultSalt, 'base64'))
    if (!opened.ok) {
      remove()
      return { ok: false, pinOff: true, error: STALE }
    }
  } finally {
    key.fill(0)
  }

  // Reset only the file this try counted against: a PIN set or removed in the
  // meantime is not this call's to undo.
  const now = read()
  if (now && now.sealed === file.sealed) write({ ...now, failures: 0 })
  return { ok: true }
}
