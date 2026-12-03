import { httpRequest } from './httpClient'
import { isVaultLockedError, resolveVaultField } from './credentialResolver'
import type { HttpRequestSpec, HttpResult } from '../../shared/httpClient'
import { hoppscotchAnswer, hoppscotchUrl, validHoppscotchOp, type HoppscotchAnswer } from '../../shared/hoppscotchApi'

/**
 * Reads one team-workspace collection or environment from a Hoppscotch
 * backend, with the personal access token held by a vault entry. The token is
 * read here at the moment of use, sent as a bearer token to the server the
 * user named, with a GET and no redirects, and never returned.
 */

export interface HoppscotchDeps {
  request?: (spec: HttpRequestSpec) => Promise<HttpResult>
  readKey?: (vaultEntryId: string) => string | null
}

const ENTRY_ID = /^[A-Za-z0-9_-]{1,64}$/

export async function hoppscotchCall(
  vaultEntryId: unknown,
  server: unknown,
  rawOp: unknown,
  deps: HoppscotchDeps = {}
): Promise<HoppscotchAnswer> {
  const op = validHoppscotchOp(rawOp)
  if (!op || typeof vaultEntryId !== 'string' || !ENTRY_ID.test(vaultEntryId)) return { ok: false, code: 'bad-request' }
  const url = typeof server === 'string' ? hoppscotchUrl(server, op) : null
  if (!url) return { ok: false, code: 'bad-server' }
  let key: string | null
  try {
    key = (deps.readKey ?? ((id) => resolveVaultField({ vaultEntryId: id, slot: 'password' })))(vaultEntryId)
  } catch (e) {
    if (isVaultLockedError(e)) return { ok: false, code: 'vault-locked' }
    throw e
  }
  if (!key) return { ok: false, code: 'no-key' }
  const request = deps.request ?? ((spec: HttpRequestSpec) => httpRequest(spec, { prepare: (target) => target }))
  const result = await request({
    url,
    method: 'GET',
    headers: { Authorization: `Bearer ${key.trim()}`, Accept: 'application/json' },
    via: { kind: 'direct' },
    maxRedirects: 0
  })
  if (!result.ok) return { ok: false, code: 'network', detail: result.error }
  if (result.truncated) return { ok: false, code: 'too-large' }
  return hoppscotchAnswer(result.status, Buffer.from(result.body).toString('utf8'))
}
