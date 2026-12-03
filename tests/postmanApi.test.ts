import { describe, expect, it, vi } from 'vitest'
import type { HttpRequestSpec, HttpResult } from '../src/shared/httpClient'
import { postmanAnswer, postmanPath, validPostmanOp } from '../src/shared/postmanApi'

vi.mock('../src/main/services/ssh', () => ({ acquire: vi.fn(), release: vi.fn() }))
const { postmanCall } = await import('../src/main/services/postmanApi')
const { VaultLockedError } = await import('../src/main/services/credentialResolver')

const ok = (status: number, body: unknown): HttpResult => {
  const bytes = new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body))
  return {
    ok: true,
    status,
    statusText: '',
    headers: {},
    body: bytes.buffer as ArrayBuffer,
    durationMs: 1,
    truncated: false
  } as HttpResult
}

describe('validPostmanOp', () => {
  it('accepts the six reads and nothing else', () => {
    expect(validPostmanOp({ kind: 'me' })).toEqual({ kind: 'me' })
    expect(validPostmanOp({ kind: 'collections', workspaceId: 'ab-12' })).toEqual({ kind: 'collections', workspaceId: 'ab-12' })
    expect(validPostmanOp({ kind: 'collection', uid: '123-abc' })).toEqual({ kind: 'collection', uid: '123-abc' })
    expect(validPostmanOp({ kind: 'collection', uid: '../me' })).toBeNull()
    expect(validPostmanOp({ kind: 'collections', workspaceId: 'a?b' })).toBeNull()
    expect(validPostmanOp({ kind: 'delete' })).toBeNull()
    expect(validPostmanOp(null)).toBeNull()
  })

  it('builds paths on the API root', () => {
    expect(postmanPath({ kind: 'workspaces' })).toBe('/workspaces')
    expect(postmanPath({ kind: 'environments', workspaceId: 'w1' })).toBe('/environments?workspace=w1')
    expect(postmanPath({ kind: 'environment', uid: 'u-1' })).toBe('/environments/u-1')
  })
})

describe('postmanAnswer', () => {
  it('lists items by uid, sorted by name', () => {
    const a = postmanAnswer({ kind: 'collections' }, 200, JSON.stringify({ collections: [{ id: 'x', uid: '1-b', name: 'Zed' }, { id: 'y', uid: '1-a', name: 'Alpha' }, { uid: 'bad id', name: 'no' }] }))
    expect(a).toEqual({ ok: true, kind: 'collections', items: [{ id: '1-a', name: 'Alpha' }, { id: '1-b', name: 'Zed' }] })
    const w = postmanAnswer({ kind: 'workspaces' }, 200, JSON.stringify({ workspaces: [{ id: 'w1', name: 'Team', type: 'team' }] }))
    expect(w).toEqual({ ok: true, kind: 'workspaces', items: [{ id: 'w1', name: 'Team', type: 'team' }] })
  })

  it('names the failure', () => {
    expect(postmanAnswer({ kind: 'me' }, 401, JSON.stringify({ error: { message: 'Invalid API Key' } }))).toEqual({
      ok: false,
      code: 'unauthorized',
      status: 401,
      detail: 'Invalid API Key'
    })
    expect(postmanAnswer({ kind: 'me' }, 429, '')).toMatchObject({ ok: false, code: 'rate-limited' })
    expect(postmanAnswer({ kind: 'me' }, 200, 'not json')).toMatchObject({ ok: false, code: 'http' })
    expect(postmanAnswer({ kind: 'me' }, 200, JSON.stringify({ user: { username: 'ops' } }))).toEqual({ ok: true, kind: 'me', user: 'ops' })
  })
})

describe('postmanCall', () => {
  it('sends the vault key to the Postman API only, as a GET without redirects', async () => {
    const request = vi.fn(async (_spec: HttpRequestSpec) => ok(200, { collection: { info: { name: 'x' }, item: [] } }))
    const r = await postmanCall('entry-1', { kind: 'collection', uid: '9-abc' }, { request, readKey: () => ' PMAK-123 ' })
    expect(r).toMatchObject({ ok: true, kind: 'collection' })
    const spec = request.mock.calls[0][0]
    expect(spec.url).toBe('https://api.getpostman.com/collections/9-abc')
    expect(spec.method).toBe('GET')
    expect(spec.headers['X-Api-Key']).toBe('PMAK-123')
    expect(spec.maxRedirects).toBe(0)
    expect(spec.via).toEqual({ kind: 'direct' })
    expect(JSON.stringify(r)).not.toContain('PMAK')
  })

  it('refuses a malformed request before reading the key', async () => {
    const readKey = vi.fn(() => 'k')
    expect(await postmanCall('entry-1', { kind: 'collection', uid: 'x/../../evil' }, { readKey })).toEqual({ ok: false, code: 'bad-request' })
    expect(await postmanCall('../x', { kind: 'me' }, { readKey })).toEqual({ ok: false, code: 'bad-request' })
    expect(readKey).not.toHaveBeenCalled()
  })

  it('says when the vault is locked or the entry is empty', async () => {
    const request = vi.fn()
    expect(
      await postmanCall('e1', { kind: 'me' }, {
        request,
        readKey: () => {
          throw new VaultLockedError()
        }
      })
    ).toEqual({ ok: false, code: 'vault-locked' })
    expect(await postmanCall('e1', { kind: 'me' }, { request, readKey: () => null })).toEqual({ ok: false, code: 'no-key' })
    expect(request).not.toHaveBeenCalled()
  })

  it('reports a transport failure and a truncated answer', async () => {
    const fail = vi.fn(async () => ({ ok: false, error: 'getaddrinfo ENOTFOUND' }) as HttpResult)
    expect(await postmanCall('e1', { kind: 'me' }, { request: fail, readKey: () => 'k' })).toMatchObject({ ok: false, code: 'network' })
    const big = vi.fn(async () => ({ ...ok(200, {}), truncated: true }) as HttpResult)
    expect(await postmanCall('e1', { kind: 'me' }, { request: big, readKey: () => 'k' })).toEqual({ ok: false, code: 'too-large' })
  })
})
