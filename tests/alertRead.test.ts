import { describe, it, expect } from 'vitest'
import { readAlerts } from '../src/main/services/alertRead'
import type { EventFilter, HistoryEvent } from '../src/main/services/history'

// list_alerts read the newest N alert rows machine-wide and then dropped the
// ones for servers the session could not see. With enough alerts on other
// servers, a session's own alerts were never reached and the tool said nothing
// had fired.

let n = 0
const alert = (serverId: string, ts: number): HistoryEvent => ({
  ts,
  kind: 'alert',
  hostId: serverId,
  payload: { serverId, serverName: serverId.toUpperCase(), event: 'disk full', kind: 'disk' },
  cursor: { ts, id: ++n }
})

function storeOf(rows: HistoryEvent[]): { readEvents: (f: EventFilter) => HistoryEvent[]; reads: () => number } {
  let reads = 0
  return {
    reads: () => reads,
    readEvents: (f) => {
      reads++
      const after = f.cursor ? rows.findIndex((r) => r.cursor.id === f.cursor!.id) + 1 : 0
      return rows.slice(after, after + (f.limit ?? 500))
    }
  }
}

describe('readAlerts', () => {
  it("finds a session's alerts behind a page of other servers' alerts", () => {
    const rows = [...Array.from({ length: 1_200 }, (_, i) => alert('other', 10_000 - i)), alert('mine', 1)]
    const s = storeOf(rows)
    const out = readAlerts(s.readEvents, { kind: 'alert', from: 0, limit: 50, accept: (id) => id === 'mine', pageSize: 500 })
    expect(out.map((r) => r.serverId)).toEqual(['mine'])
    expect(s.reads()).toBe(3)
  })

  it('stops reading once it has enough', () => {
    const rows = Array.from({ length: 2_000 }, (_, i) => alert('mine', 10_000 - i))
    const s = storeOf(rows)
    const out = readAlerts(s.readEvents, { kind: 'alert', from: 0, limit: 10, accept: () => true, pageSize: 500 })
    expect(out).toHaveLength(10)
    expect(s.reads()).toBe(1)
  })

  it('skips rows that are not complete alerts', () => {
    const broken: HistoryEvent = { ts: 5, kind: 'alert', hostId: null, payload: { serverId: 'mine' }, cursor: { ts: 5, id: ++n } }
    const s = storeOf([broken, alert('mine', 4)])
    expect(readAlerts(s.readEvents, { kind: 'alert', from: 0, limit: 5, accept: () => true })).toHaveLength(1)
  })
})
