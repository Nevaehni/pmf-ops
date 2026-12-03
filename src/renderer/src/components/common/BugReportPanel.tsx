import { useEffect, useRef, useState } from 'react'
import { Bug, ChevronDown, ChevronUp, CircleAlert, ExternalLink, Loader2, Minus, Square, X, Circle, Check } from 'lucide-react'
import { useApp } from '../../store/app'
import { ENGINE_LABEL, useAiEngines, useEngine } from '../../store/aiEngines'
import { reportBody, reportText, useBugReport, type BugPosition } from '../../store/bugReport'
import { toast } from '../../store/toast'
import { ISSUE_REPO_LABEL, issueUrl } from '../../lib/reportBug'
import { bridgeHas } from '../../lib/bridge'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import { errors, parseTrace, timeline } from '../../../../shared/bugTimeline'

/**
 * Report a bug, in a small window that floats over the app.
 *
 * Not a dialog: it stays in the bottom-right corner (or wherever it is
 * dragged) while the person carries on, so they can start a recording, do the
 * thing that goes wrong, and press Stop, without anything in the way. Stop
 * builds the report; typing is optional, because the recording says what was
 * clicked, typed and shown and what failed (lib/actionTrace.ts and
 * shared/bugTimeline.ts).
 *
 * Create issue files it on GitHub with the person's own GitHub CLI
 * (main/services/bugIssue.ts). The issue is public, and errors name hosts and
 * paths that redaction cannot tell from words, so the report is on screen with
 * a preview of exactly what is posted before the button is there. Without the
 * CLI, the report is saved to a file and the issue form opens, as before.
 */
