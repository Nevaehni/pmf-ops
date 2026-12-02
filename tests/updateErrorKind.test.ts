import { describe, expect, it } from 'vitest'
import { updateErrorKind } from '../src/shared/updater'

describe('updateErrorKind', () => {
  it('reads a 404 on the releases feed as unreachable releases', () => {
    const raw =
      '404 "method: GET url: https://github.com/example/app/releases.atom\\n\\nPlease double check that your authentication token is correct."'
    expect(updateErrorKind(raw)).toBe('unreachable-releases')
  })

  it('reads DNS and connection failures as offline', () => {
    expect(updateErrorKind('getaddrinfo ENOTFOUND github.com')).toBe('offline')
    expect(updateErrorKind('net::ERR_INTERNET_DISCONNECTED')).toBe('offline')
  })

  it('reads a rate limit as rate limited', () => {
    expect(updateErrorKind('403 API rate limit exceeded for 1.2.3.4')).toBe('rate-limited')
  })

  it('falls back to other', () => {
    expect(updateErrorKind('sha512 checksum mismatch')).toBe('other')
  })
})
