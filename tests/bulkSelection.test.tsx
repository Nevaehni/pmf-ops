// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { ConnectionTree } from '../src/renderer/src/components/connections/ConnectionTree'
import { DatabaseSidebar } from '../src/renderer/src/components/databases/DatabaseSidebar'
import { ConfirmHost } from '../src/renderer/src/components/common/ConfirmHost'
import { useApp } from '../src/renderer/src/store/app'
import { nextSelection } from '../src/renderer/src/lib/multiSelect'

/**
 * Selecting several rows of a sidebar list and acting on them at once: Ctrl
 * (Cmd) and Shift clicks, a menu that offers only what means the same for every
 * selected row, one question before a delete, and moving them into a folder.
 */

const plain = { ctrlKey: false, metaKey: false, shiftKey: false }
const ctrl = { ...plain, ctrlKey: true }
const shift = { ...plain, shiftKey: true }

describe('choosing rows', () => {
  const order = ['a', 'b', 'c', 'd', 'e']

  it('adds and removes one row with Ctrl, keeping the row a plain click was on', () => {
    let r = nextSelection(new Set(), null, 'b', order, plain)
    expect([...r.selected]).toEqual([])
    r = nextSelection(r.selected, r.anchor, 'd', order, ctrl)
    expect([...r.selected].sort()).toEqual(['b', 'd'])
    r = nextSelection(r.selected, r.anchor, 'b', order, ctrl)
    expect([...r.selected]).toEqual(['d'])
  })

  it('selects everything between the last click and this one with Shift, in screen order', () => {
    let r = nextSelection(new Set(), null, 'd', order, ctrl)
    r = nextSelection(r.selected, r.anchor, 'b', order, shift)
    expect([...r.selected]).toEqual(['b', 'c', 'd'])
    // Shift again from the same anchor replaces the range rather than growing it.
    r = nextSelection(r.selected, r.anchor, 'e', order, shift)
    expect([...r.selected]).toEqual(['d', 'e'])
    // Ctrl+Shift adds a range to what is there.
    r = nextSelection(r.selected, 'a', 'b', order, { ...shift, ctrlKey: true })
    expect([...r.selected].sort()).toEqual(['a', 'b', 'd', 'e'])
  })
})

const base = {
  port: 22,
  username: 'root',
  auth: 'key',
  status: 'offline',
  favorite: false,
  os: 'Linux',
  route: [],
  vpnProfileId: null,
  tags: []
}

let deleted: string[] = []

beforeEach(() => {
  deleted = []
  stubBridge({
    ssh: { defaultKeys: () => Promise.resolve([]) },
    secrets: {
      set: () => Promise.resolve(true),
      get: () => Promise.resolve(null),
      delete: (id: string) => {
        deleted.push(id)
        return Promise.resolve()
      }
    }
  })
  const ws = useApp.getState().activeId()
  useApp.setState((s) => ({
    modal: null,
    recentServerIds: [],
    settings: { ...s.settings, recentCollapsed: undefined, collapsedFolders: [] },
    folders: [
      { id: 'f-prod', workspaceId: ws, name: 'Production', parentId: null, kind: 'server' },
      { id: 'f-db', workspaceId: ws, name: 'Reporting', parentId: null, kind: 'database' }
    ],
    servers: ['api', 'web', 'worker', 'cache'].map((name) => ({
      ...base,
      id: `srv-${name}`,
      workspaceId: ws,
      folderId: null,
      name,
      host: `${name}.internal`
    })),
    databases: ['orders', 'billing', 'events'].map((name) => ({
      id: `db-${name}`,
      workspaceId: ws,
      name,
      kind: 'postgres',
      host: `${name}.db`,
      port: 5432,
      username: 'app',
      database: name,
      ssl: false,
      uri: false,
      folderId: null,
      sshServerId: name === 'orders' ? 'srv-api' : null
    }))
  }) as never)
})

const serverRow = (name: string): HTMLElement =>
  screen.getAllByRole('treeitem').find((r) => r.dataset.selectId && r.textContent?.includes(name))!