export function BugReportPanel(): React.JSX.Element | null {
  const t = useT()
  const r = useBugReport()
  const recordingOn = useApp((s) => s.settings.debugLogEnabled === true)
  const engine = ENGINE_LABEL[useEngine()]
  const loadEngines = useAiEngines((s) => s.load)
  useEffect(() => {
    if (r.open) void loadEngines()
  }, [r.open, loadEngines])
  const box = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(Date.now())
  const [events, setEvents] = useState<number | null>(null)
  const [preview, setPreview] = useState(false)
  const [saving, setSaving] = useState(false)

  // The live count and timer while recording.
  useEffect(() => {
    if (!recordingOn || !r.open) return
    const tick = (): void => {
      setNow(Date.now())
      void window.pmfOps?.debug
        ?.status?.()
        .then((s) => setEvents(s.events))
        .catch(() => {})
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [recordingOn, r.open])

  // Kept inside the window when it is resized.
  useEffect(() => {
    const fit = (): void => {
      const p = useBugReport.getState().position
      if (p) useBugReport.getState().setPosition(clamp(p, box.current))
    }
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])

  if (!r.open) return null

  const startDrag = (e: React.MouseEvent): void => {
    if ((e.target as Element).closest('button, input, textarea')) return
    const el = box.current
    if (!el) return
    e.preventDefault()
    const rect = el.getBoundingClientRect()
    const dx = e.clientX - rect.left
    const dy = e.clientY - rect.top
    const move = (ev: MouseEvent): void => r.setPosition(clamp({ x: ev.clientX - dx, y: ev.clientY - dy }, el))
    const up = (): void => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
    }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
  }

  const since = r.recordingSince ?? now
  const elapsed = recordingOn ? fmt(now - since) : null
  const style = r.position ? { left: r.position.x, top: r.position.y, right: 'auto', bottom: 'auto' } : undefined

  const saveAndOpen = async (): Promise<void> => {
    const api = window.pmfOps?.debug
    if (!r.bundle || !bridgeHas(api as Record<string, unknown> | undefined, 'save')) return
    setSaving(true)
    const res = await api?.save(reportText(r)).catch((err: unknown) => ({ ok: false as const, error: String(err) }))
    setSaving(false)
    if (!res) return
    if (res.ok) {
      window.open(issueUrl(r.bundle.version, r.bundle.os, r.title), '_blank', 'noopener,noreferrer')
      toast(t('ui.reportBug.savedToast', { path: res.path }), 'ok')
      return
    }
    if ('cancelled' in res) toast(t('ui.reportBug.cancelled'), 'info')
    else toast(t('ui.reportBug.saveFailed', { error: res.error }), 'error')
  }

  const header = (
    <div className="bug-panel-head" onMouseDown={startDrag}>
      <Bug size={14} aria-hidden />
      <span className="bug-panel-title">{t('ui.reportBug.title')}</span>
      {elapsed && (
        <span className="bug-rec-chip" aria-live="polite">
          <Circle size={8} className="recording-dot" aria-hidden /> {elapsed}
        </span>
      )}
      <span className="bug-panel-spacer" />
      <button type="button" className="icon-btn" title={r.minimized ? t('ui.reportBug.expand') : t('ui.reportBug.minimize')} aria-label={r.minimized ? t('ui.reportBug.expand') : t('ui.reportBug.minimize')} onClick={() => r.setMinimized(!r.minimized)}>
        {r.minimized ? <ChevronUp size={14} /> : <Minus size={14} />}
      </button>
      <button type="button" className="icon-btn" title={t('common.close')} aria-label={t('common.close')} onClick={r.hide}>
        <X size={14} />
      </button>
    </div>
  )

  if (r.minimized) {
    return (
      <div className="bug-panel minimized" ref={box} style={style} data-bug-report role="region" aria-label={t('ui.reportBug.title')}>
        {header}
        {recordingOn && (
          <div className="bug-panel-mini">
            <button type="button" className="btn sm danger" onClick={() => void r.prepare()}>
              <Square size={11} /> {t('ui.reportBug.stopAndPrepare')}
            </button>
          </div>
        )}
      </div>
    )
  }

  const trace = parseTrace(r.bundle?.trace ?? [])
  const errs = errors(trace)
  const steps = timeline(trace).length
  const fallback = r.result && !r.result.ok && (r.result.reason === 'no-gh' || r.result.reason === 'signed-out')

  return (
    <div className="bug-panel" ref={box} style={style} data-bug-report role="region" aria-label={t('ui.reportBug.title')}>
      {header}
      <div className="bug-panel-body">
        {r.phase === 'idle' && (
          <>
            <div className={clsx('bug-rec', recordingOn && 'on')}>
              {recordingOn ? (
                <>
                  <div className="bug-rec-text">
                    <div className="s-title">{t('ui.reportBug.recordingNow')}</div>
                    <div className="s-desc">
                      {events !== null ? t('ui.reportBug.events', { count: events }) : t('ui.reportBug.recordingOnBody')}
                    </div>
                  </div>
                  <button type="button" className="btn sm danger" onClick={() => void r.prepare()}>
                    <Square size={11} /> {t('ui.reportBug.stopAndPrepare')}
                  </button>
                </>
              ) : (
                <>
                  <div className="bug-rec-text">
                    <div className="s-title">{t('ui.reportBug.recordTitle')}</div>
                    <div className="s-desc">{t('ui.reportBug.recordHint')}</div>
                  </div>
                  <button type="button" className="btn sm primary" onClick={r.startRecording}>
                    <Circle size={10} className="recording-dot" aria-hidden /> {t('ui.reportBug.startRecording')}
                  </button>
                </>
              )}
            </div>
            <label className="bug-field">
              <span>{t('ui.reportBug.whatWentWrongOptional')}</span>
              <textarea
                className="input"
                rows={3}
                placeholder={t('ui.reportBug.describePlaceholder')}
                value={r.description}
                onChange={(e) => r.setDescription(e.target.value)}
              />
            </label>
            <label className="bug-check">
              <input type="checkbox" checked={r.useAi} onChange={(e) => r.setUseAi(e.target.checked)} />
              <span title={t('ui.reportBug.aiHint', { engine })}>{t('ui.reportBug.useAi', { engine })}</span>
            </label>
            {r.error && <div className="field-hint danger">{r.error}</div>}
            <div className="bug-panel-actions">
              <button type="button" className="btn primary" onClick={() => void r.prepare()}>
                {recordingOn ? t('ui.reportBug.stopAndPrepare') : t('ui.reportBug.prepare')}
              </button>
            </div>
          </>
        )}

        {r.phase === 'preparing' && (
          <div className="bug-gathering">
            <Loader2 size={18} className="spin" aria-hidden />
            <div>
              <div className="s-title">{r.useAi ? t('ui.reportBug.gatheringTitle', { engine }) : t('ui.reportBug.collecting')}</div>
              <div className="s-desc">{t('ui.reportBug.gatheringBody')}</div>
            </div>
          </div>
        )}

        {(r.phase === 'ready' || r.phase === 'sending') && r.bundle && (
          <>
            <label className="bug-field">
              <span>{t('ui.reportBug.issueTitle')}</span>
              <input className="input" value={r.title} onChange={(e) => r.setTitle(e.target.value)} />
            </label>
            <div className="bug-summary">
              <span>{t('ui.reportBug.steps', { count: steps })}</span>
              <span className={clsx(errs.length > 0 && 'danger')}>{t('ui.reportBug.errors', { count: errs.length })}</span>
            </div>
            {errs.length > 0 && (
              <ul className="bug-errors">
                {errs.slice(-3).map((e) => (
                  <li key={e}>
                    <CircleAlert size={12} aria-hidden /> <span>{e}</span>
                  </li>
                ))}
              </ul>
            )}
            {r.aiError && <div className="field-hint">{t('ui.reportBug.aiFailed', { error: r.aiError })}</div>}
            <button type="button" className="linklike bug-preview-toggle" aria-expanded={preview} onClick={() => setPreview(!preview)}>
              {preview ? <ChevronUp size={12} /> : <ChevronDown size={12} />} {t('ui.reportBug.preview')}
            </button>
            {preview && <pre className="paste-preview selectable bug-preview">{reportBody(r)}</pre>}
            <div className="bug-public-note">{t('ui.reportBug.publicNote', { repo: ISSUE_REPO_LABEL })}</div>
            {r.error && !fallback && <div className="field-hint danger">{t('ui.reportBug.issueFailed', { error: r.error })}</div>}
            {fallback && (
              <div className="bug-fallback">
                <div>{r.result && !r.result.ok && r.result.reason === 'no-gh' ? t('ui.reportBug.noGh') : t('ui.reportBug.ghSignedOut')}</div>
                <code className="mono">{r.result && !r.result.ok && r.result.reason === 'no-gh' ? 'cli.github.com' : 'gh auth login'}</code>
              </div>
            )}
            <div className="bug-panel-actions">
              <button type="button" className="linklike" onClick={r.edit} disabled={r.phase === 'sending'}>
                {t('ui.reportBug.back')}
              </button>
              <span className="bug-panel-spacer" />
              <button type="button" className="btn" onClick={() => void saveAndOpen()} disabled={saving || r.phase === 'sending'}>
                {t(saving ? 'common.saving' : 'ui.reportBug.saveAndOpen')}
              </button>
              <button type="button" className="btn primary" onClick={() => void r.send()} disabled={r.phase === 'sending' || !r.title.trim()}>
                {r.phase === 'sending' ? <Loader2 size={13} className="spin" /> : null} {t('ui.reportBug.createIssue')}
              </button>
            </div>
          </>
        )}

        {r.phase === 'sent' && r.result?.ok && (
          <div className="bug-sent">
            <div className="s-title">
              <Check size={14} aria-hidden /> {r.result.number ? t('ui.reportBug.sentNumber', { number: r.result.number }) : t('ui.reportBug.sent')}
            </div>
            <div className="bug-panel-actions">
              <button type="button" className="linklike" onClick={r.reset}>
                {t('ui.reportBug.another')}
              </button>
              <span className="bug-panel-spacer" />
              <a className="btn primary" href={r.result.url} target="_blank" rel="noreferrer noopener">
                <ExternalLink size={13} /> {t('ui.reportBug.openIssue')}
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function fmt(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function clamp(p: BugPosition, el: HTMLElement | null): BugPosition {
  const w = el?.offsetWidth ?? 360
  const h = el?.offsetHeight ?? 200
  return {
    x: Math.min(Math.max(8, p.x), Math.max(8, window.innerWidth - w - 8)),
    y: Math.min(Math.max(8, p.y), Math.max(8, window.innerHeight - h - 8))
  }
}
