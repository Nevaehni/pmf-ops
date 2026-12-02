// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { ConnectionTree } from '../src/renderer/src/components/connections/ConnectionTree'
import { useApp } from '../src/renderer/src/store/app'

/**
 * Several workspaces in one view: the Connections tree lists each chosen
 * workspace's connections under its own header. Hidden and locked workspaces
 * never join the view.
 */

const base = {
  port: 22,
  username: 'root',
  auth: 'key',
  status: 'offline',
  favorite: false,
  os: 'Linux',
  route: [],
  vpnProfileId: null,
  tags: [],
  folderId: null
}

const ws = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  color: 'green',
  hidden: false,
  locked: false,
  hasPassword: false,
  ...extra
})

beforeEach(() => {
  stubBridge({
    ssh: { defaultKeys: () => Promise.resolve([]) },
    secrets: { set: () => Promise.resolve(true), get: () => Promise.resolve(null), delete: () => Promise.resolve() }
  })
  useApp.setState((s) => ({
    workspaces: [
      ws('w1', 'Prod'),
      ws('w2', 'Staging'),
      ws('w3', 'Secret', { hidden: true }),
      ws('w4', 'Vaulted', { hasPassword: true, locked: true })
    ],
    unlockedWorkspaces: [],
    activeWorkspaceId: 'w1',
    tabs: [],
    activeTabId: null,
    recentServerIds: [],
    folders: [{ id: 'f-web', workspaceId: 'w2', name: 'Web', parentId: null, kind: 'server' }],
    servers: [
      { ...base, id: 's1', workspaceId: 'w1', name: 'prod-db', host: '10.0.0.1' },
      { ...base, id: 's2', workspaceId: 'w2', name: 'stage-web', host: '10.0.1.1', folderId: 'f-web' },
      { ...base, id: 's3', workspaceId: 'w3', name: 'hidden-box', host: '10.0.2.1' },
      { ...base, id: 's4', workspaceId: 'w4', name: 'vault-box', host: '10.0.3.1' }
    ],
    settings: { ...s.settings, workspaceView: [], collapsedFolders: [], connectionsCollapsed: undefined }
  }) as never)
})

describe('the view', () => {
  it('is the active workspace alone by default', () => {
    expect(useApp.getState().viewIds()).toEqual(['w1'])
    expect(useApp.getState().viewServers().map((s) => s.id)).toEqual(['s1'])
  })

  it('adds and removes a workspace', () => {
    useApp.getState().toggleWorkspaceInView('w2')
    expect(useApp.getState().viewIds()).toEqual(['w1', 'w2'])
    expect(useApp.getState().viewServers().map((s) => s.id)).toEqual(['s1', 's2'])
    useApp.getState().toggleWorkspaceInView('w2')
    expect(useApp.getState().viewIds()).toEqual(['w1'])
  })

  it('refuses hidden and locked workspaces, and drops ones that become so', () => {
    useApp.getState().toggleWorkspaceInView('w3')
    useApp.getState().toggleWorkspaceInView('w4')
    expect(useApp.getState().viewIds()).toEqual(['w1'])

    // Unlocked, it can join; locked again, it leaves and stays out.
    useApp.setState({ unlockedWorkspaces: ['w4'] })
    useApp.getState().toggleWorkspaceInView('w4')
    expect(useApp.getState().viewIds()).toEqual(['w1', 'w4'])
    useApp.getState().lockWorkspace('w4')
    expect(useApp.getState().viewIds()).toEqual(['w1'])
    useApp.setState({ unlockedWorkspaces: ['w4'] })
    expect(useApp.getState().viewIds()).toEqual(['w1'])

    // A workspace hidden after it joined is not shown either.
    useApp.getState().toggleWorkspaceInView('w2')
    useApp.getState().toggleWorkspaceHidden('w2')
    expect(useApp.getState().viewIds()).toEqual(['w1'])
  })

  it('keeps the group when switching inside it, and resets when switching outside', () => {
    useApp.getState().toggleWorkspaceInView('w2')
    useApp.getState().setWorkspace('w2')
    expect(useApp.getState().activeWorkspaceId).toBe('w2')
    expect(useApp.getState().viewIds()).toEqual(['w1', 'w2'])

    useApp.getState().setWorkspace('w3')
    expect(useApp.getState().viewIds()).toEqual(['w3'])
  })
})

describe('the Connections tree', () => {
  it('groups connections by workspace when several are shown', () => {
    useApp.getState().toggleWorkspaceInView('w2')
    render(<ConnectionTree />)
    const trees = screen.getAllByRole('tree')
    expect(trees.map((t) => t.getAttribute('aria-label'))).toEqual(['Prod', 'Staging'])
    expect(trees[0].textContent).toContain('prod-db')
    expect(trees[1].textContent).toContain('Web')
    expect(trees[1].textContent).toContain('stage-web')
    expect(screen.queryByText('hidden-box')).toBeNull()
    expect(screen.queryByText('vault-box')).toBeNull()
  })

  it('shows no group headers for a single workspace', () => {
    render(<ConnectionTree />)
    expect(screen.queryByText('Staging')).toBeNull()
    expect(screen.getAllByRole('tree')).toHaveLength(1)
  })

  it('makes a row’s workspace the active one when it is opened', async () => {
    const u = userEvent.setup()
    useApp.getState().toggleWorkspaceInView('w2')
    render(<ConnectionTree />)
    await u.click(screen.getByText('stage-web'))
    expect(useApp.getState().activeWorkspaceId).toBe('w2')
    expect(useApp.getState().viewIds()).toEqual(['w1', 'w2'])
  })
})
