// Charts a person builds on the Monitoring page, and the CSV export of the same
// history.
//
// Both read the history store's samples, and both follow its rule: named reads,
// no query surface. A chart asks for one metric of up to MAX_CHART_SERVERS
// servers over one of a fixed set of ranges, and what crosses IPC is a line
// already bucketed to CHART_POINTS points, not the thousands of samples behind
// it. The export never crosses IPC at all: main writes the file.

export const CHART_METRICS = ['cpu', 'memPct', 'diskPct', 'inodePct', 'netRx', 'netTx'] as const
export type ChartMetric = (typeof CHART_METRICS)[number]

/** How a metric's values read. `rate` series are stored as cumulative byte
 *  counters and charted as bytes per second between consecutive samples. */
export const CHART_METRIC_UNIT: Record<ChartMetric, 'pct' | 'rate'> = {
  cpu: 'pct',
  memPct: 'pct',
  diskPct: 'pct',
  inodePct: 'pct',
  netRx: 'rate',
  netTx: 'rate'
}

export const CHART_RANGES = ['1h', '24h', '7d', '30d', '90d'] as const
export type ChartRange = (typeof CHART_RANGES)[number]

const HOUR = 3_600_000
export const CHART_RANGE_MS: Record<ChartRange, number> = {
  '1h': HOUR,
  '24h': 24 * HOUR,
  '7d': 7 * 24 * HOUR,
  '30d': 30 * 24 * HOUR,
  // The store keeps hourly roll-ups for 90 days and nothing older.
  '90d': 90 * 24 * HOUR
}

/** Lines on one chart. Eight is the categorical palette; a ninth would need a
 *  colour that is not in it. */
export const MAX_CHART_SERVERS = 8
/** Points per line: about one per two pixels of a wide card. */
export const CHART_POINTS = 240

export interface MonitorChart {
  id: string
  /** Shown above the chart. Empty means the metric's own name. */
  title: string
  metric: ChartMetric
  range: ChartRange
  serverIds: string[]
}

export interface ChartPoint {
  ts: number
  /** Mean of the samples in the bucket. */
  v: number
  /** Highest sample in the bucket, so a short spike is not averaged away. */
  max: number
}

export interface ChartLine {
  serverId: string
  points: ChartPoint[]
}

export interface ChartData {
  from: number
  to: number
  lines: ChartLine[]
}

/** A raw sample as the history store returns it. */
export interface RawPoint {
  ts: number
  v: number
  max?: number
}

export function isChartMetric(v: unknown): v is ChartMetric {
  return typeof v === 'string' && (CHART_METRICS as readonly string[]).includes(v)
}

export function isChartRange(v: unknown): v is ChartRange {
  return typeof v === 'string' && (CHART_RANGES as readonly string[]).includes(v)
}

/**
 * A cumulative counter as a rate per second. A step down is a counter reset
 * (a reboot, an interface that came back), not negative traffic, so it is
 * dropped rather than drawn.
 */
export function toRate(points: readonly RawPoint[]): RawPoint[] {
  const out: RawPoint[] = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const dt = (b.ts - a.ts) / 1000
    const dv = b.v - a.v
    if (dt <= 0 || dv < 0) continue
    out.push({ ts: b.ts, v: dv / dt })
  }
  return out
}

/**
 * Samples into at most `buckets` evenly spaced points between `from` and `to`.
 * Each point is the mean of its bucket, placed at the mean of its timestamps,
 * with the highest value kept beside it. Empty buckets produce no point, so a
 * gap in collection stays a gap rather than being drawn across.
 */
export function bucketPoints(
  points: readonly RawPoint[],
  from: number,
  to: number,
  buckets = CHART_POINTS
): ChartPoint[] {
  if (to <= from || buckets < 1) return []
  const width = (to - from) / buckets
  const acc: { n: number; sum: number; tsSum: number; max: number }[] = []
  for (const p of points) {
    if (p.ts < from || p.ts > to || !Number.isFinite(p.v)) continue
    const i = Math.min(buckets - 1, Math.floor((p.ts - from) / width))
    const b = (acc[i] ??= { n: 0, sum: 0, tsSum: 0, max: -Infinity })
    b.n++
    b.sum += p.v
    b.tsSum += p.ts
    b.max = Math.max(b.max, p.max ?? p.v)
  }
  const out: ChartPoint[] = []
  for (const b of acc) {
    if (!b) continue
    out.push({ ts: Math.round(b.tsSum / b.n), v: b.sum / b.n, max: b.max })
  }
  return out
}

/**
 * Where the line breaks. Two neighbouring points further apart than this have
 * nothing measured between them, and a line drawn across would claim there was.
 */
export function gapThreshold(from: number, to: number): number {
  return Math.max(((to - from) / CHART_POINTS) * 3, 10 * 60_000)
}

/** One CSV row of the export. */
export interface CsvRow {
  server: string
  metric: string
  ts: number
  value: number
  resolution: string
  min?: number
  max?: number
  samples?: number
}

export const CSV_HEADER = ['server', 'metric', 'time_utc', 'value', 'resolution', 'min', 'max', 'samples']

/**
 * One CSV field. Quoted when it holds a separator, a quote or a line break, and
 * a leading `=`, `+`, `-`, `@` or tab is defused with an apostrophe so a server
 * named like a formula is text in a spreadsheet, not a formula it runs.
 */
export function csvField(v: string | number | undefined): string {
  if (v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : ''
  let s = v
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function csvLine(row: CsvRow): string {
  return [
    csvField(row.server),
    csvField(row.metric),
    new Date(row.ts).toISOString(),
    csvField(row.value),
    csvField(row.resolution),
    csvField(row.min),
    csvField(row.max),
    csvField(row.samples)
  ].join(',')
}

/** What the preload exposes. Two named reads, and no third: see the top of this file. */
export interface MonitorChartsBridge {
  /** One metric of up to MAX_CHART_SERVERS servers, bucketed for drawing. */
  series(serverIds: string[], metric: ChartMetric, range: ChartRange): Promise<ChartData | null>
  /** Every stored sample of these metrics for these servers over the range,
   *  written by main to a CSV file the person picks. */
  exportCsv(
    servers: { id: string; name: string }[],
    metrics: ChartMetric[],
    range: ChartRange
  ): Promise<{ saved: boolean; rows: number; error?: string }>
}

/** The column name a metric is exported under, with its unit. */
export const CSV_METRIC_NAME: Record<ChartMetric, string> = {
  cpu: 'cpu_pct',
  memPct: 'memory_pct',
  diskPct: 'disk_pct',
  inodePct: 'inodes_pct',
  netRx: 'net_in_bytes_per_s',
  netTx: 'net_out_bytes_per_s'
}
