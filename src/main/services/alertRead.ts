import type { HistoryEvent, EventFilter } from './history'

// Alerts already recorded, read for a caller that can see only some servers.
//
// The history store is machine-wide. Reading the newest N alert rows and then
// dropping the ones for servers the caller cannot see answers "nothing fired"
// whenever the newest N all belong to someone else's servers. So the filter is
// applied while paging, and paging stops only when enough rows matched or the
// store has nothing older inside the window.

export interface AlertRow {
  at: number
  serverId: string
  serverName: string
  kind: string
  event: string
  detail?: string
}

/** Rows read per page, and how many pages one call may read at most. */
const PAGE = 500
const MAX_PAGES = 40

function alertOf(row: HistoryEvent): AlertRow | null {
  const p = row.payload as
    | { serverId?: string; serverName?: string; event?: string; kind?: string; subject?: string }
    | undefined
  if (!p?.serverId || !p.serverName || !p.event || !p.kind) return null
  return {
    at: row.ts,
    serverId: p.serverId,
    serverName: p.serverName,
    kind: String(p.kind),
    event: String(p.event),
    detail: p.subject ? String(p.subject) : undefined
  }
}

export function readAlerts(
  readEvents: (filter: EventFilter) => HistoryEvent[],
  opts: { kind: string; from: number; limit: number; accept: (serverId: string) => boolean; pageSize?: number }
): AlertRow[] {
  const page = opts.pageSize ?? PAGE
  const out: AlertRow[] = []
  let cursor: HistoryEvent['cursor'] | undefined
  for (let i = 0; i < MAX_PAGES && out.length < opts.limit; i++) {
    const rows = readEvents({ kind: opts.kind, from: opts.from, limit: page, cursor })
    for (const row of rows) {
      const alert = alertOf(row)
      if (alert && opts.accept(alert.serverId)) out.push(alert)
      if (out.length >= opts.limit) break
    }
    if (rows.length < page) break
    cursor = rows[rows.length - 1].cursor
  }
  return out
}
