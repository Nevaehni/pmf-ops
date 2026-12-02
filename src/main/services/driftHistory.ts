import type { HistoryEvent, HistoryFact, HistoryStore } from './history'
import { DRIFT_FACT_PREFIX } from './drift'
import type { DriftWatch } from '../../shared/drift'

// Each server's watched files, compared with that server's own earlier reads.
//
// The drift probe stores no file content: per watched file it writes a read
// status and two hashes as facts (see driftToFacts), and the history store
// records an event whenever a fact's value changes. That event log IS the
// baseline. "Did sshd_config change on this box this week" is a question about
// one host's own past, so it needs no other host to compare against, which is
// what keeps it apart from the server-against-server comparison the Drift panel
// makes.
//
// The probe's own reading cannot answer it. Its `status` says whether the file
// could be READ (`ok`, `denied`, `absent`), not whether it changed, and the
// tools that once used it reported every readable file as matching.

export interface DriftChange {
  at: number
  /** `content` when the normalised hash moved; otherwise the read status did. */
  what: 'content' | { from: string; to: string }
  /** Changes the store folded into this one event (a flapping file). */
  count: number
}

export interface DriftFileHistory {
  watchId: string
  /** The watched path, when the watch is still configured. */
  path?: string
  /** The latest read status: ok, absent, denied, partial, no-tool, unsupported, unknown. */
  status: string
  /** When the latest status was first seen. */
  statusSince: number
  /** When the file was last read at all. */
  lastRead: number
  /** When the current content was first seen. Readable files only. */
  contentSince?: number
  /** Changes inside the window, newest first. */
  changes: DriftChange[]
}

export interface DriftHistory {
  /** The newest read across the files. */
  lastRead: number
  files: DriftFileHistory[]
}

/** `drift:<watch>:<field>`. Split on the LAST colon: a watch id may contain one. */
function parseKey(key: string): { watchId: string; field: string } | null {
  if (!key.startsWith(DRIFT_FACT_PREFIX)) return null
  const rest = key.slice(DRIFT_FACT_PREFIX.length)
  const at = rest.lastIndexOf(':')
  if (at <= 0) return null
  return { watchId: rest.slice(0, at), field: rest.slice(at + 1) }
}

/**
 * Pure, so it can be tested with plain arrays.
 *
 * `facts` is everything stored for the host; `changed` the host's
 * `fact-changed` events inside the window, newest first.
 */
export function driftHistoryFrom(
  facts: HistoryFact[],
  changed: HistoryEvent[],
  watches: DriftWatch[] = []
): DriftHistory | null {
  const files = new Map<string, DriftFileHistory>()
  const contentSince = new Map<string, number>()
  for (const f of facts) {
    const k = parseKey(f.key)
    if (!k) continue
    if (k.field === 'normalised') contentSince.set(k.watchId, f.firstSeen)
    if (k.field !== 'status') continue
    files.set(k.watchId, {
      watchId: k.watchId,
      path: watches.find((w) => w.id === k.watchId)?.path,
      status: f.value,
      statusSince: f.firstSeen,
      lastRead: f.lastSeen,
      changes: []
    })
  }
  // A file with no status row is not watched any more (its facts were
  // retired), or was never read. Either way there is nothing to report.
  if (files.size === 0) return null

  for (const [watchId, since] of contentSince) {
    const file = files.get(watchId)
    if (file && file.status === 'ok') file.contentSince = since
  }

  for (const e of changed) {
    const p = e.payload as { key?: unknown; from?: unknown; to?: unknown; flaps?: unknown } | undefined
    if (typeof p?.key !== 'string') continue
    const k = parseKey(p.key)
    if (!k) continue
    const file = files.get(k.watchId)
    if (!file) continue
    const count = typeof p.flaps === 'number' && p.flaps > 0 ? p.flaps : 1
    if (k.field === 'normalised') {
      file.changes.push({ at: e.ts, what: 'content', count })
    } else if (k.field === 'status') {
      file.changes.push({ at: e.ts, what: { from: String(p.from ?? ''), to: String(p.to ?? '') }, count })
    }
    // `hash` alone moving is a change the watch's own rules ignore (whitespace,
    // comments, ordering), and is deliberately not reported.
  }

  const list = [...files.values()].sort((a, b) => (a.path ?? a.watchId).localeCompare(b.path ?? b.watchId))
  for (const f of list) f.changes.sort((a, b) => b.at - a.at)
  return { lastRead: Math.max(...list.map((f) => f.lastRead)), files: list }
}

/** Fact-changed events read per page, and pages at most. The events cover
 *  every fact on the host (units, ports, packages), and the store has no
 *  key filter, so drift rows can sit behind many others. */
const PAGE = 2_000
const MAX_PAGES = 25

export function driftHistory(
  store: Pick<HistoryStore, 'readFacts' | 'readEvents'>,
  serverId: string,
  from: number,
  watches: DriftWatch[] = []
): DriftHistory | null {
  const facts = store.readFacts(serverId)
  if (!facts.some((f) => f.key.startsWith(DRIFT_FACT_PREFIX))) return null
  const changed: HistoryEvent[] = []
  let cursor: HistoryEvent['cursor'] | undefined
  for (let i = 0; i < MAX_PAGES; i++) {
    const rows = store.readEvents({ hostId: serverId, kind: 'fact-changed', from, limit: PAGE, cursor })
    for (const row of rows) {
      const key = (row.payload as { key?: unknown } | undefined)?.key
      if (typeof key === 'string' && key.startsWith(DRIFT_FACT_PREFIX)) changed.push(row)
    }
    if (rows.length < PAGE) break
    cursor = rows[rows.length - 1].cursor
  }
  return driftHistoryFrom(facts, changed, watches)
}
