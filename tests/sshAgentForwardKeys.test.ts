import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server as NetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { AgentProtocol, utils } from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT } from '../src/shared/sshAgentHost'
import { loadKeys, type AgentDeps } from '../src/main/services/sshAgent/agent'
import { MessageStream, Reader, Writer, frame } from '../src/main/services/sshAgent/protocol'
import {
  blobFingerprint,
  filteredSystemAgent,
  vaultForwardAgent
} from '../src/main/services/sshAgent/forward'
import type { VaultEntry } from '../src/shared/vault'

/**
 * Which keys a forwarded agent offers.
 *
 * "Only these keys" is enforced by the agent the server talks to, not by the
 * UI: a key left out must be missing from the list the server sees, and a
 * request to sign with it must be refused even when the server already knows
 * its public half.
 */

function rsaPem(): string {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' }
  }).privateKey
}

const entry = (id: string): VaultEntry =>
  ({ id, name: id, kind: 'sshkey', url: '', username: 'root', password: '', privateKey: rsaPem() }) as VaultEntry

function streamOf(agent: object): Promise<Duplex> {
  return new Promise((resolve, reject) =>
    (agent as { getStream(cb: (e: Error | null, s?: Duplex) => void): void }).getStream((e, s) =>
      e ? reject(e) : resolve(s!)
    )
  )
}

/** Sends one request body and resolves with the reply body. */
function ask(stream: Duplex, body: Buffer): Promise<Buffer> {
  const framing = new MessageStream()
  return new Promise((resolve) => {
    const onData = (chunk: Buffer): void => {
      const [reply] = framing.push(chunk)
      if (reply) {
        stream.off('data', onData)
        resolve(reply)
      }
    }
    stream.on('data', onData)
    stream.write(frame(body))
  })
}

function listedFingerprints(reply: Buffer): string[] {
  expect(reply[0]).toBe(AGENT.IDENTITIES_ANSWER)
  const r = new Reader(reply.subarray(1))
  const n = r.uint32()
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    out.push(blobFingerprint(r.blob()))
    r.str()
  }
  return out
}

const signRequest = (blob: Buffer): Buffer =>
  new Writer().byte(AGENT.SIGN_REQUEST).blob(blob).blob(Buffer.from('data')).uint32(0).body()

describe('vault keys forwarded to a server', () => {
  const keys = loadKeys([entry('chosen'), entry('other')])
  const deps: AgentDeps = {
    keys: () => keys,
    policy: () => ({ allow: async () => true, forgetAll: () => {} }),
    canSign: () => true
  }
  const blobOf = (id: string): Buffer => keys.find((k) => k.identity.entryId === id)!.parsed.getPublicSSH()

  it('offers every vault key when none were chosen', async () => {
    const s = await streamOf(vaultForwardAgent(deps))
    const listed = listedFingerprints(await ask(s, Buffer.from([AGENT.REQUEST_IDENTITIES])))
    expect(listed).toHaveLength(2)
  })

  it('offers only the chosen keys, and will not sign with another', async () => {
    const s = await streamOf(vaultForwardAgent(deps, ['chosen']))
    const listed = listedFingerprints(await ask(s, Buffer.from([AGENT.REQUEST_IDENTITIES])))
    expect(listed).toEqual([blobFingerprint(blobOf('chosen'))])

    expect((await ask(s, signRequest(blobOf('other'))))[0]).toBe(AGENT.FAILURE)
    expect((await ask(s, signRequest(blobOf('chosen'))))[0]).toBe(AGENT.SIGN_RESPONSE)
  })

  it('marks every signature as forwarded, so a remembered approval does not cover it', async () => {
    const allow = vi.fn(async () => true)
    const s = await streamOf(vaultForwardAgent({ ...deps, policy: () => ({ allow, forgetAll: () => {} }) }))
    await ask(s, signRequest(blobOf('chosen')))
    expect(allow).toHaveBeenCalledWith(expect.objectContaining({ destination: expect.objectContaining({ forwarded: true }) }))
  })

  it('signs nothing while the vault is locked', async () => {
    const s = await streamOf(vaultForwardAgent({ ...deps, canSign: () => false }, ['chosen']))
    expect((await ask(s, signRequest(blobOf('chosen'))))[0]).toBe(AGENT.FAILURE)
  })
})

describe("this computer's agent, filtered", () => {
  let dir = ''
  let server: NetServer | null = null
  afterEach(() => {
    server?.close()
    server = null
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  async function fakeAgent(onSign: () => void): Promise<{ socket: string; blobs: Buffer[] }> {
    dir = mkdtempSync(join(tmpdir(), 'pmf-fwd-'))
    const socket = process.platform === 'win32' ? `\\\\.\\pipe\\pmf-fwd-${process.pid}` : join(dir, 'agent.sock')
    const parsed = [rsaPem(), rsaPem()].map((pem) => {
      const k = utils.parseKey(pem)
      if (k instanceof Error) throw k
      return Array.isArray(k) ? k[0] : k
    })
    server = createServer((conn) => {
      const protocol = new AgentProtocol(false)
      protocol.on('identities', (req) => protocol.getIdentitiesReply(req, parsed))
      protocol.on('sign', (req, pub, data) => {
        onSign()
        const key = parsed.find((k) => k.getPublicSSH().equals(pub.getPublicSSH()))!
        protocol.signReply(req, key.sign(data))
      })
      conn.pipe(protocol).pipe(conn)
    })
    await new Promise<void>((r) => server!.listen(socket, r))
    return { socket, blobs: parsed.map((k) => k.getPublicSSH()) }
  }

  it('lists only the chosen fingerprints and refuses the rest before the real agent sees them', async () => {
    const onSign = vi.fn()
    const { socket, blobs } = await fakeAgent(onSign)
    const chosen = blobFingerprint(blobs[0])
    const s = await streamOf(filteredSystemAgent(socket, [chosen]))

    expect(listedFingerprints(await ask(s, Buffer.from([AGENT.REQUEST_IDENTITIES])))).toEqual([chosen])

    expect((await ask(s, signRequest(blobs[1])))[0]).toBe(AGENT.FAILURE)
    expect(onSign).not.toHaveBeenCalled()

    expect((await ask(s, signRequest(blobs[0])))[0]).toBe(AGENT.SIGN_RESPONSE)
    expect(onSign).toHaveBeenCalledTimes(1)
    s.end()
  })
})
