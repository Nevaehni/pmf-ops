import { Fragment, useState } from 'react'
import { Activity, Bot, ChevronRight, FileText, Pause, Pencil, Play, Terminal, Trash2 } from 'lucide-react'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import { alertChecksBridge, useAlertChecks } from '../../store/alertChecks'
import { TestResults, intervalLabel } from './AlertRuleEditor'
import type { AlertCheckStatus, AlertCheckTestResult, AlertCheckView } from '../../../../shared/alertChecks'
import type { MessageKey } from '../../../../shared/i18n'

export const STATUS_KEY: Record<AlertCheckStatus, MessageKey> = {
  firing: 'monitor.alertRules.status.firing',
  error: 'monitor.alertRules.status.error',
  ok: 'monitor.alertRules.status.ok',
  pending: 'monitor.alertRules.status.pending',
  paused: 'monitor.alertRules.status.paused',
  review: 'monitor.alertRules.status.review'
}

const TYPE_ICON = {
  metric: <Activity size={13} />,
  log: <FileText size={13} />,
  command: <Terminal size={13} />
}

export function ago(at: number | undefined, now: number, t: ReturnType<typeof useT>): string {
  if (!at) return t('monitor.alertRules.never')
  const mins = Math.floor((now - at) / 60_000)
  if (mins < 1) return t('monitor.alerts.when.justNow')
  if (mins < 60) return t('monitor.alerts.when.minAgo', { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t('monitor.alerts.when.hoursAgo', { n: hours })
  return new Date(at).toLocaleDateString()
}

/**
 * The alert rules, one row each: what state it is in, what it says, and the
 * four things a person does to a rule, in place. Nothing about a rule has to
 * be changed from anywhere else.
 */
export function AlertRulesList({
  checks,
  onEdit,
  onNew
}: {
  checks: AlertCheckView[]
  onEdit: (c: AlertCheckView) => void
  onNew: (preset?: 'metric' | 'log' | 'command') => void
}): React.JSX.Element {
  const t = useT()
  const now = Date.now()
  const [open, setOpen] = useState<string | null>(null)
  const [tests, setTests] = useState<Record<string, AlertCheckTestResult | 'running'>>({})
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const refresh = (): void => void useAlertChecks.getState().refresh()

  const runTest = async (id: string): Promise<void> => {
    const b = alertChecksBridge()
    if (!b?.test) return
    setOpen(id)
    setTests((s) => ({ ...s, [id]: 'running' }))
    const r = await b.test(id)
    setTests((s) => ({ ...s, [id]: r }))
  }

  if (checks.length === 0) {
    return (
      <div className="ar-empty">
        <div className="ar-empty-title">{t('monitor.alertRules.empty.title')}</div>
        <div className="ar-empty-sub">{t('monitor.alertRules.empty.sub')}</div>
        <div className="ar-starters">
          {(['metric', 'log', 'command'] as const).map((k) => (
            <button key={k} className="ar-starter" onClick={() => onNew(k)}>
              <span className="ar-type-title">
                {TYPE_ICON[k]} {t(`monitor.alertRules.starter.${k}` as MessageKey)}
              </span>
              <span className="ar-type-desc">{t(`monitor.alertRules.starter.${k}Desc` as MessageKey)}</span>
            </button>
          ))}
        </div>
      </div>
    )
  }

  return (
    <table className="ar-table">
      <thead>
        <tr>
          <th>{t('monitor.alertRules.col.status')}</th>
          <th>{t('monitor.alertRules.col.rule')}</th>
          <th>{t('monitor.alertRules.col.checked')}</th>
          <th>{t('monitor.alertRules.col.fired')}</th>
          <th className="ar-actions-col" />
        </tr>
      </thead>
      <tbody>
        {checks.map((c) => {
          const expanded = open === c.id
          const test = tests[c.id]
          const firingHosts = c.hosts.filter((h) => h.status === 'firing').length
          return (
            <Fragment key={c.id}>
              <tr className={clsx('ar-row-main', c.status)} data-testid="alert-rule-row">
                <td>
                  <span className={clsx('ar-pill', c.status)}>{t(STATUS_KEY[c.status])}</span>
                  {c.status === 'firing' && c.hosts.length > 1 && (
                    <div className="ar-meta">
                      {t('monitor.alertRules.firingOf', {
                        n: firingHosts,
                        total: c.hosts.length
                      })}
                    </div>
                  )}
                </td>
                <td className="ar-rule-cell">
                  <button className="ar-rule-name" onClick={() => setOpen(expanded ? null : c.id)} aria-expanded={expanded}>
                    <ChevronRight size={13} className={clsx('chev', expanded && 'open')} />
                    {TYPE_ICON[c.spec.type]} {c.name}
                  </button>
                  <div className="ar-summary">{c.summary}</div>
                  {c.author.kind === 'agent' && (
                    <div className={clsx('ar-agent', c.needsReview && 'review')}>
                      <Bot size={12} />{' '}
                      {c.needsReview
                        ? t('monitor.alertRules.proposedBy', {
                            agent: c.author.name
                          })
                        : t('monitor.alertRules.writtenBy', {
                            agent: c.author.name
                          })}
                    </div>
                  )}
                </td>
                <td className="faint">
                  {c.enabled ? ago(c.lastCheckedAt, now, t) : '–'}
                  <div className="ar-meta">
                    {t('monitor.alertRules.every', {
                      every: intervalLabel(c.intervalSec, t)
                    })}
                  </div>
                </td>
                <td className="faint">{ago(c.lastFiredAt, now, t)}</td>
                <td className="ar-actions">
                  <div className="ar-actions-row">
                    <button
                      className="icon-btn"
                      title={t('monitor.alertRules.testNow')}
                      aria-label={t('monitor.alertRules.testNowAria', {
                        name: c.name
                      })}
                      onClick={() => void runTest(c.id)}
                    >
                      <Play size={14} />
                    </button>
                    {c.enabled ? (
                      <button
                        className="icon-btn"
                        title={t('monitor.alertRules.pause')}
                        aria-label={t('monitor.alertRules.pauseAria', {
                          name: c.name
                        })}
                        onClick={() => void alertChecksBridge()?.setEnabled?.(c.id, false).then(refresh)}
                      >
                        <Pause size={14} />
                      </button>
                    ) : (
                      <button
                        className={clsx('btn sm', c.needsReview && 'primary')}
                        aria-label={t('monitor.alertRules.resumeAria', {
                          name: c.name
                        })}
                        onClick={() => void alertChecksBridge()?.setEnabled?.(c.id, true).then(refresh)}
                      >
                        {c.needsReview ? t('monitor.alertRules.approve') : t('monitor.alertRules.resume')}
                      </button>
                    )}
                    <button
                      className="icon-btn"
                      title={t('common.edit')}
                      aria-label={t('monitor.alertRules.editAria', {
                        name: c.name
                      })}
                      onClick={() => onEdit(c)}
                    >
                      <Pencil size={14} />
                    </button>
                    {confirmDelete === c.id ? (
                      <>
                        <button className="btn sm danger" onClick={() => void alertChecksBridge()?.remove?.(c.id).then(refresh)}>
                          {t('monitor.alertRules.deleteConfirm')}
                        </button>
                        <button className="btn ghost sm" onClick={() => setConfirmDelete(null)}>
                          {t('common.cancel')}
                        </button>
                      </>
                    ) : (
                      <button
                        className="icon-btn"
                        title={t('common.delete')}
                        aria-label={t('monitor.alertRules.deleteAria', {
                          name: c.name
                        })}
                        onClick={() => setConfirmDelete(c.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
              {expanded && (
                <tr className="ar-row-detail">
                  <td />
                  <td colSpan={4}>
                    {c.needsReview && (
                      <div className="ar-review">
                        {t('monitor.alertRules.reviewNote', {
                          agent: c.author.kind === 'agent' ? c.author.name : ''
                        })}
                        {c.spec.type === 'command' && <pre className="ar-sample">{c.spec.command}</pre>}
                      </div>
                    )}
                    {c.risk && c.risk.risk !== 'ordinary' && (
                      <div className="ar-risk warn">
                        {t('monitor.alertRules.riskNote', {
                          why: c.risk.reasons.join(', ')
                        })}
                      </div>
                    )}
                    {c.hosts.length === 0 ? (
                      <div className="faint">{t('monitor.alertRules.noTargets')}</div>
                    ) : (
                      <table className="mini-table ar-hosts">
                        <tbody>
                          {c.hosts.map((h) => (
                            <tr key={h.serverId}>
                              <td className="strong">{h.serverName}</td>
                              <td>
                                <span className={clsx('ar-pill', h.status)}>{t(STATUS_KEY[h.status])}</span>
                              </td>
                              <td className="faint">
                                {h.detail ?? ''}
                                {h.sample && h.sample.length > 0 && <pre className="ar-sample">{h.sample.join('\n')}</pre>}
                              </td>
                              <td className="faint">{ago(h.lastCheckedAt, now, t)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {test === 'running' && <div className="faint">{t('monitor.alertRules.testing')}</div>}
                    {test && test !== 'running' && <TestResults result={test} />}
                  </td>
                </tr>
              )}
            </Fragment>
          )
        })}
      </tbody>
    </table>
  )
}
