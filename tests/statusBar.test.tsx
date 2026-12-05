// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { StatusBar } from '../src/renderer/src/components/layout/StatusBar'
import { ActivityBar } from '../src/renderer/src/components/layout/ActivityBar'
import { useAlerts } from '../src/renderer/src/store/alerts'
import { useApp } from '../src/renderer/src/store/app'
import { useFleetStatus } from '../src/renderer/src/store/fleetStatus'
import { useNav } from '../src/renderer/src/store/nav'

// The status bar, rendered — the third component in this suite and the one that
// is here to show the harness is not shaped around DockerPanel.
//
// It is also where a real defect lived. The alert chip's tooltip used to build
// its label with a ternary over two kinds; when `disk` became a third
// AlertKind, every disk alert arrived in the status bar labelled "Memory". The
// fix was `LABEL[a.kind]` — a Record, so a fourth kind is a type error rather
// than a mislabelled alarm — and the comment in StatusBar.tsx says so. Nothing
// tested it: the tooltip is a string built during render, which is exactly what
// a readFileSync-and-regex test cannot evaluate.

/** One active alert, in the shape store/alerts.ts keys them by. */
function raise(kind: 'cpu' | 'ram' | 'disk', value: number): void {
  useAlerts.setState({
    active: {
      [`s1:${kind}`]: { serverId: 's1', serverName: 'web-1', kind, value, since: Date.now() }
    }
  })
}

const chip = (): HTMLElement => screen.getByRole('button', { name: /alert/ })

