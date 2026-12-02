import { describe, it, expect } from 'vitest'
import { driftHistory, driftHistoryFrom } from '../src/main/services/driftHistory'
import { describeFleetDrift, describeServerDrift, type DriftHistoryRead } from '../src/main/services/mcpServer'
import type { HistoryEvent, HistoryFact, EventFilter } from '../src/main/services/history'
import type { DriftWatch } from '../src/shared/drift'

// The drift tools compare each server with its OWN earlier reads. The probe
// stores per file a read status and two hashes as facts, and the history store
// records a `fact-changed` event whenever one of them moves. These tests build
// that shape by hand.

const DAY = 86_400_000
const NOW = 1_800_000_000_000

const fact = (key: string, value: string, firstSeen: number, lastSeen = NOW - 60_000): HistoryFact => ({
  key,
  value,
  firstSeen,
  lastSeen
})

let id = 0
const changed = (key: string, from: string, to: string, ts: number, flaps?: number): HistoryEvent => ({
  ts,
  kind: 'fact-changed',
  hostId: 'srv',
  payload: { key, from, to, ...(flaps ? { flaps } : {}) },
  cursor: { ts, id: ++id }
})

const WATCHES = [
  { id: 'sshd-config', path: '/etc/ssh/sshd_config' },
  { id: 'nginx', path: '/etc/nginx/nginx.conf' },
  { id: 'sudoers', path: '/etc/sudoers' }
] as unknown as DriftWatch[]

describe('driftHistoryFrom', () => {
  it('reports a content change from the normalised hash, with when it happened', () => {
    const h = driftHistoryFrom(
      [
        fact('drift:sshd-config:status', 'ok', NOW - 30 * DAY),
        fact('drift:sshd-config:hash', 'b', NOW - 2 * DAY),
        fact('drift:sshd-config:normalised', 'nb', NOW - 2 * DAY)
      ],
      [changed('drift:sshd-config:normalised', 'na', 'nb', NOW - 2 * DAY)],
      WATCHES
    )
    expect(h?.files).toHaveLength(1)
    expect(h?.files[0]).toMatchObject({
      watchId: 'sshd-config',
      path: '/etc/ssh/sshd_config',
      status: 'ok',
      contentSince: NOW - 2 * DAY,
      changes: [{ at: NOW - 2 * DAY, what: 'content', count: 1 }]
    })
  })

  it('does not count a raw-hash change the watch rules ignore', () => {
    const h = driftHistoryFrom(
      [fact('drift:nginx:status', 'ok', NOW - 30 * DAY), fact('drift:nginx:normalised', 'n', NOW - 30 * DAY)],
      [changed('drift:nginx:hash', 'a', 'b', NOW - DAY)],
      WATCHES
    )
    expect(h?.files[0].changes).toEqual([])
  })

  it('reports a file that disappeared as a status change, and keeps the flap count', () => {
    const h = driftHistoryFrom(
      [fact('drift:nginx:status', 'absent', NOW - DAY)],
      [changed('drift:nginx:status', 'ok', 'absent', NOW - DAY, 3)],
      WATCHES
    )
    expect(h?.files[0]).toMatchObject({
      status: 'absent',
      changes: [{ what: { from: 'ok', to: 'absent' }, count: 3 }]
    })
    expect(h?.files[0].contentSince).toBeUndefined()
  })

  it('ignores events for files that are no longer watched, and other facts entirely', () => {
    const h = driftHistoryFrom(
      [fact('drift:sshd-config:status', 'ok', NOW - DAY), fact('svc:nginx.service', 'active', NOW - DAY)],
      [changed('drift:gone:normalised', 'a', 'b', NOW - DAY), changed('svc:nginx.service', 'active', 'failed', NOW)],
      WATCHES
    )
    expect(h?.files.map((f) => f.watchId)).toEqual(['sshd-config'])
    expect(h?.files[0].changes).toEqual([])
  })

  it('returns null for a host whose files were never read', () => {
    expect(driftHistoryFrom([fact('svc:x', 'active', NOW)], [], WATCHES)).toBeNull()
  })

  it('splits a key on its last colon, so a watch id may contain one', () => {
    const h = driftHistoryFrom([fact('drift:custom:a:status', 'ok', NOW - DAY)], [], [])
    expect(h?.files[0].watchId).toBe('custom:a')
  })
})

