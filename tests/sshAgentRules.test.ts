import { describe, it, expect, vi } from 'vitest'
import { DEFAULT_SSH_AGENT_SETTINGS, type AgentDecision } from '../src/shared/sshAgentHost'
import {
  DefaultSigningPolicy,
  canAlwaysAllow,
  memoryRuleStore,
  type SignAttempt
} from '../src/main/services/sshAgent/policy'

/**
 * "Always allow" and "Always refuse" in the SSH key prompt.
 *
 * A rule is the user's answer for ONE path: this key, to this destination's
 * host key, from this origin (this computer, or the server a forwarded request
 * came through). These tests hold it to that, and to the rule that a forwarded
 * request is never covered by an approval given for anything wider.
 */

const identity = {
  entryId: 'v-1',
  name: 'Github key',
  publicKeyBase64: '',
  keyType: 'ssh-ed25519',
  fingerprint: 'SHA256:key'
}
const GITHUB = 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU'
const viaApi = { id: 'api-01.internal:22', label: 'deploy@api-01.internal' }

const forwardedFrom = (via = viaApi, host = GITHUB): SignAttempt => ({
  identity,
  destination: { hostKeyFingerprint: host, forwarded: true },
  via
})
const local = (host = GITHUB): SignAttempt => ({ identity, destination: { hostKeyFingerprint: host, forwarded: false } })

function policyAnswering(...answers: AgentDecision[]) {
  const ask = vi.fn(async (_req: SignAttempt & { canAlwaysAllow: boolean }) => answers.shift() ?? { allow: false as const })
  const rules = memoryRuleStore()
  const p = new DefaultSigningPolicy({ ask }, () => DEFAULT_SSH_AGENT_SETTINGS, () => 1_000, rules)
  return { p, ask, rules }
}

describe('Always allow', () => {
  it('stops asking for the same key, host and server', async () => {
    const { p, ask, rules } = policyAnswering({ allow: true, scope: 'once', always: true })
    expect(await p.allow(forwardedFrom())).toBe(true)
    expect(await p.allow(forwardedFrom())).toBe(true)
    expect(await p.allow(forwardedFrom())).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(rules.list()).toHaveLength(1)
    expect(rules.list()[0]).toMatchObject({ decision: 'allow', destination: GITHUB, forwarded: true, via: viaApi })
  })

  it('still asks from another server, to another host, or locally', async () => {
    const { p, ask } = policyAnswering(
      { allow: true, scope: 'once', always: true },
      { allow: true, scope: 'once' },
      { allow: true, scope: 'once' },
      { allow: true, scope: 'once' }
    )
    await p.allow(forwardedFrom())
    await p.allow(forwardedFrom({ id: 'other:22', label: 'other' }))
    await p.allow(forwardedFrom(viaApi, 'SHA256:somewhere-else'))
    await p.allow(local())
    expect(ask).toHaveBeenCalledTimes(4)
  })

  it('stops matching when the vault entry holds a different key', async () => {
    const { p, ask } = policyAnswering({ allow: true, scope: 'once', always: true }, { allow: false })
    await p.allow(forwardedFrom())
    const rekeyed = { ...forwardedFrom(), identity: { ...identity, fingerprint: 'SHA256:new-key' } }
    expect(await p.allow(rekeyed)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('is not offered, and not made, when the destination is unknown', async () => {
    const unbound: SignAttempt = { identity }
    expect(canAlwaysAllow(unbound)).toBe(false)
    const { p, ask, rules } = policyAnswering({ allow: true, scope: 'once', always: true })
    expect(await p.allow(unbound)).toBe(true)
    expect(ask.mock.calls[0][0].canAlwaysAllow).toBe(false)
    expect(rules.list()).toHaveLength(0)
  })

  it('is not made for a forwarded request from a server nobody knows', async () => {
    const orphan: SignAttempt = { identity, destination: { hostKeyFingerprint: GITHUB, forwarded: true } }
    expect(canAlwaysAllow(orphan)).toBe(false)
    const { p, rules } = policyAnswering({ allow: true, scope: 'once', always: true })
    expect(await p.allow(orphan)).toBe(true)
    expect(rules.list()).toHaveLength(0)
  })

  it('survives a vault lock, unlike the approvals that end', async () => {
    const { p, ask } = policyAnswering({ allow: true, scope: 'once', always: true })
    await p.allow(local())
    p.forgetAll()
    expect(await p.allow(local())).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
  })
})

describe('Always refuse', () => {
  it('refuses without asking again', async () => {
    const { p, ask, rules } = policyAnswering({ allow: false, always: true })
    expect(await p.allow(forwardedFrom())).toBe(false)
    expect(await p.allow(forwardedFrom())).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(rules.list()[0].decision).toBe('refuse')
  })

  it('can be made for a forwarded request whose server is unknown', async () => {
    const orphan: SignAttempt = { identity, destination: { hostKeyFingerprint: GITHUB, forwarded: true } }
    const { p, ask } = policyAnswering({ allow: false, always: true })
    await p.allow(orphan)
    expect(await p.allow(orphan)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('wins over an approval remembered until the vault locks', async () => {
    const { p, ask } = policyAnswering({ allow: true, scope: 'session' }, { allow: false, always: true })
    await p.allow({ identity })
    // A key-wide approval exists, but a rule for this exact path says no.
    const rules = (p as unknown as { rules: { add: (r: unknown) => void } }).rules
    rules.add({
      id: 'r', entryId: identity.entryId, keyName: identity.name, keyFingerprint: identity.fingerprint,
      destination: GITHUB, forwarded: false, decision: 'refuse', createdAt: 0
    })
    expect(await p.allow(local())).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
  })
})

describe('approvals that end', () => {
  it('are listed and can be revoked one key at a time', async () => {
    const { p, ask } = policyAnswering({ allow: true, scope: 'session' }, { allow: true, scope: 'once' })
    await p.allow({ identity })
    expect(p.grants()).toEqual([{ entryId: 'v-1', keyName: 'Github key', scope: 'session', until: undefined, refusing: undefined }])
    p.forget('v-1')
    expect(p.grants()).toEqual([])
    await p.allow({ identity })
    expect(ask).toHaveBeenCalledTimes(2)
  })
})
