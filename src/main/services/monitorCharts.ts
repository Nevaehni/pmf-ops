import { createWriteStream } from 'node:fs'
import type { HistoryStore, SeriesPoint } from './history'
import {
  CHART_METRIC_UNIT,
  CHART_RANGE_MS,
  CSV_HEADER,
  CSV_METRIC_NAME,
  MAX_CHART_SERVERS,
  bucketPoints,
  csvLine,
  isChartMetric,
  isChartRange,
  toRate,
  type ChartData,
  type ChartMetric,
  type ChartRange,
  type CsvRow
} from '../../shared/monitorCharts'

// The two reads behind Monitoring's Charts section. Named, like every other
// read of the history store: a caller names a metric and a range from fixed
// lists, never a query. See shared/monitorCharts.ts.

type SeriesReader = Pick<HistoryStore, 'readSeries'>

/** The samples of one metric for one server, as values a person reads: a
 *  network counter becomes bytes per second. */
function readValues(store: SeriesReader, serverId: string, metric: ChartMetric, from: number, to: number): SeriesPoint[] {
  const raw = store.readSeries(serverId, metric, from, to)
  if (CHART_METRIC_UNIT[metric] !== 'rate') return raw
  // The sample before `from` is not read, so the first rate starts one sample in.
  return toRate(raw).map((p) => ({ ts: p.ts, v: p.v, res: 'full' as const }))
}

/** One chart's lines, or null when the request is not one this surface answers. */
export function chartData(
  store: SeriesReader | null,
  serverIds: unknown,
  metric: unknown,
  range: unknown,
  now = Date.now()
): ChartData | null {
  if (!store || !isChartMetric(metric) || !isChartRange(range) || !Array.isArray(serverIds)) return null
  const ids = [...new Set(serverIds.filter((s): s is string => typeof s === 'string' && s !== ''))].slice(
    0,
    MAX_CHART_SERVERS
  )
  const to = now
  const from = now - CHART_RANGE_MS[range]
  return {
    from,
    to,
    lines: ids.map((serverId) => ({
      serverId,
      points: bucketPoints(readValues(store, serverId, metric, from, to), from, to)
    }))
  }
}

/** The CSV export can name at most this many servers in one file. */
export const EXPORT_MAX_SERVERS = 500

export interface ExportRequest {
  servers: { id: string; name: string }[]
  metrics: ChartMetric[]
  range: ChartRange
}

/** The request, cleaned, or null when nothing in it is exportable. */
export function parseExportRequest(servers: unknown, metrics: unknown, range: unknown): ExportRequest | null {
  if (!Array.isArray(servers) || !Array.isArray(metrics) || !isChartRange(range)) return null
  const seen = new Set<string>()
  const list: { id: string; name: string }[] = []
  for (const s of servers) {
    const o = s as { id?: unknown; name?: unknown } | null
    if (!o || typeof o.id !== 'string' || o.id === '' || seen.has(o.id)) continue
    seen.add(o.id)
    list.push({ id: o.id, name: typeof o.name === 'string' ? o.name.slice(0, 200) : o.id })
    if (list.length >= EXPORT_MAX_SERVERS) break
  }
  const ms = [...new Set(metrics.filter(isChartMetric))]
  return list.length > 0 && ms.length > 0 ? { servers: list, metrics: ms, range } : null
}

/** Every row of the export, one server and one metric at a time, so a large
 *  export is never held in memory whole. */
export function* exportRows(store: SeriesReader, req: ExportRequest, now = Date.now()): Generator<CsvRow> {
  const from = now - CHART_RANGE_MS[req.range]
  for (const s of req.servers) {
    for (const m of req.metrics) {
      for (const p of readValues(store, s.id, m, from, now)) {
        yield {
          server: s.name,
          metric: CSV_METRIC_NAME[m],
          ts: p.ts,
          value: p.v,
          resolution: p.res === 'hourly' ? 'hourly_mean' : 'sample',
          min: p.min,
          max: p.max,
          samples: p.n
        }
      }
    }
  }
}

/** Writes the export to `path`, and says how many rows it wrote. */
export async function writeExport(
  store: SeriesReader,
  req: ExportRequest,
  path: string,
  now = Date.now()
): Promise<number> {
  const out = createWriteStream(path, { encoding: 'utf8' })
  const done = new Promise<void>((resolve, reject) => {
    out.on('finish', resolve)
    out.on('error', reject)
  })
  let rows = 0
  const write = async (line: string): Promise<void> => {
    // Raced with `done`, so a write error ends the wait instead of a drain
    // that will never come.
    if (!out.write(line + '\n')) await Promise.race([new Promise<void>((r) => out.once('drain', r)), done])
  }
  try {
    await write(CSV_HEADER.join(','))
    for (const row of exportRows(store, req, now)) {
      await write(csvLine(row))
      rows++
    }
  } finally {
    out.end()
  }
  await done
  return rows
}
