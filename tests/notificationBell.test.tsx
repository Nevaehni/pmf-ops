// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { NotificationBell } from '../src/renderer/src/components/layout/NotificationBell'
import { useAlerts } from '../src/renderer/src/store/alerts'
import { useApp } from '../src/renderer/src/store/app'
import { useBackupRuns } from '../src/renderer/src/store/backupRuns'
import { useNav } from '../src/renderer/src/store/nav'

/**
 * The bell that replaced the red dot on Settings, rendered: it says what and
 * why, a click goes where the fix is, and a dismissal hides an entry until its
 * condition clears and comes back.
 */

const bell = (): HTMLElement => screen.getByRole('button', { name: /^Notifications/ })

beforeEach(() => {
  stubBridge({})
  useAlerts.setState({ active: {} })
  useBackupRuns.setState({ paused: [] })
  useApp.getState().setSettings({
    backupDirty: false,
    lastBackupAt: '2026-11-30T10:00:00.000Z',
    dismissedNotices: undefined,
    fleetSamplingEnabled: false
  })
})

describe('the bell', () => {
  it('says nothing needs attention when nothing does', async () => {
    const u = userEvent.setup()
    render(<NotificationBell />)
    expect(bell().getAttribute('aria-label')).toBe('Notifications: nothing needs your attention')
    await u.click(bell())
    expect(screen.getByText('Nothing needs your attention.')).toBeTruthy()
  })

  it('names a stale backup and why, and goes to Backup & Restore on a click', async () => {
    const u = userEvent.setup()
    useApp.getState().setSettings({ backupDirty: true })
    render(<NotificationBell />)

    expect(bell().getAttribute('aria-label')).toBe('Notifications: 1 thing needs your attention')
    await u.click(bell())
    expect(screen.getByText(/changed since the last export/)).toBeTruthy()

    await u.click(screen.getByText('Backup out of date'))
    expect(useNav.getState().settingsSection).toBe('backup')
    expect(useApp.getState().activity).toBe('settings')
    // And the panel closed behind it.
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('lists an alert ahead of the backup', async () => {
    const u = userEvent.setup()
    useApp.getState().setSettings({ backupDirty: true })
    useAlerts.setState({
      active: { 's1:disk': { serverId: 's1', serverName: 'web-1', kind: 'disk', value: 93, since: 1 } }
    })
    render(<NotificationBell />)
    await u.click(bell())
    const titles = screen.getAllByRole('listitem').map((li) => li.querySelector('.notice-title')?.textContent)
    expect(titles).toEqual(['web-1: Disk 93%', 'Backup out of date'])
  })

  it('hides a dismissed entry, remembers it, and brings it back on request', async () => {
    const u = userEvent.setup()
    useApp.getState().setSettings({ backupDirty: true })
    render(<NotificationBell />)
    await u.click(bell())

    await u.click(screen.getByRole('button', { name: 'Dismiss: Backup out of date' }))
    expect(screen.queryByText('Backup out of date')).toBeNull()
    expect(useApp.getState().settings.dismissedNotices).toHaveLength(1)
    expect(bell().getAttribute('aria-label')).toBe('Notifications: nothing needs your attention')

    await u.click(screen.getByRole('button', { name: 'Show 1 dismissed notice' }))
    expect(screen.getByText('Backup out of date')).toBeTruthy()
  })

  it('shows a dismissed condition again once it has cleared and returned', async () => {
    const u = userEvent.setup()
    useApp.getState().setSettings({ backupDirty: true })
    render(<NotificationBell />)
    await u.click(bell())
    await u.click(screen.getByRole('button', { name: 'Dismiss: Backup out of date' }))

    act(() => useApp.getState().setSettings({ backupDirty: false }))
    expect(useApp.getState().settings.dismissedNotices).toEqual([])
    act(() => useApp.getState().setSettings({ backupDirty: true }))
    expect(screen.getByText('Backup out of date')).toBeTruthy()
  })
})
