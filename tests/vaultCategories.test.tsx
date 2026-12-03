// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { VaultSidebar } from '../src/renderer/src/components/vault/VaultSidebar'
import { VaultView } from '../src/renderer/src/components/vault/VaultView'
import { useVault } from '../src/renderer/src/store/vault'
import { useApp } from '../src/renderer/src/store/app'
import { VAULT_CATEGORIES, VAULT_CREATABLE_KINDS, vaultCategoryOf, vpnEngineOf, type VaultKind } from '../src/shared/vault'

// Reported: an imported OpenVPN profile showed as a "Login", with SSH key tools
// and a public key box, and the sidebar was one flat list.

const e = (id: string, name: string, kind: VaultKind, extra: Record<string, unknown> = {}) => ({
  id, name, kind, workspaceId: 'w1', url: '', username: '', password: '', notes: '', tags: [], fields: [], createdAt: '', updatedAt: '', ...extra
})
const ENTRIES = [
  e('a', 'github', 'login'),
  e('b', 'deploy key', 'sshkey'),
  e('c', 'office vpn', 'vpn', { tags: ['vpn', 'openvpn'], privateKey: 'client\nremote vpn.example.com 1194', username: 'seb', password: 'pw' }),
  e('d', 'orders db', 'database')
]

beforeEach(() => {
  localStorage.clear()
  // Status never settles, so the entries set below are what the views show.
  stubBridge({
    vault: {
      status: () => new Promise(() => {}),
      list: () => new Promise(() => {}),
      bioSupport: async () => ({ available: false, kind: 'none' }),
      bioEnabled: async () => false,
      bioScope: async () => null
    }
  } as never)
  useVault.setState({ unlocked: true, exists: true, stage: 'open', query: '', selectedId: null, draftNew: null, entries: ENTRIES } as never)
  useApp.setState((s) => ({ workspaces: [], activeWorkspaceId: 'w1', settings: { ...s.settings, workspaceView: [] } }) as never)
})

describe('vault categories', () => {
  it('put every kind in exactly one category, and VPN profiles under VPN', () => {
    const all = VAULT_CATEGORIES.flatMap((c) => c.kinds)
    expect(new Set(all).size).toBe(all.length)
    expect(vaultCategoryOf('vpn')).toBe('vpn')
    expect(vaultCategoryOf('sshkey')).toBe('keys')
    expect(VAULT_CREATABLE_KINDS).not.toContain('vpn')
    expect(vpnEngineOf({ kind: 'vpn', tags: ['vpn', 'openvpn'] })).toBe('openvpn')
  })

  it('group the sidebar, and fold and unfold, remembered', () => {
    render(<VaultSidebar />)
    const headers = screen.getAllByRole('button', { expanded: true }).map((b) => b.textContent)
    expect(headers).toEqual(['Logins1', 'Keys1', 'Databases1', 'VPN1'])
    expect(screen.getByText('OpenVPN')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /VPN/ }))
    expect(screen.queryByText('office vpn')).toBeNull()
    expect(localStorage.getItem('pmf-ops.vault.foldedCategories')).toBe('["vpn"]')
    fireEvent.click(screen.getByRole('button', { name: /VPN/ }))
    expect(screen.getByText('office vpn')).toBeTruthy()
  })

  it('open a folded category while searching', () => {
    localStorage.setItem('pmf-ops.vault.foldedCategories', '["vpn"]')
    useVault.setState({ query: 'office' })
    render(<VaultSidebar />)
    expect(screen.getByText('office vpn')).toBeTruthy()
  })
})

describe('a VPN profile in the vault', () => {
  it('shows as a VPN profile, with its configuration and no SSH key tools', () => {
    useVault.setState({ selectedId: 'c' })
    render(<VaultView />)
    const kind = screen.getByDisplayValue(/VPN profile · OpenVPN/) as HTMLSelectElement
    expect(kind.disabled).toBe(true)
    expect(screen.getByText('OpenVPN configuration')).toBeTruthy()
    expect(screen.getByText('VPN username')).toBeTruthy()
    expect(screen.queryByText('Public key')).toBeNull()
    expect(screen.queryByRole('button', { name: /Generate/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Open in Tunnels/ })).toBeTruthy()
  })
})

describe('New entry', () => {
  it('asks what to store, grouped, and starts that kind', () => {
    render(<VaultView />)
    fireEvent.click(screen.getByRole('button', { name: /New entry/ }))
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText('Keys')).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitem', { name: /^Database/ }))
    expect(useVault.getState().draftNew?.kind).toBe('database')
    expect(screen.getByText('Host')).toBeTruthy()
  })
})
