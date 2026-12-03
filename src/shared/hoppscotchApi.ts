/**
 * Hoppscotch's read API for team workspaces, as pure functions.
 *
 * Hoppscotch has one documented way for another program to read collections:
 * the personal access token its CLI uses, which reads a TEAM workspace's
 * collection or environment by id (`GET /v1/access-tokens/collection/:id`,
 * `.../environment/:id`, `Authorization: Bearer <token>`). Personal
 * collections are not reachable that way, so the import dialog says so and
 * offers Hoppscotch's own export instead.
 *
 * The call is made in main (`services/hoppscotchApi.ts`), which reads the
 * token from the vault; the renderer names an entry, a server and an id.
 */

export const HOPPSCOTCH_CLOUD_API = 'https://api.hoppscotch.io'

export interface HoppscotchOp {
  kind: 'collection' | 'environment'
  id: string
}

const ID = /^[A-Za-z0-9_-]{1,100}$/

export type HoppscotchErrorCode =
  | 'bad-request'
  | 'bad-server'
  | 'no-key'
  | 'vault-locked'
  | 'unauthorized'
  | 'expired'
  | 'not-found'
  | 'too-large'
  | 'network'
  | 'http'

export type HoppscotchAnswer = { ok: true; text: string } | { ok: false; code: HoppscotchErrorCode; status?: number; detail?: string }

export function validHoppscotchOp(op: unknown): HoppscotchOp | null {
  if (typeof op !== 'object' || op === null) return null
  const o = op as Record<string, unknown>
  if ((o.kind !== 'collection' && o.kind !== 'environment') || typeof o.id !== 'string' || !ID.test(o.id.trim())) return null
  return { kind: o.kind, id: o.id.trim() }
}

/**
 * The URL for an op on a Hoppscotch backend: the cloud's, or a self-hosted
 * one's (which can sit under a path, e.g. `https://hopp.example.com/backend`).
 * Null for anything but a plain http(s) URL without credentials.
 */
export function hoppscotchUrl(server: string, op: HoppscotchOp): string | null {
  let url: URL
  try {
    url = new URL((server.trim() || HOPPSCOTCH_CLOUD_API).replace(/\/+$/, ''))
  } catch {
    return null
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) {
    return null
  }
  const base = `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  return `${base}/v1/access-tokens/${op.kind}/${encodeURIComponent(op.id)}`
}

/** Hoppscotch's answer, shaped for the renderer. */
export function hoppscotchAnswer(status: number, text: string): HoppscotchAnswer {
  let reason = ''
  let message = ''
  try {
    const raw = JSON.parse(text) as Record<string, unknown>
    if (raw && typeof raw === 'object') {
      reason = typeof raw.reason === 'string' ? raw.reason : ''
      message = typeof raw.message === 'string' ? raw.message.slice(0, 300) : ''
    }
  } catch {
    /* not JSON: judged by status alone */
  }
  if (reason === 'TOKEN_EXPIRED') return { ok: false, code: 'expired', status }
  if (reason === 'TOKEN_INVALID' || status === 401 || status === 403) return { ok: false, code: 'unauthorized', status }
  if (reason === 'INVALID_ID' || status === 404) return { ok: false, code: 'not-found', status, ...(message ? { detail: message } : {}) }
  if (status < 200 || status >= 300) return { ok: false, code: 'http', status, ...(message ? { detail: message } : {}) }
  return { ok: true, text }
}
