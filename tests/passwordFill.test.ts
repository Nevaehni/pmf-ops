import { describe, expect, it } from 'vitest'
import { detectPasswordPrompt } from '../src/shared/passwordPrompt'
import { isFillSource, secretForFill } from '../src/main/services/promptFill'
import type { VaultEntry } from '../src/shared/vault'

describe('password prompts', () => {
  it('recognises what sudo, ssh, su and database clients print', () => {
    expect(detectPasswordPrompt('[sudo] password for alice: ')).toEqual({ kind: 'sudo', user: 'alice' })
    expect(detectPasswordPrompt('Password:')).toEqual({ kind: 'password' })
    expect(detectPasswordPrompt("deploy@10.0.0.4's password: ")).toEqual({ kind: 'password' })
    expect(detectPasswordPrompt('Enter password: ')).toEqual({ kind: 'password' })
    expect(detectPasswordPrompt("Password for 'https://git.example.com': ")).toEqual({ kind: 'password' })
    expect(detectPasswordPrompt("Enter passphrase for key '/home/a/.ssh/id_ed25519': ")).toEqual({ kind: 'passphrase' })
  })

  it('does not offer to fill a new password, or output that only mentions one', () => {
    expect(detectPasswordPrompt('New password: ')).toBeNull()
    expect(detectPasswordPrompt('Retype new password: ')).toBeNull()
    expect(detectPasswordPrompt('Confirm password: ')).toBeNull()
    expect(detectPasswordPrompt('password changed for alice')).toBeNull()
    expect(detectPasswordPrompt('Forgot your password? Visit the site')).toBeNull()
    expect(detectPasswordPrompt('')).toBeNull()
  })
})

const entry = (e: Partial<VaultEntry> & { id: string }): VaultEntry =>
  ({ name: e.id, kind: 'login', url: '', username: '', password: '', ...e }) as VaultEntry

describe('filling a prompt from the vault', () => {
  const entries = [
    entry({ id: 'db', name: 'Postgres admin', password: 's3cret' }),
    entry({ id: 'key', kind: 'sshkey', password: 'key-pass', privateKey: '-----BEGIN' } as never),
    entry({ id: 'empty' })
  ]
  const stored: Record<string, string> = {
    plain: JSON.stringify({ password: 'login-pass' }),
    linked: JSON.stringify({ vaultEntryId: 'db' }),
    keyed: JSON.stringify({ vaultEntryId: 'key' }),
    agent: JSON.stringify({ agentSocket: '/run/agent' })
  }
  const look = (id: string): string | null => stored[id] ?? null

  it('only accepts a named source, never a value', () => {
    expect(isFillSource({ kind: 'vault', entryId: 'db' })).toBe(true)
    expect(isFillSource({ kind: 'server', serverId: 'web' })).toBe(true)
    expect(isFillSource({ kind: 'value', value: 'x' })).toBe(false)
    expect(isFillSource({ kind: 'vault', entryId: '' })).toBe(false)
    expect(isFillSource(null)).toBe(false)
  })

  it('takes a vault entry’s password, and says why when there is none', () => {
    expect(secretForFill({ kind: 'vault', entryId: 'db' }, entries, look)).toEqual({ ok: true, value: 's3cret' })
    expect(secretForFill({ kind: 'vault', entryId: 'key' }, entries, look)).toEqual({ ok: true, value: 'key-pass' })
    expect(secretForFill({ kind: 'vault', entryId: 'empty' }, entries, look)).toMatchObject({ ok: false })
    expect(secretForFill({ kind: 'vault', entryId: 'gone' }, entries, look)).toMatchObject({ ok: false })
  })

  it('reports a locked vault as locked, so the person is asked to unlock it', () => {
    expect(secretForFill({ kind: 'vault', entryId: 'db' }, null, look)).toMatchObject({ ok: false, locked: true })
    expect(secretForFill({ kind: 'server', serverId: 'linked' }, null, look)).toMatchObject({ ok: false, locked: true })
  })

  it('takes a server’s login password from where it is stored, but never a key’s passphrase', () => {
    expect(secretForFill({ kind: 'server', serverId: 'plain' }, entries, look)).toEqual({ ok: true, value: 'login-pass' })
    expect(secretForFill({ kind: 'server', serverId: 'linked' }, entries, look)).toEqual({ ok: true, value: 's3cret' })
    expect(secretForFill({ kind: 'server', serverId: 'keyed' }, entries, look)).toMatchObject({ ok: false })
    expect(secretForFill({ kind: 'server', serverId: 'agent' }, entries, look)).toMatchObject({ ok: false })
    expect(secretForFill({ kind: 'server', serverId: 'unknown' }, entries, look)).toMatchObject({ ok: false })
  })
})
