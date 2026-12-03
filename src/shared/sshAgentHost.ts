/**
 * The SSH agent protocol, as this app SERVES it.
 *
 * Not to be confused with `sshAgent.ts` next door, which is the other
 * direction: that one resolves which agent PMF Ops should TALK TO for a given
 * host. This one is the agent PMF Ops IS. The two never meet, and the name is
 * the only thing keeping them apart -- so if you are looking for
 * `IdentityAgent` handling, it is the other file.
 *
 * Implemented from the published specification -- `draft-miller-ssh-agent`,
 * plus OpenSSH's `session-bind@openssh.com` and
 * `restrict-destination-v00@openssh.com` extensions -- and from nobody's
 * source. OpenSSH's own agent is BSD-licensed and would be usable; the
 * implementations people usually reach for when reading "how does this work"
 * are not, and this repository is MIT with a CI test that fails on a GPL
 * dependency. Reading a wire format out of an RFC is also simply the right way
 * to get a wire format.
 *
 * WHAT THIS IS FOR. PMF Ops already holds SSH private keys, encrypted, in its
 * own vault. Every other tool on the machine -- git, rsync, ansible, a
 * terminal the user opened themselves -- reaches keys through an agent socket.
 * Without one, a key in the vault is a key only PMF Ops can use, so people keep
 * a second copy in `~/.ssh` and the vault protects nothing. With one, the vault
 * becomes the place the key actually lives.
 *
 * It works with no addy at all, which is why the plan calls it the biggest
 * single win in the harvest and why it is not in `src/shared/addy.ts`.
 */

/** Message numbers. From the draft's IANA-style registry; the ones this agent
 *  implements and the ones it deliberately refuses are both listed, because a
 *  reader's first question is which is which. */
export const AGENT = {
  // Generic replies.
  FAILURE: 5,
  SUCCESS: 6,

  // What a client sends, and what this agent answers.
  REQUEST_IDENTITIES: 11,
  IDENTITIES_ANSWER: 12,
  SIGN_REQUEST: 13,
  SIGN_RESPONSE: 14,

  // Key management. REFUSED, every one of them, and not because they are hard.
  // An agent that accepts ADD_IDENTITY is a second key store beside the vault,
  // holding material the vault never saw, surviving no restart and appearing in
  // no backup. The vault is the store; this is a window onto it.
  ADD_IDENTITY: 17,
  REMOVE_IDENTITY: 18,
  REMOVE_ALL_IDENTITIES: 19,
  ADD_ID_CONSTRAINED: 25,
  ADD_SMARTCARD_KEY: 20,
  REMOVE_SMARTCARD_KEY: 21,
  ADD_SMARTCARD_KEY_CONSTRAINED: 26,

  // Locking. Also refused: the vault's own lock is the lock, and a second one
  // that disagreed with it would be a second thing to explain and a second
  // thing to get wrong.
  LOCK: 22,
  UNLOCK: 23,

  EXTENSION: 27,
  EXTENSION_FAILURE: 28
} as const

/** Signature request flags. RSA keys sign SHA-1 by default, which no modern
 *  server accepts; a client asks for better with these. */
export const SIGN_FLAGS = {
  RSA_SHA2_256: 0x02,
  RSA_SHA2_512: 0x04
} as const

/**
 * Extensions this agent understands.
 *
 * `session-bind@openssh.com` is the one that matters and the reason agent
 * forwarding stopped being reckless: the client tells the agent the session
 * identifier and host key of the connection it is about to authenticate, so
 * the agent can refuse to sign for a hop it was not asked about. Without it,
 * forwarding an agent to a host means anyone root on that host can use every
 * key in it, for anything, silently.
 */
export const EXTENSION = {
  SESSION_BIND: 'session-bind@openssh.com',
  RESTRICT_DESTINATION: 'restrict-destination-v00@openssh.com',
  /** OpenSSH's own probe for which extensions exist. */
  QUERY: 'query'
} as const

/** How long an approval lasts. */
export type ApprovalScope =
  /** One signature, then ask again. */
  | 'once'
  /** Every signature with this key until the window passes. */
  | 'window'
  /** Every signature with this key until the vault locks or the app exits. */
  | 'session'

/**
 * What the user is asked, and what they answered.
 *
 * TWO SETTINGS, NOT ONE, which is the prerequisite the plan flags. "How long
 * does an approval last" and "what happens when it runs out" are different
 * questions with different right answers: an approval that expires might
 * reasonably re-ask, or might reasonably start refusing outright for the rest
 * of the session, and a single "timeout" field forces one of those on someone
 * who wanted the other.
 */
export interface SshAgentSettings {
  /** Whether the agent listens at all. Off until the user turns it on: a
   *  socket that signs is not something to start by default. */
  enabled: boolean
  /** Default scope offered in the prompt. The user can always choose another. */
  defaultScope: ApprovalScope
  /** Minutes a `window` approval lasts. */
  windowMinutes: number
  /** When an approval expires: ask again, or refuse for the rest of the
   *  session. The second is for somebody who wants a key usable for one task
   *  and then inert without having to remember to revoke it. */
  onExpiry: 'ask-again' | 'refuse'
  /** Refuse to sign when the vault is `secured` rather than `open`.
   *
   *  The capability axis the plan calls for, and the honest framing of it: a
   *  background sweep resolving a credential is the app doing what it was
   *  told, while a signature is something ELSE asking the app to authenticate
   *  as the user. Somebody who wants the agent inert the moment they walk away
   *  from the keyboard sets this; somebody running long unattended jobs does
   *  not. */
  requireOpenVault: boolean
}

