import React, { useState } from 'react'
import { Circle, Info, Loader2 } from 'lucide-react'
import { Modal } from './Modal'
import { bridgeHas } from '../../lib/bridge'
import { issueUrl } from '../../lib/reportBug'
import { useApp } from '../../store/app'
import { reportText, useBugReport } from '../../store/bugReport'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'

/**
 * Report a bug: say what went wrong, and let your own AI gather the rest.
 *
 * Send runs the user's own Claude Code or Codex on this computer (tool-less,
 * see services/aiCommand.ts) over the user's description and the diagnostics
 * the app already collects, and it drafts a focused report. That runs in the
 * background (store/bugReport.ts): the dialog can be closed, the status-bar
 * bug icon shows it working, and a toast says when it is ready.
 *
 * THE REVIEW IS STILL A GATE
 *
 * The diagnostics trace carries error text, and an error names what it failed
 * to reach: a hostname, a username, a path. Redaction removes secrets and
 * cannot remove a hostname. So nothing is written and no browser opens until
 * the report has been on screen and the user has pressed Save under it. It is
 * SAVED, never copied: an attachment is inert, pasted text is rendered.
 *
 * Recording stays, for people who would rather show the problem than describe
 * it: start it, reproduce, then send.
 */
export function ReportBugModal(): React.JSX.Element {
  const t = useT()
  const close = useApp((s) => s.setModal)
  const recording = useApp((s) => s.settings.debugLogEnabled === true)
  const setSettings = useApp((s) => s.setSettings)
  const engine = useApp((s) => (s.settings.aiCommandEngine === 'codex' ? 'Codex' : 'Claude Code'))
  const report = useBugReport()
  const [savedPath, setSavedPath] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async (): Promise<void> => {
    const api = window.opsmaxx?.debug
    if (!report.bundle || !bridgeHas(api as Record<string, unknown> | undefined, 'save')) return
    setBusy(true)
    const res = await api?.save(reportText(report)).catch((err: unknown) => ({ ok: false as const, error: String(err) }))
    setBusy(false)
    if (res === undefined) return
    if (res.ok) {
      setSavedPath(res.path)
      window.open(issueUrl(report.bundle.version, report.bundle.os), '_blank', 'noopener,noreferrer')
      report.reset()
      return
    }
    if ('cancelled' in res) toast(t('ui.reportBug.cancelled'), 'info')
    else toast(t('ui.reportBug.saveFailed', { error: res.error }), 'error')
  }

  const startRecording = (): void => {
    setSettings({ debugLogEnabled: true })
    close(null)
    toast(t('ui.reportBug.recordingToast'), 'ok')
  }

  if (savedPath !== null) {
    return (
      <Modal title={t('ui.reportBug.title')} onClose={() => close(null)} cancelLabel={t('common.done')}>
        <p>
          <Trans i18nKey="ui.reportBug.savedBody" values={{ path: savedPath }} components={{ code: <code /> }} />
        </p>
      </Modal>
    )
  }

  const describing = report.phase === 'idle'
  const reviewing = report.phase === 'ready' || (report.phase === 'failed' && report.bundle !== null)

  return (
    <Modal
      title={t('ui.reportBug.title')}
      subtitle={t('ui.reportBug.subtitle')}
      onClose={() => close(null)}
      size="lg"
      cancelLabel={report.phase === 'gathering' ? t('ui.reportBug.keepWorking') : t('common.cancel')}
      confirm={
        describing
          ? {
              label: t('ui.reportBug.send'),
              onClick: () => void report.gather(),
              disabled: !report.description.trim()
            }
          : reviewing
            ? {
                label: t(busy ? 'common.saving' : 'ui.reportBug.save'),
                onClick: () => void save(),
                disabled: busy || !report.bundle
              }
            : undefined
      }
      footerNote={
        reviewing ? (
          <span className="field-hint">{t('ui.reportBug.attachNote')}</span>
        ) : describing ? (
          <button className="linklike" onClick={() => void report.withoutAi()} disabled={!report.description.trim()}>
            {t('ui.reportBug.withoutAi')}
          </button>
        ) : null
      }
    >
      {describing && (
        <>
          <label className="col" style={{ gap: 'var(--sp-1)' }}>
            <span className="row" style={{ gap: 'var(--sp-1)' }}>
              {t('ui.reportBug.whatWentWrong')}
              <span className="field-info" title={t('ui.reportBug.aiHint', { engine })} aria-label={t('ui.reportBug.aiHint', { engine })}>
                <Info size={13} />
              </span>
            </span>
            <textarea
              className="input"
              rows={5}
              style={{ height: 'auto', minHeight: 110, resize: 'vertical', paddingBlock: 'var(--sp-2)' }}
              autoFocus
              placeholder={t('ui.reportBug.describePlaceholder')}
              value={report.description}
              onChange={(e) => report.setDescription(e.target.value)}
            />
          </label>
          <div className="setting-row">
            <div className="s-info">
              <div className="s-title row" style={{ gap: 'var(--sp-1)' }}>
                {recording && <Circle size={10} className="recording-dot" aria-hidden />}
                {t(recording ? 'ui.reportBug.recordingOn' : 'ui.reportBug.recordInstead')}
              </div>
              <div className="s-desc">
                {t(recording ? 'ui.reportBug.recordingOnBody' : 'ui.reportBug.recordInsteadBody')}
              </div>
            </div>
            {recording ? (
              <button className="btn sm" onClick={() => setSettings({ debugLogEnabled: false })}>
                {t('ui.reportBug.stopRecording')}
              </button>
            ) : (
              <button className="btn sm" onClick={startRecording}>
                {t('ui.reportBug.startRecording')}
              </button>
            )}
          </div>
        </>
      )}

      {report.phase === 'gathering' && (
        <div className="bug-gathering">
          <Loader2 size={18} className="spin" aria-hidden />
          <div>
            <div className="s-title">{t('ui.reportBug.gatheringTitle', { engine })}</div>
            <div className="s-desc">{t('ui.reportBug.gatheringBody')}</div>
          </div>
        </div>
      )}

      {report.phase === 'failed' && (
        <div className="field-hint danger" style={{ marginBottom: 'var(--sp-2)' }}>
          {t('ui.reportBug.aiFailed', { error: report.error ?? '' })}{' '}
          <button className="linklike" onClick={() => void report.gather()}>
            {t('ui.reportBug.tryAgain')}
          </button>
        </div>
      )}

      {reviewing && (
        <>
          <div className="s-desc" style={{ marginBottom: 'var(--sp-2)' }}>
            <Trans i18nKey="ui.reportBug.readBody" components={{ strong: <strong /> }} />
          </div>
          <pre className="paste-preview selectable">{reportText(report)}</pre>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="linklike" onClick={report.reset}>
              {t('ui.reportBug.startOver')}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
