import { httpRequest } from './httpClient'
import { isVaultLockedError, resolveVaultField } from './credentialResolver'
import type { HttpRequestSpec, HttpResult } from '../../shared/httpClient'
import {
  POSTMAN_API_ORIGIN,
  postmanAnswer,
  postmanPath,
  validPostmanOp,
  type PostmanAnswer
} from '../../shared/postmanApi'

/**
 * Reads from the Postman API for the HTTP client's import dialog.
 *
 * The renderer names a vault entry and an op; this reads the key from that
 * entry, here and at the moment of use, and sends it to Postman's API origin
 * and nowhere else. The host is a constant, every call is a GET, redirects
 * are not followed, and the key never comes back to the renderer.
 */

export interface PostmanDeps {
  request?: (spec: HttpRequestSpec) => Promise<HttpResult>
  readKey?: (vaultEntryId: string) => string | null
}

const ENTRY_ID = /^[A-Za-z0-9_-]{1,64}$/

const defaultRequest = (spec: HttpRequestSpec): Promise<HttpResult> =>
  // Always direct: there is no SSH target to prepare.
  httpRequest(spec, { prepare: (target) => target })

const defaultReadKey = (vaultEntryId: string): string | null =>
  resolveVaultField({ vaultEntryId, slot: 'password' })

export async function postmanCall(vaultEntryId: unknown, rawOp: unknown, deps: PostmanDeps = {}): Promise<PostmanAnswer> {
  const op = validPostmanOp(rawOp)
  if (!op || typeof vaultEntryId !== 'string' || !ENTRY_ID.test(vaultEntryId)) return { ok: false, code: 'bad-request' }
  let key: string | null
  try {
    key = (deps.readKey ?? defaultReadKey)(vaultEntryId)
  } catch (e) {
    if (isVaultLockedError(e)) return { ok: false, code: 'vault-locked' }
    throw e
  }
  if (!key) return { ok: false, code: 'no-key' }
  const result = await (deps.request ?? defaultRequest)({
    url: `${POSTMAN_API_ORIGIN}${postmanPath(op)}`,
    method: 'GET',
    headers: { 'X-Api-Key': key.trim(), Accept: 'application/json' },
    via: { kind: 'direct' },
    maxRedirects: 0
  })
  if (!result.ok) return { ok: false, code: 'network', detail: result.error }
  if (result.truncated) return { ok: false, code: 'too-large' }
  return postmanAnswer(op, result.status, Buffer.from(result.body).toString('utf8'))
}