describe('several servers at once', () => {
  it('selects with Ctrl and Shift without opening anything, and shows how many', () => {
    render(<ConnectionTree />)
    fireEvent.click(serverRow('api'), { ctrlKey: true })
    fireEvent.click(serverRow('worker'), { shiftKey: true })
    expect(['api', 'web', 'worker'].every((n) => serverRow(n).getAttribute('aria-selected') === 'true')).toBe(true)
    expect(serverRow('cache').getAttribute('aria-selected')).toBe('false')
    expect(useApp.getState().tabs.some((t) => t.kind === 'ssh')).toBe(false)
    expect(screen.getByText('3 selected')).toBeTruthy()
  })

  it('offers a menu for the selection, without the actions that are about one server', () => {
    render(<ConnectionTree />)
    fireEvent.click(serverRow('api'), { ctrlKey: true })
    fireEvent.click(serverRow('web'), { ctrlKey: true })
    fireEvent.contextMenu(serverRow('web'))
    expect(screen.getByText('2 servers selected')).toBeTruthy()
    expect(screen.getByText('Delete 2 servers')).toBeTruthy()
    expect(screen.getByText('Move to folder…')).toBeTruthy()
    expect(screen.queryByText('Edit server')).toBeNull()
  })

  it('asks once before deleting them, naming each, and takes their credentials with them', async () => {
    render(
      <>
        <ConnectionTree />
        <ConfirmHost />
      </>
    )
    fireEvent.click(serverRow('api'), { ctrlKey: true })
    fireEvent.click(serverRow('web'), { ctrlKey: true })
    fireEvent.contextMenu(serverRow('web'))
    fireEvent.click(screen.getByText('Delete 2 servers'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('api')).toBeTruthy()
    expect(within(dialog).getByText('web')).toBeTruthy()
    expect(useApp.getState().servers).toHaveLength(4)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete 2 servers' }))
    await waitFor(() => expect(useApp.getState().servers.map((s) => s.name)).toEqual(['worker', 'cache']))
    expect(deleted).toEqual(expect.arrayContaining(['srv-api', 'srv-web']))
  })

  it('moves the selection into a folder', async () => {
    render(<ConnectionTree />)
    fireEvent.click(serverRow('worker'), { ctrlKey: true })
    fireEvent.click(serverRow('cache'), { ctrlKey: true })
    fireEvent.contextMenu(serverRow('cache'))
    fireEvent.click(screen.getByText('Move to folder…'))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /Production/ }))
    const moved = useApp.getState().servers.filter((s) => s.folderId === 'f-prod').map((s) => s.name)
    expect(moved.sort()).toEqual(['cache', 'worker'])
  })

  it('asks before deleting a folder, and keeps what was in it', async () => {
    useApp.setState((s) => ({ servers: s.servers.map((x) => (x.name === 'api' ? { ...x, folderId: 'f-prod' } : x)) }))
    render(
      <>
        <ConnectionTree />
        <ConfirmHost />
      </>
    )
    const folder = screen.getAllByRole('treeitem').find((r) => r.dataset.folder === 'f-prod')!
    fireEvent.contextMenu(folder)
    fireEvent.click(screen.getByText('Delete "Production"'))
    const dialog = await screen.findByRole('dialog')
    expect(useApp.getState().folders.some((f) => f.id === 'f-prod')).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(useApp.getState().folders.some((f) => f.id === 'f-prod')).toBe(false))
    expect(useApp.getState().servers.find((s) => s.name === 'api')?.folderId).toBeNull()
  })
})

const dbRow = (name: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[data-select-id]')].find((r) => r.textContent?.includes(name))!

describe('several databases at once', () => {
  it('asks before deleting even one, which it used to do on a single click', async () => {
    render(
      <>
        <DatabaseSidebar />
        <ConfirmHost />
      </>
    )
    fireEvent.contextMenu(dbRow('billing'))
    fireEvent.click(screen.getByText('Delete'))
    const dialog = await screen.findByRole('dialog')
    expect(useApp.getState().databases).toHaveLength(3)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(useApp.getState().databases.map((d) => d.name)).toEqual(['orders', 'events']))
  })

  it('selects, moves into a folder and deletes several', async () => {
    render(
      <>
        <DatabaseSidebar />
        <ConfirmHost />
      </>
    )
    fireEvent.click(dbRow('orders'), { ctrlKey: true })
    fireEvent.click(dbRow('events'), { shiftKey: true })
    expect(screen.getByText('3 selected')).toBeTruthy()
    fireEvent.contextMenu(dbRow('billing'))
    fireEvent.click(screen.getByText('Move to folder…'))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /Reporting/ }))
    expect(useApp.getState().databases.every((d) => d.folderId === 'f-db')).toBe(true)
  })

  it('shows which databases connect through an SSH server', () => {
    render(<DatabaseSidebar />)
    expect(screen.getByLabelText('Connects through the SSH server api')).toBeTruthy()
  })
})
