import { useEffect, useRef, useState } from 'react'
import { Bug, Check, ChevronUp, CircleCheck, Circle, ExternalLink, FolderOpen, Loader2, Minus, Square, X } from 'lucide-react'
import { useApp } from '../../store/app'
import { ENGINE_LABEL, useAiEngines, useEngine } from '../../store/aiEngines'
import { useBugReport, type BugPosition, type RecordedInfo } from '../../store/bugReport'
import { issueUrl } from '../../lib/reportBug'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import './bugReport.css'

/**
 * Report a bug, in a small window that floats over the app.
 *
 * Not a dialog: it stays in the bottom-right corner (or wherever it is
 * dragged) while the person carries on, so they can start a recording, do the
 * thing that goes wrong, and press Stop, without anything in the way.
 *
 * The form is one fixed layout. Recording lives in a single strip of fixed
 * height (Record; a red dot, timer and Stop; then a chip with Re-record and
 * Discard), and nothing else appears, disappears or moves when it changes: the
 * two text fields stay where they are and keep what was typed. Messages go in
 * the footer, which is always there.
 *
 * Prepare report builds a .zip in main (services/bugBundle.ts) and asks where
 * to save it. Nothing is sent: the person sends the file to the maintainer,
 * for instance by dragging it into a new GitHub issue, which the saved screen
 * opens with the version, OS and title filled in and no token involved.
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
    return () => {
      clearInterval(id)
      setEvents(null)
    }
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

  const elapsed = recordingOn ? fmt(now - (r.recordingSince ?? now)) : null
  const style = r.position ? { left: r.position.x, top: r.position.y, right: 'auto', bottom: 'auto' } : undefined
  const preparing = r.phase === 'preparing'

  const header = (
    <div className="bug-panel-head" onMouseDown={startDrag}>
      <Bug size={14} aria-hidden />
      <span className="bug-panel-title">{t('ui.reportBug.title')}</span>
      {r.minimized && elapsed && (
        <span className="bug-rec-chip live" aria-live="polite">
          <span className="bug-rec-dot" aria-hidden /> {elapsed}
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
            <button type="button" className="btn sm danger" onClick={() => void r.stopRecording()}>
              <Square size={11} aria-hidden /> {t('ui.reportBug.stop')}
            </button>
          </div>
        )}
      </div>
    )
  }

  if (r.phase === 'saved' && r.saved) {
    const saved = r.saved
    return (
      <div className="bug-panel" ref={box} style={style} data-bug-report role="region" aria-label={t('ui.reportBug.title')}>
        {header}
        <div className="bug-panel-body">
          <div className="bug-saved-head">
            <CircleCheck size={20} className="bug-saved-icon" aria-hidden />
            <div className="bug-saved-text">
              <div className="bug-saved-title">{t('ui.reportBug.savedTitle')}</div>
              <div className="bug-saved-file mono selectable" title={saved.path}>
                {saved.name}
              </div>
            </div>
          </div>
          <div className="bug-next">
            <div className="bug-next-lead">{t('ui.reportBug.nextSend')}</div>
            <div className="bug-muted">{t('ui.reportBug.nextHow')}</div>
          </div>
          <div className="bug-saved-actions">
            <button type="button" className="btn secondary size-28" onClick={() => void r.showInFolder()}>
              <FolderOpen size={13} aria-hidden /> {t('ui.reportBug.showInFolder')}
            </button>
            <button
              type="button"
              className="btn secondary size-28"
              onClick={() => window.open(issueUrl(saved.version, saved.os, saved.title), '_blank', 'noopener,noreferrer')}
            >
              <ExternalLink size={13} aria-hidden /> {t('ui.reportBug.openIssue')}
            </button>
          </div>
          {r.aiError && <div className="bug-muted">{t('ui.reportBug.aiFailed', { error: r.aiError })}</div>}
        </div>
        <div className="bug-panel-foot">
          <span className="bug-foot-note" />
          <button type="button" className="btn secondary size-28" onClick={r.back}>
            {t('ui.reportBug.backToReport')}
          </button>
          <button
            type="button"
            className="btn primary size-28"
            onClick={() => {
              r.reset()
              r.hide()
            }}
          >
            {t('common.done')}
          </button>
        </div>
      </div>
    )
  }

  const hasRecording = recordingOn || r.recorded !== null
  const note = r.error ? (
    <span className="bug-foot-note danger" role="alert">
      {r.error}
    </span>
  ) : preparing ? (
    <span className="bug-foot-note" aria-live="polite">
      {r.drafting ? t('ui.reportBug.gatheringTitle', { engine }) : t('ui.reportBug.building')}
    </span>
  ) : (
    <span className="bug-foot-note" />
  )

  return (
    <div className="bug-panel" ref={box} style={style} data-bug-report role="region" aria-label={t('ui.reportBug.title')}>
      {header}
      <div className="bug-panel-body">
        <p className="bug-intro">{t('ui.reportBug.intro')}</p>
        <label className="bug-field">
          <span className="bug-label">{t('ui.reportBug.whatDoesNotWork')}</span>
          <textarea
            className="input"
            rows={3}
            placeholder={t('ui.reportBug.describePlaceholder')}
            value={r.description}
            disabled={preparing}
            onChange={(e) => r.setDescription(e.target.value)}
          />
        </label>
        <label className="bug-field">
          <span className="bug-label">{t('ui.reportBug.expected')}</span>
          <textarea
            className="input"
            rows={2}
            placeholder={t('ui.reportBug.expectedPlaceholder')}
            value={r.expected}
            disabled={preparing}
            onChange={(e) => r.setExpected(e.target.value)}
          />
        </label>
        <div className="bug-field">
          <span className="bug-label">{t('ui.reportBug.stepsLabel')}</span>
          <span className="bug-muted">{t('ui.reportBug.stepsHint')}</span>
          <RecordingStrip
            recording={recordingOn}
            elapsed={elapsed}
            events={events}
            recorded={r.recorded}
            disabled={preparing}
            onStart={r.startRecording}
            onStop={() => void r.stopRecording()}
            onRerecord={() => void r.rerecord()}
            onDiscard={() => void r.discardRecording()}
          />
        </div>
        <fieldset className="bug-contents" disabled={preparing}>
          <legend className="bug-label">{t('ui.reportBug.contentsTitle')}</legend>
          <ul>
            <li>
              <Check size={13} className="bug-locked" aria-hidden />
              <span>{t('ui.reportBug.contentsReport')}</span>
            </li>
            <li>
              <Check size={13} className="bug-locked" aria-hidden />
              <span>{t('ui.reportBug.contentsDiagnostics')}</span>
            </li>
            <li>
              <label className={clsx('bug-check', !hasRecording && 'off')} title={hasRecording ? undefined : t('ui.reportBug.notRecorded')}>
                <input
                  type="checkbox"
                  checked={hasRecording && r.includeRecording}
                  disabled={!hasRecording}
                  onChange={(e) => r.setIncludeRecording(e.target.checked)}
                />
                <span>{t('ui.reportBug.contentsRecording')}</span>
              </label>
            </li>
            <li>
              <label className="bug-check" title={t('ui.reportBug.aiHint', { engine })}>
                <input type="checkbox" checked={r.useAi} onChange={(e) => r.setUseAi(e.target.checked)} />
                <span>{t('ui.reportBug.contentsAi', { engine })}</span>
              </label>
            </li>
          </ul>
          <p className="bug-muted bug-never">{t('ui.reportBug.neverIncluded')}</p>
        </fieldset>
      </div>
      <div className="bug-panel-foot">
        {note}
        <button type="button" className="btn secondary size-28" onClick={r.hide}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn primary size-28" onClick={() => void r.prepare()} disabled={preparing}>
          {preparing && <Loader2 size={13} className="spin" aria-hidden />} {t('ui.reportBug.prepare')}
        </button>
      </div>
    </div>
  )
}

/**
 * Recording, in one strip whose size never changes: nothing recorded; a red
 * dot, timer and Stop while recording; afterwards a chip with Re-record and
 * Discard.
 */
