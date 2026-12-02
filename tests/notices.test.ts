import { describe, expect, it } from 'vitest'
import { collectNotices, dismissNotices, forgetCleared, visibleNotices } from '../src/renderer/src/lib/notices'
import type { NoticeInput } from '../src/renderer/src/lib/notices'
import { englishT as t } from '../src/shared/i18n'

/**
 * What the bell in the title bar lists, and what a dismissal does.
 *
 * Reported as "a red dot on Settings, and no idea what it means". The rules
 * that matter: every entry says what and why, the worst comes first, a
 * dismissal sticks while the condition lasts, and a condition that clears and
 * comes back is shown again.
 */

const empty: NoticeInput = {
  approvals: [],
  alerts: [],
  alertLabel: (a) => `${a.serverName}: ${a.kind}`,
  samplerWarning: null,
  backupPaused: [],
  backupDirty: false,
  lastBackupAt: null,
  update: null,
  held: [],
  heldSentence: () => 'Its address was changed on another of your devices.'
}

describe('what is listed', () => {
  it('lists nothing when nothing is wrong', () => {
    expect(collectNotices(empty, t)).toEqual([])
  })

  it('says what and why for a stale backup, and goes to Backup & Restore', () => {
    const [n] = collectNotices({ ...empty, backupDirty: true, lastBackupAt: '2026-11-30T10:00:00Z' }, t)
    expect(n.title).toBe('Backup out of date')
    expect(n.detail).toMatch(/changed since the last export/)
    expect(n.action).toEqual({ kind: 'settings', section: 'backup' })
  })

  it('says so when there has never been a backup', () => {
    const [n] = collectNotices({ ...empty, backupDirty: true }, t)
    expect(n.detail).toMatch(/No backup has been exported/)
  })

  it('lets a stopped schedule replace the staleness entry, with the unlock as its action', () => {
    const list = collectNotices(
      {
        ...empty,
        backupDirty: true,
        backupPaused: [
          { destinationName: 'NAS', reason: 'The vault is locked.', since: 1, code: 'vault-locked' }
        ]
      },
      t
    )
    expect(list).toHaveLength(1)
    expect(list[0].title).toBe('Scheduled backups to NAS are paused')
    expect(list[0].detail).toBe('The vault is locked. Unlock the vault to resume them.')
    expect(list[0].action).toEqual({ kind: 'unlock-backups' })
  })

  it('puts an agent waiting on an approval and an alert ahead of a stale backup, and an update last', () => {
    const list = collectNotices(
      {
        ...empty,
        backupDirty: true,
        update: { state: 'available', version: '9.9.9', channel: 'stable' },
        alerts: [{ serverId: 's1', serverName: 'web-1', kind: 'cpu', value: 97, since: 5 }],
        approvals: [
          {
            id: 'a1',
            agentName: 'Claude',
            serverName: 'web-1',
            workspaceName: 'Prod',
            action: 'restart nginx'
          } as never
        ]
      },
      t
    )
    expect(list.map((n) => n.tone)).toEqual(['danger', 'danger', 'warn', 'info'])
    expect(list[0].title).toBe('Claude is waiting for your approval')
    expect(list[0].detail).toBe('"restart nginx" on web-1. The agent cannot continue until you answer.')
    expect(list[3].title).toBe('Update available')
  })

  it('sends a held sync record to the Sync page', () => {
    const [n] = collectNotices(
      {
        ...empty,
        held: [{ kind: 'server', id: 'srv', name: 'api', changed: ['address'], arrived: false, destination: 'x' }]
      },
      t
    )
    expect(n.title).toBe('Confirm a synced change to api')
    expect(n.action).toEqual({ kind: 'sync' })
  })

  it('gives an alert that fires again a new id, so an old dismissal does not hide it', () => {
    const first = collectNotices({ ...empty, alerts: [{ serverId: 's1', serverName: 'w', kind: 'cpu', value: 1, since: 1 }] }, t)
    const again = collectNotices({ ...empty, alerts: [{ serverId: 's1', serverName: 'w', kind: 'cpu', value: 1, since: 2 }] }, t)
    expect(first[0].id).not.toBe(again[0].id)
  })
})

describe('dismissing', () => {
  const list = collectNotices({ ...empty, backupDirty: true, update: { state: 'manual', version: '2.0.0', channel: 'stable' } }, t)

  it('hides exactly what was dismissed', () => {
    const stored = dismissNotices(undefined, [list[0].id], list)
    expect(visibleNotices(list, stored).map((n) => n.id)).toEqual([list[1].id])
  })

  it('keeps only dismissals still in force, so the stored list cannot grow without bound', () => {
    const stored = dismissNotices(['gone:1', 'gone:2'], [list[0].id], list)
    expect(stored).toEqual([list[0].id])
  })

  it('forgets a dismissal once its notice is seen to clear', () => {
    const before = new Set(['a', 'b'])
    expect(forgetCleared(['a', 'b'], before, new Set(['b']))).toEqual(['b'])
  })

  it('keeps every dismissal while the notices are still loading', () => {
    // First render after a launch: nothing seen before, nothing computed yet.
    expect(forgetCleared(['a', 'b'], new Set(), new Set())).toBeNull()
  })
})
