/**
 * The few Postman API calls the import dialog makes, as pure functions: which
 * path each one reads, and how each answer is shaped for the renderer.
 *
 * The calls themselves are made in main (`services/postmanApi.ts`), which is
 * the only place the API key is read: the renderer names a vault entry, never
 * a key, and never a host. Every call goes to `api.getpostman.com` with the
 * key in `X-Api-Key`, read-only (GET), and nothing else.
 */

export const POSTMAN_API_ORIGIN = 'https://api.getpostman.com'

export type PostmanOp =
  | { kind: 'me' }
  | { kind: 'workspaces' }
  | { kind: 'collections'; workspaceId?: string }
  | { kind: 'collection'; uid: string }
  | { kind: 'environments'; workspaceId?: string }
  | { kind: 'environment'; uid: string }

export interface PostmanListItem {
  /** The uid for a collection or environment; the id for a workspace. */
  id: string
  name: string
  /** A workspace's type (personal, team, public), when Postman says. */
  type?: string
  updatedAt?: string
}

export type PostmanErrorCode =
  | 'bad-request'
  | 'no-key'
  | 'vault-locked'
  | 'unauthorized'
  | 'not-found'
  | 'rate-limited'
  | 'too-large'
  | 'network'
  | 'http'

export type PostmanAnswer =
  | { ok: true; kind: 'me'; user: string }
  | { ok: true; kind: 'workspaces' | 'collections' | 'environments'; items: PostmanListItem[] }
  | { ok: true; kind: 'collection' | 'environment'; text: string }
  | { ok: false; code: PostmanErrorCode; status?: number; detail?: string }

// Postman ids are UUIDs, and uids `<owner>-<uuid>`.
const ID = /^[A-Za-z0-9-]{1,100}$/

/** A well-formed op from whatever the renderer sent, or null. */
export function validPostmanOp(op: unknown): PostmanOp | null {
  if (typeof op !== 'object' || op === null) return null
  const o = op as Record<string, unknown>
  const id = (k: string): string | undefined => (typeof o[k] === 'string' && ID.test(o[k]) ? o[k] : undefined)
  switch (o.kind) {
    case 'me':
    case 'workspaces':
      return { kind: o.kind }
    case 'collections':
    case 'environments': {
      if (o.workspaceId !== undefined && !id('workspaceId')) return null
      const workspaceId = id('workspaceId')
      return workspaceId ? { kind: o.kind, workspaceId } : { kind: o.kind }
    }
    case 'collection':
    case 'environment': {
      const uid = id('uid')
      return uid ? { kind: o.kind, uid } : null
    }
    default:
      return null
  }
}

/** The path and query an op reads. Ids are validated before this is called. */
export function postmanPath(op: PostmanOp): string {
  switch (op.kind) {
    case 'me':
      return '/me'
    case 'workspaces':
      return '/workspaces'
    case 'collections':
    case 'environments':
      return `/${op.kind}${op.workspaceId ? `?workspace=${encodeURIComponent(op.workspaceId)}` : ''}`
    case 'collection':
      return `/collections/${encodeURIComponent(op.uid)}`
    case 'environment':
      return `/environments/${encodeURIComponent(op.uid)}`
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const s = (v: unknown): string => (typeof v === 'string' ? v : '')

function listOf(raw: unknown, key: string, idKey: 'id' | 'uid'): PostmanListItem[] {
  const list = isObj(raw) && Array.isArray(raw[key]) ? raw[key] : []
  return list
    .filter(isObj)
    .map((x) => ({
      id: s(x[idKey]) || s(x.id),
      name: s(x.name).slice(0, 200),
      ...(s(x.type) ? { type: s(x.type) } : {}),
      ...(s(x.updatedAt) ? { updatedAt: s(x.updatedAt) } : {})
    }))
    .filter((x) => ID.test(x.id))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Postman's own error message, when it sent one. */
function errorDetail(raw: unknown): string | undefined {
  const e = isObj(raw) ? raw.error : undefined
  const msg = isObj(e) ? s(e.message) : ''
  return msg ? msg.slice(0, 300) : undefined
}

/** Shapes Postman's answer to one op. */
export function postmanAnswer(op: PostmanOp, status: number, text: string): PostmanAnswer {
  let raw: unknown
  try {
    raw = text ? JSON.parse(text) : undefined
  } catch {
    raw = undefined
  }
  if (status === 401 || status === 403) return { ok: false, code: 'unauthorized', status, detail: errorDetail(raw) }
  if (status === 404) return { ok: false, code: 'not-found', status, detail: errorDetail(raw) }
  if (status === 429) return { ok: false, code: 'rate-limited', status }
  if (status < 200 || status >= 300 || raw === undefined) return { ok: false, code: 'http', status, detail: errorDetail(raw) }
  switch (op.kind) {
    case 'me': {
      const u = isObj(raw) && isObj(raw.user) ? raw.user : {}
      return { ok: true, kind: 'me', user: s(u.fullName) || s(u.username) || s(u.email) }
    }
    case 'workspaces':
      return { ok: true, kind: 'workspaces', items: listOf(raw, 'workspaces', 'id') }
    case 'collections':
      return { ok: true, kind: 'collections', items: listOf(raw, 'collections', 'uid') }
    case 'environments':
      return { ok: true, kind: 'environments', items: listOf(raw, 'environments', 'uid') }
    case 'collection':
    case 'environment':
      // Handed on as text: the importer reads it exactly as it reads a file.
      return { ok: true, kind: op.kind, text }
  }
}