export const DEFAULT_SSH_AGENT_SETTINGS: SshAgentSettings = {
  enabled: false,
  // `once` by default and deliberately the most annoying option. Somebody who
  // finds it annoying will turn it down having understood what they traded;
  // somebody who never notices it was permissive has not.
  defaultScope: 'once',
  windowMinutes: 15,
  onExpiry: 'ask-again',
  requireOpenVault: false
}

/** One key the agent can offer, as the UI and the prompt see it. */
export interface AgentIdentity {
  /** The vault entry this key came from. */
  entryId: string
  /** The entry's name, which is what the approval prompt shows. A prompt that
   *  said only "an SSH key" would be a prompt nobody could answer. */
  name: string
  /** OpenSSH public-key blob, base64. This is the identity on the wire. */
  publicKeyBase64: string
  /** `ssh-ed25519`, `ssh-rsa`, ... */
  keyType: string
  /** SHA256:… as `ssh-keygen -l` prints it, so a user can compare it against
   *  what they see elsewhere rather than taking our word for which key it is. */
  fingerprint: string
  /** Present when the key could not be loaded, e.g. a passphrase the entry's
   *  secret slot does not match. Offered in the list with the reason rather
   *  than silently dropped: a key that vanishes without explanation is a
   *  support ticket. */
  problem?: string
}

/**
 * The server a forwarded request came through, when PMF Ops made that
 * connection. `id` is the server's host-key identity (`host:port`, or a cloud
 * instance id), which is what a remembered rule is bound to; `label` is only
 * for showing.
 */
export interface AgentVia {
  id: string
  label: string
}

/**
 * An "Always" answer: this key, to this destination, from this origin.
 *
 * Never "this key, anywhere". A rule names the destination's host key, and for
 * a forwarded request the server it was forwarded through, so it covers the
 * one path the user was looking at when they chose it and nothing else. A
 * request from any other server, or to any other host, is asked about as
 * before.
 */
export interface AgentRule {
  id: string
  entryId: string
  keyName: string
  keyFingerprint: string
  /** The destination's host key, `SHA256:…`. Always present: a rule for an
   *  unknown destination would be a rule for every destination. */
  destination: string
  destinationName?: string
  /** True when the request arrived over a forwarded agent. */
  forwarded: boolean
  /** The server it was forwarded through. Absent for this computer. */
  via?: AgentVia
  decision: 'allow' | 'refuse'
  createdAt: number
  lastUsedAt?: number
}

/** A remembered approval that ends: for a while, or until the vault locks. */
export interface AgentGrant {
  entryId: string
  keyName: string
  scope: ApprovalScope
  /** Epoch ms, absent for one that lasts until the vault locks. */
  until?: number
  /** The window ran out and this key is refused until the vault locks. */
  refusing?: boolean
}

/** What a rule is matched on. Two requests that agree on all of it are the
 *  same path, as far as "Always" is concerned. */
export function agentRuleKey(r: {
  entryId: string
  keyFingerprint: string
  destination: string
  forwarded: boolean
  via?: { id: string }
}): string {
  return [r.entryId, r.keyFingerprint, r.destination, r.forwarded ? 'fwd' : 'local', r.via?.id ?? ''].join('\n')
}

/**
 * Published host keys of the big git hosts, so a prompt can say "github.com"
 * rather than only a fingerprint. A fingerprint is a hash of the key, so an
 * entry here can only ever name the host whose key it is.
 */
export const WELL_KNOWN_HOST_KEYS: Readonly<Record<string, string>> = {
  'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU': 'github.com',
  'SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM': 'github.com',
  'SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s': 'github.com',
  'SHA256:eUXGGm1YGsMAS7vkcx6JOJdOGHPem5gQp4taiCfCLB8': 'gitlab.com',
  'SHA256:HbW3g8zUjNSksFbqTiUWPWg2Bq1x8xdGUrliXFzSnUw': 'gitlab.com',
  'SHA256:ROQFvPThGrW4RuWLoL9tq9I9zJ42fK4XywyRtbOz/EQ': 'gitlab.com',
  'SHA256:ybgmFkzwOSotHTHLJgHO0QN8L0xErw6vd0VhFA9m3SM': 'bitbucket.org',
  'SHA256:FC73VB6C4OQLSCrjEayhMp9UMxS97caD/Yyi2bhW/J0': 'bitbucket.org',
  'SHA256:46OSHA1Rmj8E8ERTC6xkNcmGOw9oFxYr0WF6zWW8l1E': 'bitbucket.org'
}

/** A pending approval, as the renderer sees it. */
export interface AgentApprovalRequest {
  id: string
  identity: AgentIdentity
  /** The server a forwarded request came through, when PMF Ops knows it. */
  via?: AgentVia
  /** A name for the destination's host key, when one is known. */
  destinationName?: string
  /** Whether "Always allow" can be offered: only when the destination is
   *  known and, for a forwarded request, so is the server it came through. */
  canAlwaysAllow: boolean
  /** What the client said it is authenticating to, from `session-bind`. Absent
   *  when the client did not bind -- which is itself worth showing, because it
   *  means the agent cannot tell where the signature is going. */
  destination?: {
    hostKeyFingerprint: string
    /** True when this is a forwarded agent connection rather than the first
     *  hop, which is the case where a signature is most likely not to be the
     *  user's own doing. */
    forwarded: boolean
  }
  requestedAt: number
}

/** `always` turns the answer into a rule for this key, destination and
 *  origin; see AgentRule. */
export type AgentDecision =
  | { allow: true; scope: ApprovalScope; always?: boolean }
  | { allow: false; always?: boolean }

/** Where the agent is listening, for the UI to show and for the user to copy
 *  into their shell. */
export interface AgentStatus {
  running: boolean
  /** The value for `SSH_AUTH_SOCK`, or the pipe name on Windows. */
  path?: string
  identities: number
  error?: string
}
