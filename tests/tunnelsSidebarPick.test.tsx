// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { useApp } from '../src/renderer/src/store/app'
import { useNav } from '../src/renderer/src/store/nav'
import { TunnelSidebar } from '../src/renderer/src/components/tunnels/TunnelSidebar'
import { VpnSidebar } from '../src/renderer/src/components/vpn/VpnSidebar'
import type { VpnProfile } from '../src/shared/vpn'

/**
 * Reported: "when I click my OpenVPN profile in the sidebar, it should switch
 * to that tab." The rows were labels with nothing behind them, so a click did
 * nothing and the profile stayed on a tab that was not showing.
 */

const ref = { vaultEntryId: 'v', field: 'token' as const }
let ws = ''

beforeEach(() => {
  stubBridge({})
  ws = useApp.getState().activeWorkspaceId
  const vpns: VpnProfile[] = [
    {
      id: 'ovpn',
      workspaceId: ws,
      name: 'Office OpenVPN',
      autoStart: false,
      spec: { kind: 'openvpn', configRef: ref, authMode: 'none', redirectGateway: false }
    },
    {
      id: 'ngrok',
      workspaceId: ws,
      name: 'Share dev server',
      autoStart: false,
      spec: { kind: 'ngrok', tunnels: [{ name: 'web', proto: 'http', localPort: 3000, acknowledgedExposure: false }] }
    }
  ]
  useApp.setState({
    activity: 'tunnels',
    tunnelsTab: 'tunnels',
    vpns,
    tunnels: [
      {
        id: 'pg',
        workspaceId: ws,
        name: 'Postgres primary',
        kind: 'local',
        status: 'inactive',
        serverId: null,
        listen: '127.0.0.1:15432',
        target: '10.0.0.1:5432'
      }
    ]
  })
  useNav.setState({ tunnelsPick: null })
})

const section = (label: RegExp): HTMLElement =>
  screen.getByText(label, { selector: '.tree-section-label' }).closest('.tree-section') as HTMLElement

describe('the Tunnels sidebar', () => {
  it('opens the VPN tab when a VPN profile is clicked, and marks the row', () => {
    render(<VpnSidebar />)
    fireEvent.click(screen.getByText('Office OpenVPN'))
    expect(useApp.getState().tunnelsTab).toBe('vpn')
    expect(useNav.getState().tunnelsPick?.id).toBe('ovpn')
    expect(screen.getByText('Office OpenVPN').closest('.tree-row')?.className).toMatch(/\bactive\b/)
  })

  // The tabs file ngrok under Reverse proxies. The sidebar used to put it
  // under VPN, so the counts disagreed and a click would have opened the wrong tab.
  it('lists ngrok under Reverse proxies, and opens that tab', () => {
    render(<VpnSidebar />)
    expect(within(section(/Reverse proxies/)).getByText('Share dev server')).toBeTruthy()
    expect(within(section(/^\s*VPN/)).queryByText('Share dev server')).toBeNull()
    fireEvent.click(screen.getByText('Share dev server'))
    expect(useApp.getState().tunnelsTab).toBe('frp')
  })

  it('opens the SSH tunnels tab from the keyboard too', () => {
    useApp.setState({ tunnelsTab: 'vpn' })
    render(<TunnelSidebar />)
    const row = screen.getByText('Postgres primary').closest('.tree-row') as HTMLElement
    expect(row.getAttribute('role')).toBe('button')
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(useApp.getState().tunnelsTab).toBe('tunnels')
    expect(useNav.getState().tunnelsPick?.id).toBe('pg')
  })

  it('picks the same row again as a new pick, so it scrolls to it again', () => {
    render(<VpnSidebar />)
    fireEvent.click(screen.getByText('Office OpenVPN'))
    const first = useNav.getState().tunnelsPick?.seq
    fireEvent.click(screen.getByText('Office OpenVPN'))
    expect(useNav.getState().tunnelsPick?.seq).not.toBe(first)
  })
})
