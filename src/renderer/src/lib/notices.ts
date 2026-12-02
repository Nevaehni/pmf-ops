import type { Translate } from '../../../shared/i18n'
import type { ApprovalRequest } from '../../../shared/mcp'
import type { HeldRecord } from '../../../shared/addy'
import type { UpdaterStatus } from '../../../shared/updater'
import type { SettingsSection } from '../store/nav'
import type { ActiveAlert } from '../store/alerts'
import type { BackupPause } from '../store/backupRuns'
import type { SamplerWarning } from '../store/fleetStatus'

/**
 * Everything that wants the user's attention, said in one place and in words.
 *
 * Reported as: "a red dot on Settings, and no idea what it means". The dot was
 * one signal (an out-of-date backup) on a button that opens a page with
 * fourteen sections, and the other reasons to look (an alert, a stopped
 * sampler, an agent waiting on an approval, an update) each had a chip of their
 * own somewhere else. This is the list behind the bell in the title bar: each
 * entry says what is wrong and why, goes to where it is fixed, and can be
 * dismissed.
 *
 * Pure, so the rules are tested without a window: which conditions make an
 * entry, what it says, and what identifies it for a dismissal.
 */

export type NoticeTone = 'danger' | 'warn' | 'info'

/** Where clicking an entry goes. Turned into a call by the component. */
export type NoticeAction =
  | { kind: 'settings'; section: SettingsSection }
  | { kind: 'alerts' }
  | { kind: 'approvals' }
  | { kind: 'unlock-backups' }
  | { kind: 'unlock-sampler' }
  | { kind: 'sync' }

export interface Notice {
  /**
   * The same for as long as the condition is the same one, because a dismissal
   * remembers this. Where the condition carries a start time it is part of the
   * id: an alert that clears and fires again is a new alert (`since` moves),
   * and a backup that goes stale after the next export is a new staleness
   * (`lastBackupAt` moves). For the rest, `forgetCleared` drops the dismissal
   * when the condition goes away, so its return is news again.
   */
  id: string
  tone: NoticeTone
  title: string
  detail: string
  action: NoticeAction
}

export interface NoticeInput {
  approvals: ApprovalRequest[]
  alerts: ActiveAlert[]
  /** The label for each alert, as the status bar's chip reads it. */
  alertLabel: (a: ActiveAlert) => string
  samplerWarning: SamplerWarning | null
  backupPaused: BackupPause[]
  backupDirty: boolean
  lastBackupAt: string | null
  /** Null unless the updater says the user should hear about it. */
  update: UpdaterStatus | null
  held: HeldRecord[]
  heldSentence: (r: HeldRecord) => string
}

const TONE_ORDER: Record<NoticeTone, number> = { danger: 0, warn: 1, info: 2 }

