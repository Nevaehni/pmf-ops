// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { useApp } from '../src/renderer/src/store/app'
import { WorkspacePanel } from '../src/renderer/src/components/panel/WorkspacePanel'
import { useClipHistory } from '../src/renderer/src/store/clipboardHistory'
import { sshCommandFor, serverAddress } from '../src/renderer/src/lib/sshCommand'
import type { Server } from '../src/renderer/src/types'

/**
 * "Server 2 dropped into server 1's tab: everything on screen still belongs to
 * server 1." The panel around the panes follows the FOCUSED pane: the address
 * in the viewbar, what the tab menu copies, and the views.
 */

vi.mock('../src/renderer/src/components/terminal/TerminalView', async () => {
  const React = await import('react')
  return { TerminalView: () => React.createElement('div', { 'data-term': true }) }
})

const base = {
  workspaceId: 'ws-default',
  folderId: null,
  auth: 'key',
  status: 'offline',
  tags: [],
  favorite: false,
  os: 'Linux',
  route: [],
  vpnProfileId: null,
  demo: false
} as const

const one = { ...base, id: 'srv-1', name: 'web-1', host: '10.0.0.1', port: 22, username: 'deploy' } as unknown as Server
const two = { ...base, id: 'srv-2', name: 'db-2', host: '10.0.0.2', port: 2222, username: 'admin' } as unknown as Server

const s = (): ReturnType<typeof useApp.getState> => useApp.getState()
const tabId = (): string => s().tabs[0].id

beforeEach(() => {
  stubBridge({})
  useApp.setState({
    tabs: [],
    activeTabId: null,
    tabSession: {},
    tabCwd: {},
    panes: {},
    closedTabs: [],
    servers: [one, two],
    localShells: [],
    activeWorkspaceId: 'ws-default'
  })
  useClipHistory.getState().clear()
  s().openServer('srv-1')
  s().splitPane(tabId(), 'v', { kind: 'ssh', serverId: 'srv-2' })
})

const focus = (serverId: string): void => {
  const tp = s().panes[tabId()]
  const pane = tp.panes.find((p) => p.target.kind === 'ssh' && p.target.serverId === serverId)!
  act(() => s().setActivePane(tabId(), pane.id))
}

describe('a tab holding two servers', () => {
  it('shows the focused pane’s address, and follows focus', () => {
    render(<WorkspacePanel />)
    focus('srv-2')
    expect(screen.getByRole('button', { name: 'admin@10.0.0.2:2222' })).toBeTruthy()
    focus('srv-1')
    expect(screen.getByRole('button', { name: 'deploy@10.0.0.1:22' })).toBeTruthy()
  })

  it('labels each pane with what it is connected to', () => {
    render(<WorkspacePanel />)
    expect(screen.getAllByText('web-1').length).toBeGreaterThan(0)
    expect(screen.getAllByText('db-2').length).toBeGreaterThan(0)
  })

  it('copies the focused server from the tab menu, and keeps it in the clipboard history', () => {
    render(<WorkspacePanel />)
    focus('srv-2')
    fireEvent.contextMenu(screen.getByRole('tab', { name: /web-1/ }))
    fireEvent.click(screen.getByText('Copy SSH command'))
    expect(useClipHistory.getState().entries[0]).toMatchObject({ text: 'ssh -p 2222 admin@10.0.0.2', origin: 'db-2' })
  })

  it('lists what was copied in the Clipboard view', () => {
    render(<WorkspacePanel />)
    focus('srv-1')
    fireEvent.click(screen.getByRole('button', { name: 'deploy@10.0.0.1:22' }))
    fireEvent.click(screen.getByRole('button', { name: /Clipboard/ }))
    expect(screen.getByText('deploy@10.0.0.1:22', { selector: 'code' })).toBeTruthy()
  })

  it('has no Clipboard view when clipboard history is off', () => {
    act(() => s().setSettings({ clipboardHistory: false }))
    render(<WorkspacePanel />)
    expect(screen.queryByRole('button', { name: /Clipboard/ })).toBeNull()
  })
})

describe('the SSH command for a server', () => {
  it('adds the port only when it is not 22, and the jump chain as -J', () => {
    expect(sshCommandFor(one)).toBe('ssh deploy@10.0.0.1')
    expect(sshCommandFor(two)).toBe('ssh -p 2222 admin@10.0.0.2')
    const jumped = {
      ...one,
      route: [{ id: 'h', label: 'bastion', host: 'bastion.example', port: 2200, username: 'jump', auth: 'key' }]
    } as Server
    expect(sshCommandFor(jumped)).toBe('ssh -J jump@bastion.example:2200 deploy@10.0.0.1')
  })

  it('has none for a cloud server, which has no address of its own', () => {
    expect(sshCommandFor({ ...one, host: '', cloud: { provider: 'aws' } } as unknown as Server)).toBeNull()
  })

  it('brackets an IPv6 address before a port', () => {
    expect(serverAddress({ username: 'u', host: '::1', port: 22 })).toBe('u@[::1]:22')
  })
})
