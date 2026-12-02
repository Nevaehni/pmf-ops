import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Bell, CheckCircle2, Info, ShieldAlert, X } from 'lucide-react'
import { useApp } from '../../store/app'
import { offerUnlockForBackups, useBackupRuns } from '../../store/backupRuns'
import { LABEL, chipValue, useAlerts } from '../../store/alerts'
import type { ActiveAlert } from '../../store/alerts'
import { useFleetStatus, samplerWarning } from '../../store/fleetStatus'
import { useVaultPrompt } from '../../store/vaultPrompt'
import { openMonitor, openSettings } from '../../store/nav'
import { resumeApprovals, startApprovalQueue, useApprovalQueue } from '../../store/approvalQueue'
import { useUpdater } from '../../store/updater'
import { heldSentence, useAddyUi } from '../../store/addy'
import { useClickOutside } from '../../hooks/useClickOutside'
import { collectNotices, dismissNotices, forgetCleared, visibleNotices } from '../../lib/notices'
import type { NoticeAction, NoticeTone } from '../../lib/notices'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'

const NONE: string[] = []

const alertLabel = (a: ActiveAlert): string => `${a.serverName}: ${LABEL[a.kind]}${chipValue(a)}`

function ToneIcon({ tone }: { tone: NoticeTone }): React.JSX.Element {
  if (tone === 'danger') return <ShieldAlert size={15} />
  if (tone === 'warn') return <AlertTriangle size={15} />
  return <Info size={15} />
}

/**
 * The bell in the title bar: everything that wants attention, in one list.
 *
 * Replaces the red dot that sat on the Settings button and said only that
 * something, somewhere in fourteen sections, was not right. Each entry says
 * what and why, a click goes to where it is fixed (or performs the fix, where
 * the fix is one dialog), and the cross dismisses it. A dismissed entry comes
 * back when its condition clears and returns, and "Show dismissed" brings back
 * every one at once.
 *
 * The status bar keeps its chips. They are the at-a-glance view; this is the
 * place that explains them.
 */
export function NotificationBell(): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useClickOutside(ref, close, open)

  // Idempotent, and the bell must not depend on the status bar having started
  // the queue first. See ApprovalChip.
  useEffect(() => startApprovalQueue(), [])

  const approvals = useApprovalQueue((s) => s.pending)
  const activeAlerts = useAlerts((s) => s.active)
  const samplerStatus = useFleetStatus((s) => s.status)
  const samplingEnabled = useApp((s) => s.settings.fleetSamplingEnabled)
  const backupPaused = useBackupRuns((s) => s.paused)
  const backupDirty = useApp((s) => s.settings.backupDirty)
  const lastBackupAt = useApp((s) => s.settings.lastBackupAt)
  const updateStatus = useUpdater((s) => s.status)
  // The updater's own rule, which includes a version dismissed in Settings.
  const notifyUpdate = useUpdater((s) => s.shouldNotify())
  const held = useAddyUi((s) => s.held)
  // Defaulted outside the selector, so an absent list is not a new array on
  // every read.
  const dismissed = useApp((s) => s.settings.dismissedNotices) ?? NONE
  const setSettings = useApp((s) => s.setSettings)

  const all = useMemo(
    () =>
      collectNotices(
        {
          approvals,
          alerts: Object.values(activeAlerts),
          alertLabel,
          samplerWarning: samplerWarning(samplerStatus, samplingEnabled),
          backupPaused,
          backupDirty,
          lastBackupAt,
          update: notifyUpdate ? updateStatus : null,
          held,
          heldSentence
        },
        t
      ),
    [
      approvals,
      activeAlerts,
      samplerStatus,
      samplingEnabled,
      backupPaused,
      backupDirty,
      lastBackupAt,
      notifyUpdate,
      updateStatus,
      held,
      t
    ]
  )
  const shown = useMemo(() => visibleNotices(all, dismissed), [all, dismissed])
  const hiddenCount = all.length - shown.length

  // A notice seen to clear loses its dismissal. Compared against what this
  // component last saw rather than against nothing, so the first render after
  // a launch, with the stores still loading, cannot wipe every dismissal.
  const seen = useRef<Set<string>>(new Set())
  useEffect(() => {
    const now = new Set(all.map((n) => n.id))
    const kept = forgetCleared(useApp.getState().settings.dismissedNotices, seen.current, now)
    seen.current = now
    if (kept) setSettings({ dismissedNotices: kept })
  }, [all, setSettings])

  const dismiss = (ids: string[]): void => {
    setSettings({ dismissedNotices: dismissNotices(dismissed, ids, all) })
  }

  const perform = (action: NoticeAction): void => {
    setOpen(false)
    switch (action.kind) {
      case 'settings':
        openSettings(action.section)
        return
      case 'alerts':
        openMonitor('alerts')
        return
      case 'approvals':
        resumeApprovals()
        return
      case 'unlock-backups':
        void offerUnlockForBackups()
        return
      case 'unlock-sampler':
        void useVaultPrompt.getState().request(t('layout.status.unlockReason'))
        return
      case 'sync':
        openMonitor('addy')
        return
    }
  }

  // Sorted worst first, so the first entry's tone is the bell's.
  const worst = shown[0]?.tone
  const label =
    shown.length === 0 ? t('layout.notices.bellNone') : t('layout.notices.bellCount', { count: shown.length })

  return (
    <div className="notice-bell no-drag" ref={ref}>
      <button
        className={clsx('win-btn notice-trigger', open && 'open')}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <Bell size={15} />
        {worst && (
          <span className={clsx('notice-count', `tone-${worst}`)} aria-hidden>
            {shown.length > 9 ? '9+' : shown.length}
          </span>
        )}
      </button>

      {open && (
        <div className="menu notice-panel" role="dialog" aria-label={t('layout.notices.heading')}>
          <div className="notice-head">
            <span className="menu-label">{t('layout.notices.heading')}</span>
            {shown.length > 1 && (
              <button className="notice-link" onClick={() => dismiss(shown.map((n) => n.id))}>
                {t('layout.notices.dismissAll')}
              </button>
            )}
          </div>

          {shown.length === 0 ? (
            <div className="notice-empty">
              <CheckCircle2 size={15} aria-hidden />
              <span>{t('layout.notices.empty')}</span>
            </div>
          ) : (
            <ul className="notice-list">
              {shown.map((n) => (
                <li key={n.id} className={clsx('notice', `tone-${n.tone}`)}>
                  <button className="notice-body" onClick={() => perform(n.action)}>
                    <span className="notice-icon" aria-hidden>
                      <ToneIcon tone={n.tone} />
                    </span>
                    <span className="notice-text">
                      <span className="notice-title">{n.title}</span>
                      <span className="notice-detail">{n.detail}</span>
                    </span>
                  </button>
                  <button
                    className="notice-dismiss"
                    aria-label={t('layout.notices.dismissOne', { title: n.title })}
                    title={t('layout.notices.dismiss')}
                    onClick={() => dismiss([n.id])}
                  >
                    <X size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {hiddenCount > 0 && (
            <button className="notice-link notice-restore" onClick={() => setSettings({ dismissedNotices: [] })}>
              {t('layout.notices.restore', { count: hiddenCount })}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
