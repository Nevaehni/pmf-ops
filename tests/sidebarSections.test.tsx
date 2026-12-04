// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { ConnectionTree } from '../src/renderer/src/components/connections/ConnectionTree'
import { SidebarSettings } from '../src/renderer/src/components/settings/SidebarSettings'
import { useApp } from '../src/renderer/src/store/app'

/**
 * "An option to also close the connection dropdowns", and "settings checkboxes
 * to show or hide sidebar sections".
 *
 * Favorites and Connections now fold like Recent and This Machine already did,
 * folders stay folded across a remount (they were the tree's own state, so a
 * restart opened every one of them again), and Settings can switch each section
 * off.
 */

const base = {
  port: 22,
  username: 'root',
  auth: 'key',
  status: 'offline',
  os: 'Linux',
  route: [],
  vpnProfileId: null,
  tags: []
}

function seed(): void {
  const ws = useApp.getState().activeId()
  useApp.setState((s) => ({
    recentServerIds: ['srv-a'],
    settings: {
      ...s.settings,
      recentCollapsed: undefined,
      favoritesCollapsed: undefined,
      connectionsCollapsed: undefined,
      collapsedFolders: undefined,
      hiddenSidebarSections: undefined
    },
    folders: [{ id: 'f-prod', workspaceId: ws, name: 'Production', parentId: null, kind: 'server' }],
    servers: [
      { ...base, id: 'srv-a', workspaceId: ws, folderId: 'f-prod', name: 'api', host: '10.0.0.1', favorite: true },
      { ...base, id: 'srv-b', workspaceId: ws, folderId: null, name: 'db', host: '10.0.0.2', favorite: false }
    ]
  }) as never)
}

beforeEach(() => {
  stubBridge({})
  seed()
})

const folderRow = (): HTMLElement | undefined =>
  screen.queryAllByRole('treeitem').find((r) => r.dataset.folder === 'f-prod')

describe('folding', () => {
  it('keeps a folded folder folded after the tree is mounted again', async () => {
    const u = userEvent.setup()
    const first = render(<ConnectionTree />)
    await u.click(folderRow()!)
    expect(folderRow()!.getAttribute('aria-expanded')).toBe('false')
    expect(useApp.getState().settings.collapsedFolders).toEqual(['f-prod'])
    first.unmount()

    render(<ConnectionTree />)
    expect(folderRow()!.getAttribute('aria-expanded')).toBe('false')
  })

  it('shows a match inside a folded folder while searching', async () => {
    const u = userEvent.setup()
    useApp.setState((s) => ({ settings: { ...s.settings, collapsedFolders: ['f-prod'] } }))
    render(<ConnectionTree />)
    await u.type(screen.getByPlaceholderText(/search/i), 'api')
    expect(screen.getAllByRole('treeitem').some((r) => r.dataset.key === 'srv:srv-a')).toBe(true)
    // Searching opens it for the search only; the saved state is untouched.
    expect(useApp.getState().settings.collapsedFolders).toEqual(['f-prod'])
  })

  it('folds Favorites and Connections from their headers', async () => {
    const u = userEvent.setup()
    render(<ConnectionTree />)
    await u.click(screen.getByRole('button', { name: /favorites/i }))
    expect(useApp.getState().settings.favoritesCollapsed).toBe(true)
    expect(screen.queryAllByRole('treeitem').some((r) => r.dataset.key === 'fav:srv-a')).toBe(false)

    await u.click(screen.getByRole('button', { name: /^connections$/i }))
    expect(useApp.getState().settings.connectionsCollapsed).toBe(true)
    expect(folderRow()).toBeUndefined()
  })

  it('collapses and expands every folder from the menu', async () => {
    const u = userEvent.setup()
    render(<ConnectionTree />)
    folderRow()!.focus()
    await u.keyboard('{Shift>}{F10}{/Shift}')
    await u.click(screen.getByText('Collapse all folders'))
    expect(useApp.getState().settings.collapsedFolders).toEqual(['f-prod'])
    folderRow()!.focus()
    await u.keyboard('{Shift>}{F10}{/Shift}')
    await u.click(screen.getByText('Expand all folders'))
    expect(useApp.getState().settings.collapsedFolders).toEqual([])
  })
})

describe('switching sections off', () => {
  it('hides exactly the sections Settings switched off', async () => {
    const u = userEvent.setup()
    render(
      <>
        <SidebarSettings />
        <ConnectionTree />
      </>
    )
    await u.click(screen.getByRole('switch', { name: 'Show Favorites' }))
    expect(useApp.getState().settings.hiddenSidebarSections).toEqual(['favorites'])
    expect(screen.queryByRole('tree', { name: /favorites/i })).toBeNull()
    // The rest is untouched.
    expect(screen.getByRole('tree', { name: /connections/i })).toBeTruthy()

    await u.click(screen.getByRole('switch', { name: 'Show Favorites' }))
    expect(useApp.getState().settings.hiddenSidebarSections).toEqual([])
    expect(screen.getByRole('tree', { name: /favorites/i })).toBeTruthy()
  })

  it('says so, with the way back, when every section is off', () => {
    useApp.setState((s) => ({
      settings: { ...s.settings, hiddenSidebarSections: ['thisMachine', 'favorites', 'connections', 'recent'] }
    }))
    render(<ConnectionTree />)
    expect(screen.getByText(/every section of this sidebar is switched off/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /choose sections/i })).toBeTruthy()
  })

  it('hides a section from its own right-click menu, and shows it again from the top', async () => {
    const u = userEvent.setup()
    render(<ConnectionTree />)
    // Recent, by its header.
    await u.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: /recent/i }) })
    await u.click(screen.getByText('Hide Recent'))
    expect(useApp.getState().settings.hiddenSidebarSections).toEqual(['recent'])
    expect(screen.queryByRole('button', { name: /^recent$/i })).toBeNull()

    // The way back is on screen, not only in Settings.
    await u.click(screen.getByRole('button', { name: /1 section hidden/i }))
    await u.click(screen.getByText('Show Recent'))
    expect(useApp.getState().settings.hiddenSidebarSections).toEqual([])
    expect(screen.queryByRole('button', { name: /section hidden/i })).toBeNull()
  })

  it('offers hidden sections back from any other section header', async () => {
    const u = userEvent.setup()
    useApp.setState((s) => ({ settings: { ...s.settings, hiddenSidebarSections: ['favorites'] } }))
    render(<ConnectionTree />)
    await u.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: /^connections$/i }) })
    await u.click(screen.getByText('Show Favorites'))
    expect(useApp.getState().settings.hiddenSidebarSections).toEqual([])
  })
})