export function collectNotices(input: NoticeInput, t: Translate): Notice[] {
  const out: Notice[] = []

  // An agent blocked on an answer has a deadline; nothing else here does.
  for (const a of input.approvals) {
    out.push({
      id: `approval:${a.id}`,
      tone: 'danger',
      title: t('layout.notices.approvalTitle', { agent: a.agentName }),
      detail: a.serverName
        ? t('layout.notices.approvalDetail', { action: a.action, server: a.serverName })
        : t('layout.notices.approvalDetailWorkspace', { action: a.action, workspace: a.workspaceName }),
      action: { kind: 'approvals' }
    })
  }

  for (const a of input.alerts) {
    out.push({
      id: `alert:${a.serverId}:${a.kind}:${a.since}`,
      tone: 'danger',
      title: input.alertLabel(a),
      detail: a.detail ?? t('layout.notices.alertDetail'),
      action: { kind: 'alerts' }
    })
  }

  // Worse than a stale backup: nothing is checking, so the alert count above
  // is a zero nobody can trust.
  if (input.samplerWarning) {
    const w = input.samplerWarning
    out.push({
      id: `sampler:${w.kind}`,
      tone: 'warn',
      title: w.label,
      detail: w.detail,
      action: w.kind.startsWith('vault') ? { kind: 'unlock-sampler' } : { kind: 'settings', section: 'monitoring' }
    })
  }

  // A stopped schedule replaces the staleness entry, as it does in the status
  // bar: both are one problem, and this one names the fix.
  if (input.backupPaused.length > 0) {
    for (const p of input.backupPaused) {
      const vault = p.code === 'vault-locked'
      out.push({
        id: `backup-paused:${p.destinationName}:${p.since}`,
        tone: 'warn',
        title: t('layout.notices.backupPausedTitle', { name: p.destinationName }),
        detail: vault ? t('layout.notices.backupPausedVault', { reason: p.reason }) : p.reason,
        // The remedy, where one click performs it: unlock for a locked vault,
        // the destination editor for anything else.
        action: vault ? { kind: 'unlock-backups' } : { kind: 'settings', section: 'backup' }
      })
    }
  } else if (input.backupDirty) {
    out.push({
      id: `backup-dirty:${input.lastBackupAt ?? 'never'}`,
      tone: 'warn',
      title: t('layout.status.backupDirty'),
      detail: input.lastBackupAt
        ? t('layout.notices.backupDirtyDetail')
        : t('layout.notices.backupNeverDetail'),
      action: { kind: 'settings', section: 'backup' }
    })
  }

  for (const r of input.held) {
    out.push({
      id: `held:${r.kind}:${r.id}:${r.changed.join(',')}`,
      tone: 'warn',
      title: t('layout.notices.heldTitle', { name: r.name }),
      detail: t('layout.notices.heldDetail', { sentence: input.heldSentence(r) }),
      // Confirmed on the Sync page, which lists every held record and what
      // changed in it; a server's own row only covers servers.
      action: { kind: 'sync' }
    })
  }

  // News, not a problem: last, and never louder than a host in trouble.
  const u = input.update
  if (u && (u.state === 'available' || u.state === 'downloaded' || u.state === 'manual')) {
    out.push({
      id: `update:${u.state}:${u.version}`,
      tone: 'info',
      title:
        u.state === 'downloaded'
          ? t('layout.update.restart')
          : u.state === 'manual'
            ? t('layout.update.download', { version: u.version })
            : t('layout.update.available'),
      detail:
        u.state === 'downloaded'
          ? t('layout.update.downloaded', { version: u.version })
          : u.state === 'manual'
            ? t('layout.update.manual', { version: u.version })
            : t('layout.update.versionAvailable', { version: u.version }),
      action: { kind: 'settings', section: 'general' }
    })
  }

  // Stable within a tone: the order above is the order of urgency within one.
  return out
    .map((n, i) => ({ n, i }))
    .sort((a, b) => TONE_ORDER[a.n.tone] - TONE_ORDER[b.n.tone] || a.i - b.i)
    .map(({ n }) => n)
}

/** The entries not dismissed. */
export function visibleNotices(all: Notice[], dismissed: readonly string[] | undefined): Notice[] {
  if (!dismissed || dismissed.length === 0) return all
  const gone = new Set(dismissed)
  return all.filter((n) => !gone.has(n.id))
}

/**
 * What to store after dismissing `ids`.
 *
 * Only ids still in force are kept from before, so the list cannot grow
 * without bound.
 */
export function dismissNotices(
  dismissed: readonly string[] | undefined,
  ids: readonly string[],
  current: Notice[]
): string[] {
  const live = new Set(current.map((n) => n.id))
  return [...new Set([...(dismissed ?? []).filter((id) => live.has(id)), ...ids])]
}

/**
 * The dismissals to keep once the live set has moved from `before` to `now`,
 * or null when nothing changes.
 *
 * A notice that was showing and has gone away has been dealt with, so its
 * dismissal is dropped: the condition coming back is news again rather than
 * silenced forever. Only notices seen to go are forgotten. A dismissed notice
 * that has not been computed yet, as on the first render after a launch while
 * the stores are still loading, keeps its dismissal.
 */
export function forgetCleared(
  dismissed: readonly string[] | undefined,
  before: ReadonlySet<string>,
  now: ReadonlySet<string>
): string[] | null {
  if (!dismissed || dismissed.length === 0) return null
  const kept = dismissed.filter((id) => !(before.has(id) && !now.has(id)))
  return kept.length === dismissed.length ? null : kept
}