describe('driftHistory', () => {
  it('pages past unrelated events to find the drift ones', () => {
    // 4,500 service flaps in front of one drift change: more than one page.
    const noise = Array.from({ length: 4_500 }, (_, i) => changed(`svc:u${i}`, 'active', 'failed', NOW - i))
    const all = [...noise, changed('drift:sshd-config:normalised', 'a', 'b', NOW - 5 * DAY)]
    const store = {
      readFacts: () => [fact('drift:sshd-config:status', 'ok', NOW - 30 * DAY), fact('drift:sshd-config:normalised', 'b', NOW - 5 * DAY)],
      readEvents: (f: EventFilter = {}) => {
        const after = f.cursor ? all.findIndex((e) => e.cursor.id === f.cursor!.id) + 1 : 0
        return all.slice(after, after + (f.limit ?? 500))
      }
    }
    const h = driftHistory(store, 'srv', NOW - 7 * DAY, WATCHES)
    expect(h?.files[0].changes).toHaveLength(1)
  })

  it('reads no events at all for a host with no drift facts', () => {
    let reads = 0
    const store = {
      readFacts: () => [fact('svc:x', 'active', NOW)],
      readEvents: () => {
        reads++
        return []
      }
    }
    expect(driftHistory(store, 'srv', NOW - DAY)).toBeNull()
    expect(reads).toBe(0)
  })
})

const read = (files: NonNullable<DriftHistoryRead['history']>['files'], error?: string): DriftHistoryRead => ({
  recording: true,
  history: { lastRead: NOW - 60_000, files },
  error
})

describe('describeServerDrift', () => {
  it('separates changed, unchanged, absent and unreadable files', () => {
    const out = describeServerDrift(
      'web-1',
      read([
        { watchId: 'sshd-config', path: '/etc/ssh/sshd_config', status: 'ok', statusSince: NOW - 30 * DAY, lastRead: NOW, contentSince: NOW - 2 * DAY, changes: [{ at: NOW - 2 * DAY, what: 'content', count: 1 }] },
        { watchId: 'nginx', path: '/etc/nginx/nginx.conf', status: 'ok', statusSince: NOW - 30 * DAY, lastRead: NOW, contentSince: NOW - 30 * DAY, changes: [] },
        { watchId: 'docker', status: 'absent', statusSince: NOW - 30 * DAY, lastRead: NOW, changes: [] },
        { watchId: 'sudoers', path: '/etc/sudoers', status: 'denied', statusSince: NOW - 30 * DAY, lastRead: NOW, changes: [] }
      ]),
      7,
      NOW
    )
    expect(out).toContain('1 of 4 watched file(s) on web-1 changed in the last 7 day(s)')
    expect(out).toContain("this server's own earlier reads")
    expect(out).toMatch(/\/etc\/ssh\/sshd_config: content changed 2 days ago/)
    expect(out).toContain('Unchanged: /etc/nginx/nginx.conf')
    expect(out).toContain('Not present: docker')
    expect(out).toContain('Not compared, could not be read: /etc/sudoers (denied)')
  })

  it('never calls a host with no reads unchanged', () => {
    const out = describeServerDrift('web-1', { recording: true, history: null, error: 'timed out' }, 7, NOW)
    expect(out).toContain('never been read')
    expect(out).toContain('timed out')
    expect(out).toContain('not the same as unchanged')
  })

  it('says when there is no history to compare with at all', () => {
    expect(describeServerDrift('web-1', { recording: false, history: null }, 7, NOW)).toContain('keeps no history')
  })

  it('notes a file first read inside the window', () => {
    const out = describeServerDrift(
      'web-1',
      read([{ watchId: 'nginx', path: '/etc/nginx/nginx.conf', status: 'ok', statusSince: NOW - DAY, lastRead: NOW, contentSince: NOW - DAY, changes: [] }]),
      7,
      NOW
    )
    expect(out).toContain('/etc/nginx/nginx.conf (first read 24 hours ago)')
  })
})

describe('describeFleetDrift', () => {
  it('lists changed servers, and always names the ones never read', () => {
    const out = describeFleetDrift(
      [
        { name: 'web-1', read: read([{ watchId: 'nginx', path: '/etc/nginx/nginx.conf', status: 'ok', statusSince: 0, lastRead: NOW, changes: [{ at: NOW - DAY, what: 'content', count: 1 }] }]) },
        { name: 'web-2', read: read([{ watchId: 'nginx', status: 'ok', statusSince: 0, lastRead: NOW, changes: [] }]) },
        { name: 'web-3', read: { recording: true, history: null } }
      ],
      7,
      true,
      NOW
    )
    expect(out).toContain('1 of 3 server(s) had watched files change in the last 7 day(s)')
    expect(out).toContain('web-1: 1 of 1 watched file(s) changed')
    expect(out).toContain('never had their files read, so nothing was compared: web-3')
    expect(out).not.toContain('web-2')
  })

  it('lists the unchanged servers when asked', () => {
    const out = describeFleetDrift(
      [{ name: 'web-2', read: read([{ watchId: 'nginx', status: 'ok', statusSince: 0, lastRead: NOW, changes: [] }]) }],
      7,
      false,
      NOW
    )
    expect(out).toContain('No server had watched files change')
    expect(out).toContain('1 server(s) had no changes: web-2')
  })
})
