import { LiveIntervalPicker } from '../common/LiveIntervalPicker'
import { Activity, ChevronDown, ChevronUp, Cpu, HardDrive, MemoryStick, Wifi } from 'lucide-react'
import { useApp } from '../../store/app'
import { METRIC_SLOTS, useServerMetrics } from '../../hooks/useServerMetrics'
import { Sparkline } from '../common/Sparkline'
import { clsx, rate } from '../../lib/format'
import { useT } from '../../lib/i18n'
import type { Server } from '../../types'

// Severity colouring so a struggling host is obvious without reading numbers.
function tone(pct: number): string {
  if (pct >= 90) return 'var(--danger)'
  if (pct >= 75) return 'var(--warn)'
  return 'var(--ok)'
}

// Live host metrics docked under the terminal, so they can be watched while
// working instead of switching away to a separate view.
export function MonitorStrip({
  server,
  visible
}: {
  server: Server
  visible: boolean
}): React.JSX.Element {
  const t = useT()
  const open = useApp((s) => s.settings.showMonitorStrip)
  const setSettings = useApp((s) => s.setSettings)
  // Sampling runs commands over the same SSH connection the shell uses, so it
  // only polls for the tab actually on screen — never hidden tabs or tabs in
  // other workspaces.
  // One host, on screen, because the user opened this strip: it may ask for a
  // fingerprint or a second factor. The fleet grid may not — see the hook.
  const m = useServerMetrics(server, open && visible && server.status !== 'offline', true)

  const toggle = (): void => setSettings({ showMonitorStrip: !open })

  if (!open) {
    return (
      <button className="monitor-strip collapsed" onClick={toggle} title={t('panel.monitorStrip.show')}>
        <Activity size={13} />
        <span>{t('panel.monitorStrip.title')}</span>
        <span className="spacer" />
        <ChevronUp size={14} />
      </button>
    )
  }

  const stat = (
    icon: React.ReactNode,
    label: string,
    pct: number,
    history: number[]
  ): React.JSX.Element => (
    <div className="ms-stat">
      <div className="ms-head">
        {icon}
        <span className="ms-label">{label}</span>
        {/* Nothing measured yet is a dash, not a green 0%. */}
        <span className="ms-value" style={m.loading ? undefined : { color: tone(pct) }}>
          {m.loading ? '–' : `${pct.toFixed(0)}%`}
        </span>
      </div>
      <div className="ms-bar">
        {!m.loading && <span style={{ width: `${Math.min(100, pct)}%`, background: tone(pct) }} />}
      </div>
      <Sparkline data={history} max={100} color={tone(pct)} height={14} slots={METRIC_SLOTS} />
    </div>
  )

  return (
    <div className="monitor-strip">
      <div className="ms-title">
        <Activity size={13} />
        <span>{t('panel.monitorStrip.title')}</span>
        {m.error ? (
          <span className="ms-err">{m.error}</span>
        ) : (
          <span className="faint ms-live" style={{ fontSize: 'var(--fs-xs)' }}>
            {m.loading ? t('panel.monitorStrip.sampling') : t('panel.monitorStrip.liveEvery')}
            {!m.loading && <LiveIntervalPicker compact />}
          </span>
        )}
        <span className="spacer" />
        {m.host && (
          <span className="faint mono" style={{ fontSize: 'var(--fs-xs)' }}>
            {t('panel.monitorStrip.host', { host: m.host.hostname, cores: m.host.cores })}
          </span>
        )}
        <button className="icon-btn xs" onClick={toggle} title={t('panel.monitorStrip.hide')}>
          <ChevronDown size={14} />
        </button>
      </div>

      <div className="ms-grid">
        {stat(<Cpu size={12} className="faint" />, t('panel.monitorStrip.cpu'), m.cpu, m.cpuHistory)}
        {stat(<MemoryStick size={12} className="faint" />, t('panel.monitorStrip.memory'), m.ram, m.ramHistory)}
        {stat(<HardDrive size={12} className="faint" />, t('panel.monitorStrip.disk'), m.disk, m.diskHistory)}
        <div className="ms-stat">
          <div className="ms-head">
            <Wifi size={12} className="faint" />
            <span className="ms-label">{t('panel.monitorStrip.network')}</span>
          </div>
          <div className={clsx('ms-net mono')}>
            {/* A rate needs two readings; the first one alone is not "0 B/s". */}
            <span>↓ {m.rateReady ? rate(m.rx) : '–'}</span>
            <span>↑ {m.rateReady ? rate(m.tx) : '–'}</span>
          </div>
          <Sparkline data={m.rxHistory} color="var(--accent)" height={14} slots={METRIC_SLOTS} />
        </div>
      </div>
    </div>
  )
}
