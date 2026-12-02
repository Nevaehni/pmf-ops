// SSH keys in the vault: generate a pair, import one from a file, export one.
//
// Generation and parsing use ssh2's own key code, the same code that later
// signs with the key, so a key made here is one the connection can use.
// Formats in: OpenSSH, PEM (PKCS#1, PKCS#8) and PuTTY .ppk. Formats out:
// OpenSSH as stored, PuTTY .ppk (version 2), and the public key alone.

import { createHash, createHmac, createPrivateKey } from 'node:crypto'
// A default import: Node cannot resolve `utils` as a named export of ssh2's
// CommonJS entry (tests/esmExternals.test.ts).
import ssh2 from 'ssh2'

const { utils } = ssh2

export type SshKeyType = 'ed25519' | 'rsa' | 'ecdsa'

export interface KeyPair {
  privateKey: string
  publicKey: string
  /** SHA256:… as `ssh-keygen -l` prints it. */
  fingerprint: string
}

export function fingerprintOf(publicKey: string): string {
  const b64 = publicKey.trim().split(/\s+/)[1] ?? ''
  const digest = createHash('sha256').update(Buffer.from(b64, 'base64')).digest('base64').replace(/=+$/, '')
  return `SHA256:${digest}`
}

const clean = (comment: string): string => comment.replace(/[\r\n]/g, ' ').trim().slice(0, 200)

export function generateSshKey(type: SshKeyType, comment = ''): KeyPair {
  const opts =
    type === 'rsa' ? { bits: 4096, comment: clean(comment) } : type === 'ecdsa' ? { bits: 256, comment: clean(comment) } : { comment: clean(comment) }
  const pair = utils.generateKeyPairSync(type, opts as never) as { private: string; public: string }
  const publicKey = pair.public.trim()
  return { privateKey: pair.private.trim() + '\n', publicKey, fingerprint: fingerprintOf(publicKey) }
}

export type ImportResult =
  | { ok: true; privateKey: string; publicKey: string; comment: string; fingerprint: string; encrypted: boolean }
  | { ok: false; needsPassphrase: true }
  | { ok: false; needsPassphrase?: false; error: string }

type ParsedKey = {
  type: string
  comment: string
  isPrivateKey(): boolean
  getPrivatePEM(): string
  getPublicSSH(): Buffer
}

/**
 * Read a private key file's text.
 *
 * OpenSSH and PEM keys are stored exactly as given, so an encrypted one stays
 * encrypted and its passphrase goes in the entry's passphrase field. A .ppk is
 * converted to PEM, which needs its passphrase now if it has one: nothing else
 * in the app reads PuTTY's format.
 */
export function importSshKey(text: string, passphrase?: string): ImportResult {
  const isPpk = /^PuTTY-User-Key-File-\d+:/m.test(text)
  const parsed = utils.parseKey(text, passphrase || undefined) as ParsedKey | ParsedKey[] | Error
  if (parsed instanceof Error) {
    if (/passphrase|encrypted|decrypt/i.test(parsed.message) && !passphrase) return { ok: false, needsPassphrase: true }
    if (isPpk && /Unsupported key format/i.test(parsed.message)) {
      return { ok: false, error: 'Only RSA keys can be imported from a .ppk file. Export the key from PuTTYgen in OpenSSH format instead.' }
    }
    return { ok: false, error: parsed.message }
  }
  const key = Array.isArray(parsed) ? parsed[0] : parsed
  if (!key || !key.isPrivateKey()) return { ok: false, error: 'That file holds no private key.' }
  const publicKey = `${key.type} ${key.getPublicSSH().toString('base64')}${key.comment ? ` ${clean(key.comment)}` : ''}`
  const privateKey = isPpk ? key.getPrivatePEM().trim() + '\n' : text.trim() + '\n'
  return {
    ok: true,
    privateKey,
    publicKey,
    comment: clean(key.comment ?? ''),
    fingerprint: fingerprintOf(publicKey),
    // Encrypted when it would not open without the passphrase it was given.
    encrypted: !isPpk && !!passphrase && utils.parseKey(text) instanceof Error
  }
}

// --- PuTTY .ppk, version 2, unencrypted -------------------------------------

const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const sshString = (b: Buffer | string): Buffer => {
  const buf = typeof b === 'string' ? Buffer.from(b) : b
  return Buffer.concat([u32(buf.length), buf])
}
/** An SSH mpint from an unsigned big-endian buffer. */
const mpint = (raw: Buffer): Buffer => {
  let i = 0
  while (i < raw.length - 1 && raw[i] === 0) i++
  let b = raw.subarray(i)
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b])
  return sshString(b)
}
const b64u = (s: string): Buffer => Buffer.from(s, 'base64url')
const lines = (b: Buffer): string[] => b.toString('base64').match(/.{1,64}/g) ?? []

/**
 * A private key in PuTTY's .ppk format (v2, no encryption), for PuTTY,
 * WinSCP and anything else that reads it. The file is as sensitive as the key.
 */
export function toPpk(privateKey: string, passphrase?: string): string {
  const parsed = utils.parseKey(privateKey, passphrase || undefined) as ParsedKey | ParsedKey[] | Error
  if (parsed instanceof Error) throw parsed
  const key = Array.isArray(parsed) ? parsed[0] : parsed
  const algorithm = key.type
  const publicBlob = key.getPublicSSH()
  const jwk = createPrivateKey(key.getPrivatePEM()).export({ format: 'jwk' }) as Record<string, string>
  let privateBlob: Buffer
  if (algorithm === 'ssh-rsa') {
    privateBlob = Buffer.concat([mpint(b64u(jwk.d)), mpint(b64u(jwk.p)), mpint(b64u(jwk.q)), mpint(b64u(jwk.qi))])
  } else if (algorithm === 'ssh-ed25519') {
    privateBlob = sshString(b64u(jwk.d))
  } else if (algorithm.startsWith('ecdsa-sha2-')) {
    privateBlob = mpint(b64u(jwk.d))
  } else {
    throw new Error(`PuTTY export does not support ${algorithm} keys.`)
  }
  const comment = clean(key.comment ?? '')
  const encryption = 'none'
  const macKey = createHash('sha1').update('putty-private-key-file-mac-key').digest()
  const macData = Buffer.concat([
    sshString(algorithm),
    sshString(encryption),
    sshString(comment),
    sshString(publicBlob),
    sshString(privateBlob)
  ])
  const mac = createHmac('sha1', macKey).update(macData).digest('hex')
  const pub = lines(publicBlob)
  const priv = lines(privateBlob)
  return [
    `PuTTY-User-Key-File-2: ${algorithm}`,
    `Encryption: ${encryption}`,
    `Comment: ${comment}`,
    `Public-Lines: ${pub.length}`,
    ...pub,
    `Private-Lines: ${priv.length}`,
    ...priv,
    `Private-MAC: ${mac}`,
    ''
  ].join('\r\n')
}
