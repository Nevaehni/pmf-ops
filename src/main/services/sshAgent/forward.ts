// The agents a forwarded SSH session talks to.
//
// ssh2 forwards a server's agent requests to whatever `agent` it was given,
// through `getStream()`. Two kinds are built here:
//
//   vault   Served in-process by the same protocol handler as the agent socket
//           PMF Ops offers other tools (handleMessage), over the vault's SSH
//           keys. Every signature goes through that agent's signing policy and
//           needs the vault unlocked, exactly as a signature through the socket.
//   system  A proxy in front of this computer's agent (SSH_AUTH_SOCK, or the
//           Windows OpenSSH pipe) that offers only the keys chosen for the
//           connection, and refuses to sign with any other.
//
// "Only these keys" is enforced here, in the agent the server talks to: the
// server never sees, and cannot ask to sign with, a key that was not chosen.

import { connect } from 'node:net'
import { createHash } from 'node:crypto'
import { Duplex } from 'node:stream'
import ssh2 from 'ssh2'
import { AGENT, type AgentVia } from '../../../shared/sshAgentHost'
import { FAILURE, MessageStream, Reader, frame, identitiesAnswer } from './protocol'
import { handleMessage, type AgentDeps, type LoadedKey, type SessionState } from './agent'

const { BaseAgent } = ssh2 as unknown as { BaseAgent: new () => object }

/** `SHA256:…` for a public key blob, as ssh-keygen -l prints it. */
export function blobFingerprint(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

/** A duplex that frames what the server sends and answers each message. */
function protocolDuplex(answer: (body: Buffer) => Promise<Buffer>): Duplex {
  const framing = new MessageStream()
  let chain: Promise<void> = Promise.resolve()
  const d = new Duplex({
    read() {},
    write(chunk: Buffer, _enc, cb) {
      let messages: Buffer[]
      try {
        messages = framing.push(chunk)
      } catch (err) {
        cb(err as Error)
        return
      }
      // In order: the protocol is request/response and replies must match.
      for (const body of messages) chain = chain.then(async () => void d.push(await answer(body)))
      cb()
    }
  })
  return d
}

/** Keys from the vault, limited to `entryIds` when given. `via` is the server
 *  this agent is forwarded to, which a request through it came from. */
export function vaultForwardAgent(deps: AgentDeps, entryIds?: readonly string[], via?: AgentVia): object {
  const allowed = entryIds && entryIds.length > 0 ? new Set(entryIds) : null
  const limited: AgentDeps = {
    ...deps,
    keys: (): LoadedKey[] => deps.keys().filter((k) => !allowed || allowed.has(k.identity.entryId)),
    // Every signature asked for here is forwarded, whatever the remote client
    // says: `ssh` on the server binds its own next hop with is_forwarding
    // false, and taking that at its word would let an approval remembered
    // from local use sign for the server without a prompt.
    policy: () => {
      const inner = deps.policy()
      return {
        forgetAll: () => inner.forgetAll(),
        allow: (attempt) =>
          inner.allow({
            ...attempt,
            destination: { hostKeyFingerprint: attempt.destination?.hostKeyFingerprint ?? '', forwarded: true },
            via
          })
      }
    }
  }
  const agent = new BaseAgent() as {
    getStream(cb: (err: Error | null, stream?: Duplex) => void): void
  }
  agent.getStream = (cb) => {
    // A forwarded channel is always somebody else's request.
    const session: SessionState = { destination: undefined }
    cb(null, protocolDuplex((body) => handleMessage(body, session, limited)))
  }
  return agent
}

/**
 * This computer's agent, offering only the keys whose fingerprints are in
 * `fingerprints`. The list is applied to IDENTITIES_ANSWER, and a sign request
 * for any other key is refused here without reaching the real agent.
 */
export function filteredSystemAgent(socket: string, fingerprints: readonly string[]): object {
  const allowed = new Set(fingerprints)
  const agent = new BaseAgent() as {
    getStream(cb: (err: Error | null, stream?: Duplex) => void): void
  }
  agent.getStream = (cb) => {
    const upstream = connect(socket)
    const fromAgent = new MessageStream()
    // What each pending request was, so its reply can be filtered.
    const asked: number[] = []
    let local: Duplex | null = null
    upstream.on('data', (chunk) => {
      let replies: Buffer[]
      try {
        replies = fromAgent.push(chunk)
      } catch {
        upstream.destroy()
        return
      }
      for (const body of replies) {
        const kind = asked.shift()
        if (kind === AGENT.REQUEST_IDENTITIES && body[0] === AGENT.IDENTITIES_ANSWER) {
          const r = new Reader(body.subarray(1))
          const n = r.uint32()
          const keys: { blob: Buffer; comment: string }[] = []
          for (let i = 0; i < n; i++) {
            const blob = r.blob()
            const comment = r.str()
            if (allowed.has(blobFingerprint(blob))) keys.push({ blob, comment })
          }
          local?.push(identitiesAnswer(keys))
        } else {
          local?.push(frame(body))
        }
      }
    })
    upstream.on('error', () => local?.destroy())
    upstream.on('close', () => local?.push(null))
    const framing = new MessageStream()
    local = new Duplex({
      read() {},
      write(chunk: Buffer, _enc, done) {
        let messages: Buffer[]
        try {
          messages = framing.push(chunk)
        } catch (err) {
          done(err as Error)
          return
        }
        for (const body of messages) {
          if (body[0] === AGENT.SIGN_REQUEST) {
            const blob = new Reader(body.subarray(1)).blob()
            if (!allowed.has(blobFingerprint(blob))) {
              local?.push(FAILURE)
              continue
            }
          }
          asked.push(body[0])
          upstream.write(frame(body))
        }
        done()
      },
      final(done) {
        upstream.end()
        done()
      }
    })
    upstream.once('connect', () => cb(null, local!))
    upstream.once('error', (err) => cb(err))
  }
  return agent
}

/** The keys a system agent offers, for choosing which to forward. */
export function systemAgentIdentities(socket: string): Promise<{ fingerprint: string; comment: string; type: string }[]> {
  return new Promise((resolve) => {
    const agent = (ssh2 as unknown as { createAgent(p: string): { getIdentities(cb: (e: Error | null, keys?: { type: string; comment?: string; getPublicSSH(): Buffer }[]) => void): void } }).createAgent(socket)
    agent.getIdentities((err, keys) => {
      if (err || !keys) return resolve([])
      resolve(keys.map((k) => ({ fingerprint: blobFingerprint(k.getPublicSSH()), comment: k.comment ?? '', type: k.type })))
    })
  })
}