describe('StatusBar', () => {
  it('labels a disk alert "Disk", not "Memory"', () => {
    stubBridge({})
    raise('disk', 91)

    render(<StatusBar />)

    expect(chip().getAttribute('title')).toContain('web-1: Disk 91%')
    expect(chip().getAttribute('title')).not.toContain('Memory')
  })

  it('still labels the other two kinds correctly', () => {
    stubBridge({})
    useAlerts.setState({
      active: {
        's1:ram': { serverId: 's1', serverName: 'web-1', kind: 'ram', value: 88, since: Date.now() },
        's2:cpu': { serverId: 's2', serverName: 'db-1', kind: 'cpu', value: 97, since: Date.now() }
      }
    })

    render(<StatusBar />)

    const title = chip().getAttribute('title') ?? ''
    expect(title).toContain('web-1: Memory 88%')
    expect(title).toContain('db-1: CPU 97%')
    expect(chip().textContent).toContain('2 alerts')
  })

  // The negative case matters as much: a bar that always shows a chip cannot
  // tell you anything by showing one. This is also the assertion that proves
  // the previous test's store writes were rolled back rather than inherited.
  it('shows no alert chip when nothing is alerting', () => {
    stubBridge({})

    render(<StatusBar />)

    expect(screen.queryByRole('button', { name: /alert/ })).toBeNull()
    // ...and the pristine store really is pristine.
    expect(useAlerts.getState().list()).toEqual([])
  })

  it('renders the active workspace, and no tab count when nothing is open', () => {
    stubBridge({})
    useApp.setState({ tabs: [] })

    render(<StatusBar />)

    expect(document.body.textContent).toContain('Personal')
    expect(screen.queryByRole('button', { name: /open tab/ })).toBeNull()
  })

  it("counts this workspace's open tabs, and takes you to them", () => {
    stubBridge({})
    const ws = useApp.getState().activeWorkspace().id
    const tab = (id: string, workspaceId: string) => ({ id, workspaceId, title: id }) as never
    useApp.setState({ tabs: [tab('api-01', ws), tab('bash', ws), tab('elsewhere', 'other-ws')], activity: 'monitor', activeTabId: null })

    render(<StatusBar />)

    const chip = screen.getByRole('button', { name: /2 open tabs/ })
    expect(chip.getAttribute('title')).toContain('api-01\nbash')
    chip.click()
    expect(useApp.getState().activity).toBe('connections')
    expect(useApp.getState().activeTabId).toBe('api-01')
  })

  // The sampler warning is the other thing this bar is responsible for saying,
  // and it is the one an operator most needs: an alert count of zero means
  // nothing when the thing that counts them has stopped.
  it('warns when background checking is enabled but not running', () => {
    stubBridge({})
    useApp.getState().setSettings({ fleetSamplingEnabled: true })
    useFleetStatus.getState().setStatus({
      running: false,
      idleReason: 'vault-locked',
      targetCount: 3,
      vaultBlockedCount: 3
    })

    render(<StatusBar />)

    expect(screen.getByRole('button', { name: /Checks paused/ })).toBeTruthy()
  })

  // The chip's tooltip has always named its destination. Its click did not go
  // there: `setActivity('settings')` opens Settings on whichever page was last
  // shown, so pressing "Backup out of date" while Appearance was the last page
  // landed on Appearance. A pointer that opens the wrong page teaches the user
  // the button is broken.
  it('lands on Backup & Restore, not on whatever Settings page was last open', () => {
    stubBridge({})
    useNav.setState({ settingsSection: 'appearance' })
    useApp.getState().setSettings({ backupDirty: true })

    render(<StatusBar />)
    fireEvent.click(screen.getByRole('button', { name: /Backup out of date/ }))

    expect(useApp.getState().activity).toBe('settings')
    expect(useNav.getState().settingsSection).toBe('backup')
  })

  // The user knows, and hid the reminder from Settings, Backup: the chip goes,
  // the backup page still says it.
  it('leaves the chip out once the user has hidden it', () => {
    stubBridge({})
    useApp.getState().setSettings({ backupDirty: true, backupDirtyChip: false })
    render(<StatusBar />)
    expect(screen.queryByRole('button', { name: /Backup out of date/ })).toBeNull()
  })

  // These three used to be static: "local ok", "Online" and a Bell, drawn with
  // no data behind them and no handler. A chip that always says "ok" cannot
  // tell you anything by saying it.
  it('draws no chip that has no data behind it', () => {
    stubBridge({})

    render(<StatusBar />)

    expect(document.body.textContent).not.toMatch(/\blocal\b/)
    expect(document.body.textContent).not.toMatch(/\bok\b/)
  })

  it('reads the network state from the OS and follows it', () => {
    stubBridge({})
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)

    render(<StatusBar />)
    expect(document.body.textContent).toContain('Online')

    onLine.mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(document.body.textContent).toContain('Offline')
    expect(document.body.textContent).not.toContain('Online')
    expect(document.querySelector('.statusbar .state-dot.is-alarm')).not.toBeNull()

    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(document.body.textContent).toContain('Online')
    onLine.mockRestore()
  })

  it('opens the alert inbox from the bell', () => {
    stubBridge({})

    render(<StatusBar />)
    fireEvent.click(screen.getByRole('button', { name: 'Alert inbox' }))

    expect(useApp.getState().activity).toBe('monitor')
    expect(useNav.getState().monitorTab).toBe('alerts')
  })

  // While something is alerting, the alert chip is the way in, and the bell
  // steps aside so there are not two buttons to one page.
  it('hides the bell while the alert chip is showing', () => {
    stubBridge({})
    raise('cpu', 97)

    render(<StatusBar />)

    expect(chip()).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Alert inbox' })).toBeNull()
  })
})

// Same signal, second surface. `settings.backupDirty` used to raise a red dot
// on the activity bar's Settings button too, and even with its meaning in the
// tooltip it read as "something somewhere in Settings is wrong". It moved to
// the bell in the title bar (tests/notificationBell.test.tsx), which says what
// and why; the Settings button is just Settings now.
describe('ActivityBar', () => {
  const settingsBtn = (): HTMLElement => screen.getByRole('button', { name: /^Settings/ })

  it('carries no dot for a stale backup', () => {
    stubBridge({})
    useApp.getState().setSettings({ backupDirty: true })

    render(<ActivityBar />)

    expect(settingsBtn().getAttribute('title')).toBe('Settings')
    expect(settingsBtn().querySelector('.activity-badge')).toBeNull()
  })
})

