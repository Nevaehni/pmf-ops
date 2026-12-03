// @vitest-environment jsdom
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { useApp } from '../src/renderer/src/store/app'
import { useVpnProfiles } from '../src/renderer/src/components/vpn/useVpnProfiles'
import type { HostVpnClients, VpnEngineInfo, VpnProfile } from '../src/renderer/src/types'

/**
 * OpenVPN on Windows, when PMF Ops' own engine is not there.
 *
 * "Install OpenVPN" opened a download page, and a machine with OpenVPN
 * Connect installed was told OpenVPN was missing with nothing to press about
 * the client it does have. Now winget installs it from the row, the row
 * re-checks when that finishes, and a Connect user can hand the profile over.
 */

const probe = vi.fn()
const installOpenvpn = vi.fn()
const openInConnect = vi.fn()

const profile = {
  id: 'p-ovpn',
  workspaceId: 'w1',
  name: 'Office',
  spec: { kind: 'openvpn', remotes: [] }
} as unknown as VpnProfile

const missing = {
  kind: 'openvpn',
  available: false,
  bundled: false,
  reason: 'OpenVPN is not installed.'
} as unknown as VpnEngineInfo

function Row({ p }: { p: VpnProfile }): React.JSX.Element {
  return useVpnProfiles().row(p)
}

function show(clients: HostVpnClients): void {
  useApp.setState({ vpns: [profile], workspaces: [{ id: 'w1', name: 'W' }] } as never)
  stubBridge({
    platform: () => Promise.resolve('win32'),
    vpn: { probe, installOpenvpn, openInConnect, hostClients: () => Promise.resolve(clients) }
  })
  render(createElement(Row, { p: profile }))
}

beforeEach(() => {
  vi.clearAllMocks()
  probe.mockResolvedValue(missing)
})

describe('a missing OpenVPN on Windows', () => {
  it('installs with winget from the row, then checks again', async () => {
    installOpenvpn.mockResolvedValue({ ok: true })
    show({ winget: true, openVpnConnect: false })
    const button = await screen.findByRole('button', { name: 'Install OpenVPN' })
    const probesBefore = probe.mock.calls.length
    await userEvent.click(button)
    expect(installOpenvpn).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(probe.mock.calls.length).toBeGreaterThan(probesBefore))
  })

  it('keeps the download link where winget is not there', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    show({ winget: false, openVpnConnect: false })
    await userEvent.click(await screen.findByRole('button', { name: 'Install OpenVPN' }))
    expect(installOpenvpn).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalled()
  })

  it('offers OpenVPN Connect only when it is installed', async () => {
    openInConnect.mockResolvedValue({ ok: true })
    show({ winget: true, openVpnConnect: true })
    await userEvent.click(await screen.findByRole('button', { name: 'Open in OpenVPN Connect' }))
    expect(openInConnect).toHaveBeenCalledWith('p-ovpn')
  })

  it('does not offer OpenVPN Connect when it is not installed', async () => {
    show({ winget: true, openVpnConnect: false })
    await screen.findByRole('button', { name: 'Install OpenVPN' })
    expect(screen.queryByRole('button', { name: 'Open in OpenVPN Connect' })).toBeNull()
  })
})

describe('the hand-off to OpenVPN Connect', () => {
  const src = readFileSync('src/main/services/vpn/hostClients.ts', 'utf8')

  it('uses the import option Connect documents, without a shell', () => {
    expect(src).toMatch(/--import-profile=/)
    expect(src).not.toMatch(/shell:\s*true/)
  })

  it('writes the configuration only to a private run directory, and removes it again', () => {
    expect(src).toMatch(/createRunDir\(/)
    expect(src).toMatch(/writeSecretFile\(/)
    expect(src).toMatch(/disposeRunDir\(/)
    expect(src).not.toMatch(/tmpdir\(/)
  })

  it('installs only the community OpenVPN package, by exact id', () => {
    expect(src).toMatch(/OPENVPN_WINGET_ID = 'OpenVPNTechnologies\.OpenVPN'/)
    expect(src).toMatch(/'--exact'/)
  })
})
