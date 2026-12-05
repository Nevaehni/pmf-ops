import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CHART_POINTS,
  CHART_RANGE_MS,
  MAX_CHART_SERVERS,
  bucketPoints,
  csvField,
  toRate
} from '../src/shared/monitorCharts'
import { chartData, exportRows, parseExportRequest, writeExport } from '../src/main/services/monitorCharts'
import type { SeriesPoint } from '../src/main/services/history'

/**
 * Charts on the Monitoring overview, and the CSV export of the same history.
 * Both read the history store by name: a metric and a range from fixed lists,
 * never a query, and a chart gets a bucketed line rather than every sample.
 */

const NOW = 1_800_000_000_000
const store = (series: Record<string, Record<string, SeriesPoint[]>>) => ({
  readSeries: (host: string, metric: string, from: number, to: number) =>
    (series[host]?.[metric] ?? []).filter((p) => p.ts >= from && p.ts <= to)
})
const pts = (vals: number[], step = 60_000, start = NOW - vals.length * step): SeriesPoint[] =>
  vals.map((v, i) => ({ ts: start + (i + 1) * step, v, res: 'full' as const }))

describe('bucketing', () => {
  it('never returns more points than buckets, and keeps the peak beside the mean', () => {
    const from = NOW - CHART_RANGE_MS['24h']
    const many = Array.from({ length: 5000 }, (_, i) => ({ ts: from + i * 17_000, v: i % 100 === 0 ? 100 : 10 }))
    const out = bucketPoints(many, from, NOW)
    expect(out.length).toBeLessThanOrEqual(CHART_POINTS)
    expect(Math.max(...out.map((p) => p.max))).toBe(100)
    expect(Math.max(...out.map((p) => p.v))).toBeLessThan(100)
  })

  it('leaves an empty stretch empty rather than inventing points', () => {
    const out = bucketPoints([{ ts: NOW - 3_500_000, v: 1 }, { ts: NOW - 100_000, v: 2 }], NOW - 3_600_000, NOW, 10)
    expect(out).toHaveLength(2)
  })
})

describe('network counters', () => {
  it('become bytes per second, and a counter reset is dropped, not drawn as negative traffic', () => {
    const r = toRate([
      { ts: 0, v: 1000 },
      { ts: 10_000, v: 11_000 },
      { ts: 20_000, v: 50 },
      { ts: 30_000, v: 1050 }
    ])
    expect(r.map((p) => p.v)).toEqual([1000, 100])
  })
})

describe('a chart request', () => {
  const s = store({ a: { cpu: pts([10, 20, 30]) }, b: { cpu: pts([5]) } })

  it('answers one metric for the servers named', () => {
    const d = chartData(s, ['a', 'b'], 'cpu', '1h', NOW)
    expect(d?.lines.map((l) => l.serverId)).toEqual(['a', 'b'])
    expect(d?.lines[0].points.map((p) => p.v)).toEqual([10, 20, 30])
  })

  it('refuses a metric or a range that is not on the list, and caps the servers', () => {
    expect(chartData(s, ['a'], 'dbBytes', '1h', NOW)).toBeNull()
    expect(chartData(s, ['a'], 'cpu', '1y', NOW)).toBeNull()
    expect(chartData(s, 'a', 'cpu', '1h', NOW)).toBeNull()
    expect(chartData(null, ['a'], 'cpu', '1h', NOW)).toBeNull()
    const ids = Array.from({ length: 20 }, (_, i) => `s${i}`)
    expect(chartData(s, ids, 'cpu', '1h', NOW)?.lines).toHaveLength(MAX_CHART_SERVERS)
  })
})

describe('the CSV export', () => {
  it('defuses a cell a spreadsheet would run as a formula, and quotes what needs quoting', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvField('-1+1')).toBe("'-1+1")
    expect(csvField('web,1')).toBe('"web,1"')
    expect(csvField('web-1')).toBe('web-1')
  })

  it('cleans the request and refuses one with nothing to export', () => {
    expect(parseExportRequest([{ id: 'a', name: 'web' }, { id: 'a' }, 7], ['cpu', 'nope'], '7d')).toEqual({
      servers: [{ id: 'a', name: 'web' }],
      metrics: ['cpu'],
      range: '7d'
    })
    expect(parseExportRequest([], ['cpu'], '7d')).toBeNull()
    expect(parseExportRequest([{ id: 'a' }], [], '7d')).toBeNull()
  })

  it('writes every stored sample with the server’s name and the metric’s unit', async () => {
    const hourly: SeriesPoint = { ts: NOW - 8 * 86_400_000, v: 42, res: 'hourly', min: 30, max: 60, n: 30 }
    const s = store({ a: { cpu: [hourly, ...pts([10, 20])], netRx: pts([0, 6000, 12_000]) } })
    const req = parseExportRequest([{ id: 'a', name: 'web-1' }], ['cpu', 'netRx'], '30d')!
    expect([...exportRows(s, req, NOW)]).toHaveLength(5)
    const file = join(mkdtempSync(join(tmpdir(), 'mc-')), 'out.csv')
    expect(await writeExport(s, req, file, NOW)).toBe(5)
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    expect(lines[0]).toBe('server,metric,time_utc,value,resolution,min,max,samples')
    expect(lines[1]).toMatch(/^web-1,cpu_pct,\d{4}-.*Z,42,hourly_mean,30,60,30$/)
    expect(lines.at(-1)).toMatch(/^web-1,net_in_bytes_per_s,.*,100,sample,,,$/)
  })
})
