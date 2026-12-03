import { describe, expect, it, vi } from 'vitest'
import type { HttpRequestSpec, HttpResult } from '../src/shared/httpClient'
import { hoppscotchAnswer, hoppscotchUrl, validHoppscotchOp } from '../src/shared/hoppscotchApi'

vi.mock('../src/main/services/ssh', () => ({ acquire: vi.fn(), release: vi.fn() }))
const { hoppscotchCall } = await import('../src/main/services/hoppscotchApi')

const answer = (status: number, body: string): HttpResult =>
  ({ ok: true, status, statusText: '', headers: {}, body: new TextEncoder().encode(body).buffer, durationMs: 1, truncated: false }) as HttpResult

describe('hoppscotchUrl', () => {
  const op = { kind: 'collection' as const, id: 'clx1' }
  it('defaults to the cloud and keeps a self-hosted path', () => {
    expect(hoppscotchUrl('', op)).toBe('https://api.hoppscotch.io/v1/access-tokens/collection/clx1')
    expect(hoppscotchUrl('https://hopp.example.com/backend/', op)).toBe('https://hopp.example.com/backend/v1/access-tokens/collection/clx1')
  })
  it('refuses anything but plain http(s) without credentials', () => {
    expect(hoppscotchUrl('file:///etc/passwd', op)).toBeNull()
    expect(hoppscotchUrl('https://user:pw@hopp.example.com', op)).toBeNull()
    expect(hoppscotchUrl('https://hopp.example.com?x=1', op)).toBeNull()
    expect(hoppscotchUrl('not a url', op)).toBeNull()
  })
  it('validates ops', () => {
    expect(validHoppscotchOp({ kind: 'environment', id: ' e1 ' })).toEqual({ kind: 'environment', id: 'e1' })
    expect(validHoppscotchOp({ kind: 'collection', id: '../x' })).toBeNull()
    expect(validHoppscotchOp({ kind: 'user', id: 'x' })).toBeNull()
  })
})

describe('hoppscotchAnswer', () => {
  it('maps Hoppscotch reasons', () => {
    expect(hoppscotchAnswer(401, '{"reason":"TOKEN_EXPIRED"}')).toMatchObject({ ok: false, code: 'expired' })
    expect(hoppscotchAnswer(400, '{"reason":"TOKEN_INVALID"}')).toMatchObject({ ok: false, code: 'unauthorized' })
    expect(hoppscotchAnswer(400, '{"reason":"INVALID_ID","message":"no"}')).toMatchObject({ ok: false, code: 'not-found', detail: 'no' })
    expect(hoppscotchAnswer(500, 'oops')).toMatchObject({ ok: false, code: 'http', status: 500 })
    expect(hoppscotchAnswer(200, '{"id":"x"}')).toEqual({ ok: true, text: '{"id":"x"}' })
  })
})

describe('hoppscotchCall', () => {
  it('sends the vault token as a bearer to the named server only', async () => {
    const request = vi.fn(async (_spec: HttpRequestSpec) => answer(200, '{"title":"T","folders":[],"requests":[]}'))
    const r = await hoppscotchCall('e1', 'https://hopp.example.com', { kind: 'collection', id: 'c1' }, { request, readKey: () => 'pat_123' })
    expect(r.ok).toBe(true)
    const spec = request.mock.calls[0][0]
    expect(spec.url).toBe('https://hopp.example.com/v1/access-tokens/collection/c1')
    expect(spec.headers.Authorization).toBe('Bearer pat_123')
    expect(spec.maxRedirects).toBe(0)
    expect(JSON.stringify(r)).not.toContain('pat_123')
  })
  it('refuses a bad server before reading the token', async () => {
    const readKey = vi.fn(() => 'k')
    expect(await hoppscotchCall('e1', 'ftp://x', { kind: 'collection', id: 'c1' }, { readKey })).toEqual({ ok: false, code: 'bad-server' })
    expect(readKey).not.toHaveBeenCalled()
  })
})