function RecordingStrip(p: {
  recording: boolean
  elapsed: string | null
  events: number | null
  recorded: RecordedInfo | null
  disabled: boolean
  onStart: () => void
  onStop: () => void
  onRerecord: () => void
  onDiscard: () => void
}): React.JSX.Element {
  const t = useT()
  if (p.recording) {
    return (
      <div className="bug-rec on" data-state="recording">
        <span className="bug-rec-dot" aria-hidden />
        <span className="bug-rec-text" aria-live="polite">
          <strong>{t('ui.reportBug.recordingLive')}</strong> <span className="bug-num">{p.elapsed}</span>
          {p.events !== null && <> · {t('ui.reportBug.eventsShort', { count: p.events })}</>}
        </span>
        <button type="button" className="btn sm danger" onClick={p.onStop} disabled={p.disabled}>
          <Square size={11} aria-hidden /> {t('ui.reportBug.stop')}
        </button>
      </div>
    )
  }
  if (p.recorded) {
    return (
      <div className="bug-rec" data-state="recorded">
        <span className="bug-rec-chip">
          <CircleCheck size={12} className="bug-rec-done" aria-hidden /> <span className="bug-num">{recordedLabel(t, p.recorded)}</span>
        </span>
        <span className="bug-panel-spacer" />
        <button type="button" className="btn sm" onClick={p.onRerecord} disabled={p.disabled}>
          {t('ui.reportBug.rerecord')}
        </button>
        <button type="button" className="btn sm" onClick={p.onDiscard} disabled={p.disabled}>
          {t('ui.reportBug.discard')}
        </button>
      </div>
    )
  }
  return (
    <div className="bug-rec" data-state="none">
      <span className="bug-rec-text bug-muted">{t('ui.reportBug.notRecorded')}</span>
      <button type="button" className="btn sm" onClick={p.onStart} disabled={p.disabled}>
        <Circle size={10} className="recording-dot" aria-hidden /> {t('ui.reportBug.startRecording')}
      </button>
    </div>
  )
}

function recordedLabel(t: ReturnType<typeof useT>, rec: RecordedInfo): string {
  if (rec.events === 0 && rec.ms === null) return t('ui.reportBug.recordedEarlier')
  const events = t('ui.reportBug.eventsShort', { count: rec.events })
  return rec.ms === null ? t('ui.reportBug.recordedChipNoTime', { events }) : t('ui.reportBug.recordedChip', { events, time: fmt(rec.ms) })
}

function fmt(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function clamp(p: BugPosition, el: HTMLElement | null): BugPosition {
  const w = el?.offsetWidth ?? 440
  const h = el?.offsetHeight ?? 200
  return {
    x: Math.min(Math.max(8, p.x), Math.max(8, window.innerWidth - w - 8)),
    y: Math.min(Math.max(8, p.y), Math.max(8, window.innerHeight - h - 8))
  }
}
