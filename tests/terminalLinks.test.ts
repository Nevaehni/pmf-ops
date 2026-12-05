import { describe, expect, it } from 'vitest'
import { findPathLinks, findPortLinks, portLinkFromUrl, resolveRemotePath, tunnelTarget } from '../src/shared/terminalLinks'

describe('ports on the server', () => {
  it('finds a loopback address with a port, with or without a scheme', () => {
    const line = '  ➜  Local:   http://localhost:5173/app/ and 127.0.0.1:8080, also https://0.0.0.0:8443.'
    expect(findPortLinks(line).map(({ host, port, path, scheme }) => ({ host, port, path, scheme }))).toEqual([
      { host: 'localhost', port: 5173, path: '/app/', scheme: 'http' },
      { host: '127.0.0.1', port: 8080, path: '', scheme: 'http' },
      { host: '0.0.0.0', port: 8443, path: '', scheme: 'https' }
    ])
  })

  it('gives the exact columns, so the link covers the address and not the full stop', () => {
    const line = 'Listening on localhost:3000.'
    const [l] = findPortLinks(line)
    expect(line.slice(l.start, l.end)).toBe('localhost:3000')
  })

  it('ignores ports out of range, other hosts, and names that only end in localhost', () => {
    expect(findPortLinks('localhost:99999 example.com:80 mylocalhost:3000 10.0.0.5:22')).toEqual([])
  })

  it('reads IPv6 loopback', () => {
    expect(findPortLinks('http://[::1]:9000/x')[0]).toMatchObject({ host: '[::1]', port: 9000, path: '/x' })
  })

  it('takes a URL the link handler already found only when the whole of it is a loopback address', () => {
    expect(portLinkFromUrl('http://localhost:3000/a?b=1')).toMatchObject({ port: 3000, path: '/a?b=1' })
    expect(portLinkFromUrl('https://example.com/?next=http://localhost:3000')).toBeNull()
  })

  it('connects to the loopback for an address that means every interface', () => {
    expect(tunnelTarget('0.0.0.0')).toBe('127.0.0.1')
    expect(tunnelTarget('[::]')).toBe('::1')
    expect(tunnelTarget('localhost')).toBe('localhost')
  })
})

describe('paths on the server', () => {
  it('finds absolute, home and relative paths, with a line number when one follows', () => {
    const line = 'error in /etc/nginx/nginx.conf:42 see ~/logs/app.log and ../src/main.ts:7:3, not ./x or /'
    expect(findPathLinks(line).map(({ path, line: n }) => ({ path, n }))).toEqual([
      { path: '/etc/nginx/nginx.conf', n: 42 },
      { path: '~/logs/app.log', n: undefined },
      { path: '../src/main.ts', n: 7 }
    ])
  })

  it('leaves the path inside a URL to the URL', () => {
    expect(findPathLinks('https://example.com/a/b')).toEqual([])
  })

  it('resolves a relative path against the shell directory, and refuses to guess without one', () => {
    expect(resolveRemotePath('../src/x.ts', '/srv/app/bin', undefined)).toBe('/srv/app/src/x.ts')
    expect(resolveRemotePath('~/a', undefined, '/home/ops')).toBe('/home/ops/a')
    expect(resolveRemotePath('./a/b', undefined, '/home/ops')).toBeNull()
    expect(resolveRemotePath('/var/log/../log/syslog', undefined, undefined)).toBe('/var/log/syslog')
  })
})