describe('StatusBar: tunnels and VPNs beside Online', () => {
  it('shows nothing while nothing runs', async () => {
    stubBridge({ tunnel: { list: async () => [] }, vpn: { list: async () => [] } })
    render(<StatusBar />)
    await act(async () => {})
    expect(screen.queryByText(/tunnel/i)).toBeNull()
    expect(screen.queryByText(/VPN/)).toBeNull()
  })

  it('counts running tunnels', async () => {
    useApp.setState({
      tunnels: [{ id: 't1', workspaceId: 'w', name: 'db-forward', kind: 'local', status: 'active', serverId: null, listen: '', target: '' }]
    })
    stubBridge({
      tunnel: {
        list: async () => [
          { id: 't1', state: 'active', connections: 0, listenPort: 5433 },
          { id: 't2', state: 'stopped', connections: 0 }
        ]
      },
      vpn: { list: async () => [] }
    })
    render(<StatusBar />)
    await act(async () => {})
    const tunnels = screen.getByText('1 tunnel').closest('button')!
    expect(tunnels.getAttribute('title')).toContain('db-forward (:5433)')
  })
})

// The VPN spot stays while the VPN is off, so it can turn it on: a list of the
// workspace's VPNs with Connect and Disconnect, without going to Tunnels.
describe('StatusBar: VPN quick connect', () => {
  const office = (): void => {
    const ws = useApp.getState().activeId()
    useApp.setState({
      vpns: [{ id: 'v1', workspaceId: ws, name: 'Office', autoStart: false, spec: { kind: 'wireguard' } } as never]
    })
  }

  it('says the VPN is off, and connects from the list', async () => {
    office()
    const start = vi.fn(async () => ({ ok: true }))
    stubBridge({ tunnel: { list: async () => [] }, vpn: { list: async () => [], start } })
    render(<StatusBar />)
    await act(async () => {})

    const chip = screen.getByText('VPN off').closest('button')!
    expect(chip.className).toContain('is-off')
    fireEvent.click(chip)
    const list = screen.getByRole('dialog', { name: 'VPN' })
    expect(list.textContent).toContain('Office')
    expect(list.textContent).toContain('WireGuard, off')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Connect' })))
    expect(start).toHaveBeenCalledWith('v1')
  })

  it('names a VPN that is up, turns amber when it passes no traffic, and asks before cutting live sessions', async () => {
    office()
    const stop = vi.fn(async () => ({ ok: true }))
    stubBridge({
      tunnel: { list: async () => [] },
      vpn: {
        list: async () => [{ id: 'v1', kind: 'wireguard', state: 'degraded', restarts: 0 }],
        dependents: async () => [{ id: 's1', kind: 'ssh', name: 'web-1', live: true }],
        stop
      }
    })
    render(<StatusBar />)
    await act(async () => {})

    const chip = screen.getByText('Office').closest('button')!
    expect(chip.className).toContain('is-trouble')
    fireEvent.click(chip)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Disconnect' })))
    expect(stop).not.toHaveBeenCalled()
    expect(screen.getByText('1 session is using this VPN.')).toBeTruthy()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Stop anyway' })))
    expect(stop).toHaveBeenCalledWith('v1', false)
  })

  it('opens the VPN page from the list', async () => {
    office()
    stubBridge({ tunnel: { list: async () => [] }, vpn: { list: async () => [] } })
    render(<StatusBar />)
    await act(async () => {})
    fireEvent.click(screen.getByText('VPN off').closest('button')!)
    fireEvent.click(screen.getByRole('button', { name: 'Manage VPNs' }))
    expect(useApp.getState().activity).toBe('tunnels')
    expect(useApp.getState().tunnelsTab).toBe('vpn')
  })
})
