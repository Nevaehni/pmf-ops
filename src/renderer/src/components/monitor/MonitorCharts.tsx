import { useEffect, useMemo, useRef, useState } from 'react'
import { ChartLine, Download, Pencil, Plus, Trash2 } from 'lucide-react'
import { useApp } from '../../store/app'
import { useT } from '../../lib/i18n'
import { bytes, clsx } from '../../lib/format'
import { toast } from '../../store/toast'
import { openSettings } from '../../store/nav'
import type { MessageKey } from '../../../../shared/i18n'
import type { Server } from '../../types'
import {
  CHART_METRICS,
  CHART_METRIC_UNIT,
  CHART_RANGES,
  MAX_CHART_SERVERS,
  gapThreshold,
  type ChartData,
  type ChartMetric,
  type ChartRange,
  type MonitorChart,
  type MonitorChartsBridge
} from '../../../../shared/monitorCharts'
import './monitorCharts.css'
import { confirmAction } from '../../store/confirm'

// Charts a person builds on the Monitoring overview: some servers, one metric,
// one range, drawn from the history PMF Ops already keeps. And the CSV export
// of that same history. See shared/monitorCharts.ts.

type SavedChart = MonitorChart & { workspaceId: string }

function bridge(): Partial<MonitorChartsBridge> | undefined {
  return (window.pmfOps as unknown as { monitorCharts?: Partial<MonitorChartsBridge> } | undefined)?.monitorCharts
}

export const METRIC_KEY: Record<ChartMetric, MessageKey> = {
  cpu: 'monitor.charts.metric.cpu',
  memPct: 'monitor.charts.metric.memPct',
  diskPct: 'monitor.charts.metric.diskPct',
  inodePct: 'monitor.charts.metric.inodePct',
  netRx: 'monitor.charts.metric.netRx',
  netTx: 'monitor.charts.metric.netTx'
}

const RANGE_KEY: Record<ChartRange, MessageKey> = {
  '1h': 'monitor.charts.range.1h',
  '24h': 'monitor.charts.range.24h',
  '7d': 'monitor.charts.range.7d',
  '30d': 'monitor.charts.range.30d',
  '90d': 'monitor.charts.range.90d'
}

const SHORT_KEY: Record<ChartRange, MessageKey> = {
  '1h': 'monitor.charts.short.1h',
  '24h': 'monitor.charts.short.24h',
  '7d': 'monitor.charts.short.7d',
  '30d': 'monitor.charts.short.30d',
  '90d': 'monitor.charts.short.90d'
}

/** How often a chart reads again. A 90-day line does not move in a minute. */
const REFRESH_MS: Record<ChartRange, number> = {
  '1h': 60_000,
  '24h': 120_000,
  '7d': 600_000,
  '30d': 1_800_000,
  '90d': 1_800_000
}

export function formatValue(metric: ChartMetric, v: number): string {
  return CHART_METRIC_UNIT[metric] === 'pct' ? `${v.toFixed(v < 10 ? 1 : 0)}%` : `${bytes(v)}/s`
}

/** An axis label: whole numbers, so the scale reads 0%, 35%, 70%. */
function axisLabel(metric: ChartMetric, v: number): string {
  return CHART_METRIC_UNIT[metric] === 'pct' ? `${Math.round(v)}%` : `${bytes(v)}/s`
}

/** A round top for the y axis: percentages stop at 100, rates round up to 1, 2 or 5 × 10ⁿ. */
export function axisMax(metric: ChartMetric, dataMax: number): number {
  if (CHART_METRIC_UNIT[metric] === 'pct') {
    if (dataMax <= 0) return 100
    return Math.min(100, Math.max(10, Math.ceil(dataMax / 10) * 10))
  }
  if (dataMax <= 0) return 1024
  const p = Math.pow(10, Math.floor(Math.log10(dataMax)))
  for (const m of [1, 2, 5, 10]) if (dataMax <= m * p) return m * p
  return 10 * p
}

function timeLabel(ts: number, range: ChartRange): string {
  const d = new Date(ts)
  return range === '1h' || range === '24h'
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function MonitorCharts({ servers }: { servers: Server[] }): React.JSX.Element | null {
  const t = useT()
  const ws = useApp((s) => s.activeWorkspaceId)
  const all = useApp((s) => s.settings.monitorCharts)
  const setSettings = useApp((s) => s.setSettings)
  const charts = useMemo(() => (all ?? []).filter((c) => c.workspaceId === ws), [all, ws])
  const [editing, setEditing] = useState<SavedChart | null>(null)
  const [exporting, setExporting] = useState(false)
  const available = !!bridge()?.series
  const sampling = useApp((s) => s.settings.fleetSamplingEnabled)

  const save = (c: SavedChart): void => {
    const list = all ?? []
    setSettings({
      monitorCharts: list.some((x) => x.id === c.id) ? list.map((x) => (x.id === c.id ? c : x)) : [...list, c]
    })
    setEditing(null)
  }
  const remove = async (id: string, name: string): Promise<void> => {
    const ok = await confirmAction({
      title: t('common.confirmDelete.title', { name: name || t('monitor.charts.untitled') }),
      confirmLabel: t('common.delete')
    })
    if (ok) setSettings({ monitorCharts: (all ?? []).filter((x) => x.id !== id) })
  }
  const startNew = (): void =>
    setEditing({
      id: `chart-${crypto.randomUUID()}`,
      workspaceId: ws ?? '',
      title: '',
      metric: 'cpu',
      range: '24h',
      serverIds: servers.slice(0, Math.min(3, MAX_CHART_SERVERS)).map((s) => s.id)
    })

  if (!available || servers.length === 0) return null

  return (
    <section className="mc-section" aria-labelledby="mc-title">
      <div className="mc-head">
        <h2 id="mc-title" className="mc-title">
          <ChartLine size={15} /> {t('monitor.charts.title')}
        </h2>
        <span className="grow" />
        <button className="btn sm ghost" onClick={() => setExporting((v) => !v)} aria-expanded={exporting}>
          <Download size={13} /> {t('monitor.charts.export')}
        </button>
        <button className="btn sm" onClick={startNew}>
          <Plus size={13} /> {t('monitor.charts.add')}
        </button>
      </div>

      {/* Said here rather than left for an empty chart to imply: the sampler
          that writes history ships off, and nothing else writes it. */}
      {!sampling && (
        <div className="panel-note mc-sampling">
          <span className="grow">{t('monitor.charts.samplingOff')}</span>
          <button className="btn sm" onClick={() => openSettings('monitoring')}>
            {t('monitor.charts.samplingOn')}
          </button>
        </div>
      )}

      {exporting && <ExportPanel servers={servers} onClose={() => setExporting(false)} />}

      {editing && !charts.some((c) => c.id === editing.id) && (
        <ChartEditor chart={editing} servers={servers} onSave={save} onCancel={() => setEditing(null)} />
      )}

      {charts.length === 0 && !editing && <div className="mc-empty faint">{t('monitor.charts.empty')}</div>}

      <div className="mc-grid">
        {charts.map((c) =>
          editing?.id === c.id ? (
            <ChartEditor key={c.id} chart={editing} servers={servers} onSave={save} onCancel={() => setEditing(null)} />
          ) : (
            <ChartCard
              key={c.id}
              chart={c}
              servers={servers}
              onEdit={() => setEditing(c)}
              onRemove={() => void remove(c.id, c.title)}
              onRange={(range) => save({ ...c, range })}
            />
          )
        )}
      </div>
    </section>
  )
}

function ChartEditor({
  chart,
  servers,
  onSave,
  onCancel
}: {
  chart: SavedChart
  servers: Server[]
  onSave: (c: SavedChart) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useT()
  const [draft, setDraft] = useState(chart)
  const picked = new Set(draft.serverIds)
  const toggle = (id: string): void =>
    setDraft((d) => ({
      ...d,
      serverIds: picked.has(id) ? d.serverIds.filter((x) => x !== id) : [...d.serverIds, id].slice(0, MAX_CHART_SERVERS)
    }))
  return (
    <div className="mc-card mc-editor">
      <label className="mc-field">
        <span>{t('monitor.charts.name')}</span>
        <input
          className="input"
          value={draft.title}
          placeholder={t(METRIC_KEY[draft.metric])}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        />
      </label>
      <label className="mc-field">
        <span>{t('monitor.charts.metric')}</span>
        <select
          className="input"
          value={draft.metric}
          onChange={(e) => setDraft({ ...draft, metric: e.target.value as ChartMetric })}
        >
          {CHART_METRICS.map((m) => (
            <option key={m} value={m}>
              {t(METRIC_KEY[m])}
            </option>
          ))}
        </select>
      </label>
      <div className="mc-field">
        <span>{t('monitor.charts.range')}</span>
        <RangePicker value={draft.range} onChange={(range) => setDraft({ ...draft, range })} />
      </div>
      <fieldset className="mc-field mc-servers">
        <legend>{t('monitor.charts.servers', { max: MAX_CHART_SERVERS })}</legend>
        {servers.map((s) => (
          <label key={s.id} className="mc-check">
            <input
              type="checkbox"
              checked={picked.has(s.id)}
              disabled={!picked.has(s.id) && picked.size >= MAX_CHART_SERVERS}
              onChange={() => toggle(s.id)}
            />
            {s.name}
          </label>
        ))}
      </fieldset>
      <div className="mc-actions">
        <button className="btn sm ghost" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button className="btn sm primary" disabled={draft.serverIds.length === 0} onClick={() => onSave(draft)}>
          {t('common.save')}
        </button>
      </div>
    </div>
  )
}

function RangePicker({ value, onChange }: { value: ChartRange; onChange: (r: ChartRange) => void }): React.JSX.Element {
  const t = useT()
  return (
    <div className="segment mc-range" role="group" aria-label={t('monitor.charts.range')}>
      {CHART_RANGES.map((r) => (
        <button
          key={r}
          className={clsx('seg-btn', value === r && 'active')}
          aria-pressed={value === r}
          aria-label={t(RANGE_KEY[r])}
          title={t(RANGE_KEY[r])}
          onClick={() => onChange(r)}
        >
          {t(SHORT_KEY[r])}
        </button>
      ))}
    </div>
  )
}

const W = 600
const H = 160

function ChartCard({
  chart,
  servers,
  onEdit,
  onRemove,
  onRange
}: {
  chart: SavedChart
  servers: Server[]
  onEdit: () => void
  onRemove: () => void
  onRange: (r: ChartRange) => void
}): React.JSX.Element {
  const t = useT()
  const [data, setData] = useState<ChartData | null | undefined>(undefined)
  const [hover, setHover] = useState<number | null>(null)
  const plot = useRef<HTMLDivElement>(null)
  const key = `${chart.metric}|${chart.range}|${chart.serverIds.join(',')}`

  useEffect(() => {
    let live = true
    const read = (): void => {
      void bridge()
        ?.series?.(chart.serverIds, chart.metric, chart.range)
        .then((d) => live && setData(d))
        .catch(() => live && setData(null))
    }
    read()
    const timer = setInterval(read, REFRESH_MS[chart.range])
    return () => {
      live = false
      clearInterval(timer)
    }
    // `key` stands for the three fields read above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const name = (id: string): string => servers.find((s) => s.id === id)?.name ?? t('monitor.charts.gone')
  // Colour follows each server's place in this chart's own list, which keeps
  // the order the servers were picked in and is never re-sorted by value.
  const colour = (i: number): string => `var(--series-${(i % MAX_CHART_SERVERS) + 1})`

  const drawn = useMemo(() => {
    if (!data) return null
    const max = axisMax(chart.metric, Math.max(0, ...data.lines.flatMap((l) => l.points.map((p) => p.v))))
    const x = (ts: number): number => ((ts - data.from) / (data.to - data.from)) * W
    const y = (v: number): number => H - (Math.min(v, max) / max) * H
    const gap = gapThreshold(data.from, data.to)
    const paths = data.lines.map((l) => {
      let d = ''
      l.points.forEach((p, i) => {
        const jump = i === 0 || p.ts - l.points[i - 1].ts > gap
        d += `${jump ? 'M' : 'L'}${x(p.ts).toFixed(1)},${y(p.v).toFixed(1)}`
      })
      return d
    })
    const empty = data.lines.every((l) => l.points.length === 0)
    return { max, x, paths, empty }
  }, [data, chart.metric])

  // The nearest point of each line to the pointer, for the tooltip.
  const hovered = useMemo(() => {
    if (hover === null || !data || !drawn) return null
    const ts = data.from + (hover / W) * (data.to - data.from)
    const rows = data.lines
      .map((l, i) => {
        let best: { ts: number; v: number; max: number } | null = null
        for (const p of l.points) if (!best || Math.abs(p.ts - ts) < Math.abs(best.ts - ts)) best = p
        return best && Math.abs(best.ts - ts) <= gapThreshold(data.from, data.to) ? { i, serverId: l.serverId, p: best } : null
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
    return rows.length > 0 ? { ts, rows } : null
  }, [hover, data, drawn])

  const title = chart.title.trim() || t(METRIC_KEY[chart.metric])
  const onMove = (e: React.MouseEvent): void => {
    const r = plot.current?.getBoundingClientRect()
    if (!r || r.width === 0) return
    setHover(Math.max(0, Math.min(W, ((e.clientX - r.left) / r.width) * W)))
  }

  return (
    <div className="mc-card">
      <div className="mc-card-head">
        <span className="mc-card-title" title={title}>
          {title}
        </span>
        <span className="grow" />
        <button className="icon-btn" title={t('monitor.charts.edit')} aria-label={t('monitor.charts.edit')} onClick={onEdit}>
          <Pencil size={13} />
        </button>
        <button
          className="icon-btn"
          title={t('monitor.charts.remove')}
          aria-label={t('monitor.charts.remove')}
          onClick={onRemove}
        >
          <Trash2 size={13} />
        </button>
      </div>
      <RangePicker value={chart.range} onChange={onRange} />

      {data === undefined && <div className="mc-note faint">{t('monitor.charts.loading')}</div>}
      {data === null && <div className="mc-note faint">{t('monitor.charts.noHistory')}</div>}
      {data && drawn && (
        <>
          <div className="mc-plot-wrap">
            <div className="mc-yaxis faint" aria-hidden="true">
              <span>{axisLabel(chart.metric, drawn.max)}</span>
              <span>{axisLabel(chart.metric, drawn.max / 2)}</span>
              <span>{axisLabel(chart.metric, 0)}</span>
            </div>
            <div
              ref={plot}
              className="mc-plot"
              onMouseMove={onMove}
              onMouseLeave={() => setHover(null)}
            >
              <svg
                role="img"
                aria-label={t('monitor.charts.aria', { title, range: t(RANGE_KEY[chart.range]) })}
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
              >
                {[0, 0.5, 1].map((f) => (
                  <line key={f} className="mc-grid-line" x1={0} x2={W} y1={H * f} y2={H * f} />
                ))}
                {drawn.paths.map((d, i) => (
                  <path key={i} d={d} fill="none" stroke={colour(i)} strokeWidth={2} vectorEffect="non-scaling-stroke" />
                ))}
                {hover !== null && hovered && (
                  <line className="mc-cross" x1={hover} x2={hover} y1={0} y2={H} vectorEffect="non-scaling-stroke" />
                )}
              </svg>
              {drawn.empty && <div className="mc-plot-empty faint">{t('monitor.charts.noData')}</div>}
              {hover !== null && hovered && (
                <div
                  className={clsx('mc-tip', hover > W / 2 && 'left')}
                  style={{ left: `${(hover / W) * 100}%` }}
                >
                  <div className="faint">{new Date(hovered.ts).toLocaleString()}</div>
                  {hovered.rows.map((r) => (
                    <div key={r.serverId} className="mc-tip-row">
                      <span className="mc-swatch" style={{ background: colour(r.i) }} />
                      <span className="grow">{name(r.serverId)}</span>
                      <b>{formatValue(chart.metric, r.p.v)}</b>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="mc-xaxis faint" aria-hidden="true">
            <span>{timeLabel(data.from, chart.range)}</span>
            <span>{t('monitor.charts.now')}</span>
          </div>
          {data.lines.length > 1 && (
            <div className="mc-legend">
              {data.lines.map((l, i) => (
                <span key={l.serverId} className="mc-legend-item">
                  <span className="mc-swatch" style={{ background: colour(i) }} />
                  {name(l.serverId)}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function ExportPanel({ servers, onClose }: { servers: Server[]; onClose: () => void }): React.JSX.Element {
  const t = useT()
  const [range, setRange] = useState<ChartRange>('7d')
  const [metrics, setMetrics] = useState<ChartMetric[]>([...CHART_METRICS])
  const [busy, setBusy] = useState(false)
  const run = async (): Promise<void> => {
    const exportCsv = bridge()?.exportCsv
    if (!exportCsv) return
    setBusy(true)
    try {
      const r = await exportCsv(
        servers.map((s) => ({ id: s.id, name: s.name })),
        metrics,
        range
      )
      if (r.error) toast(t('monitor.charts.exportFailed', { error: r.error }), 'error')
      else if (r.saved) {
        toast(t('monitor.charts.exported', { count: r.rows }), 'ok')
        onClose()
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mc-card mc-export">
      <div className="faint">{t('monitor.charts.exportNote', { count: servers.length })}</div>
      <div className="mc-field">
        <span>{t('monitor.charts.range')}</span>
        <RangePicker value={range} onChange={setRange} />
      </div>
      <fieldset className="mc-field mc-servers">
        <legend>{t('monitor.charts.exportMetrics')}</legend>
        {CHART_METRICS.map((m) => (
          <label key={m} className="mc-check">
            <input
              type="checkbox"
              checked={metrics.includes(m)}
              onChange={() => setMetrics((ms) => (ms.includes(m) ? ms.filter((x) => x !== m) : [...ms, m]))}
            />
            {t(METRIC_KEY[m])}
          </label>
        ))}
      </fieldset>
      <div className="mc-actions">
        <button className="btn sm ghost" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button className="btn sm primary" disabled={busy || metrics.length === 0} onClick={() => void run()}>
          <Download size={13} /> {t('monitor.charts.exportCsv')}
        </button>
      </div>
    </div>
  )
}
