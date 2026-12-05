// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { DbImport } from '../src/renderer/src/components/databases/DbImport'
import { useApp } from '../src/renderer/src/store/app'
import { useToasts } from '../src/renderer/src/store/toast'
import { useVault } from '../src/renderer/src/store/vault'
import type { DbImportScanResult, FoundDbConnection } from '../src/shared/dbImport'

// The import dialog: one list for both apps, the right rows ticked, and an
// import that makes records without opening a tab for each, puts them in
// folders, turns a shared SSH tunnel into one server, and tells main which
// record each found password belongs to.

const row = (over: Partial<FoundDbConnection> & Pick<FoundDbConnection, 'key' | 'name'>): FoundDbConnection => ({
  source: 'dbeaver',
  origin: 'General',
  folder: [],
  kind: 'postgres',
  engine: 'PostgreSQL',
  host: 'pg.internal',
  port: 5432,
  database: 'app',
  username: 'app',
  ssl: false,
  hasPassword: true,
  ssh: null,
  skip: null,
  notes: [],
  ...over
})

const BASTION = { host: 'bastion.example.com', port: 2222, username: 'deploy' }

const ROWS: FoundDbConnection[] = [
  // Listed first, and with less to give than Orders below: the tunnel's server
  // must still be set up from Orders, which has a key file.
  row({
    key: 'dbeaver-1',
    name: 'Shop',
    kind: 'mysql',
    engine: 'MariaDB',
    host: 'shop.internal',
    port: 3306,
    database: 'shop',
    hasPassword: false,
    notes: ['no-password'],
    ssh: { ...BASTION, auth: 'password', hasSecret: false }
  }),
  row({
    key: 'dbeaver-2',
    name: 'Orders',
    folder: ['Production', 'EU'],
    database: 'orders',
    ssh: { ...BASTION, auth: 'key', keyPath: '/home/me/.ssh/id_ed25519', hasSecret: true }
  }),
  row({ key: 'dbeaver-3', name: 'Legacy ERP', kind: null, engine: 'Oracle', skip: { code: 'engine', engine: 'Oracle' } }),
  row({
    key: 'heidisql-4',
    source: 'heidisql',
    origin: 'the registry',
    name: 'Local MySQL',
    kind: 'mysql',
    engine: 'MySQL',
    host: '127.0.0.1',
    port: 3307,
    database: '',
    username: 'root'
  }),
  row({ key: 'heidisql-5', source: 'heidisql', origin: 'the registry', name: 'Reporting', host: 'reports.internal', database: 'reports' })
]

const SCAN: DbImportScanResult = {
  ok: true,
  token: 'tok-1',
  sources: [
    { source: 'dbeaver', state: 'found', origins: ['General'] },
    { source: 'heidisql', state: 'found', origins: ['the registry'] }
  ],
  connections: ROWS
}

function bridge(over: Record<string, unknown> = {}) {
  const calls: string[] = []
  const api = {
    scan: vi.fn(async (_req: { pick?: boolean; token?: string }): Promise<DbImportScanResult> => SCAN),
    commit: vi.fn(async (_req: unknown) => {
      calls.push('commit')
      return { ok: true, stored: 3, failed: [] as string[] }
    }),
    discard: vi.fn(async (_token: string) => undefined),
    touch: vi.fn(async (_token: string) => true),
    ...over
  }
  const save = vi.fn(async () => {
    calls.push('save')
  })
  stubBridge({ dbImport: api, data: { save } })
  useVault.setState({ exists: false })
  return { ...api, save, calls }
}

const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name) })
const messages = () => useToasts.getState().toasts.map((t) => t.message)

/** Reporting is already here, so it is listed but not ticked. */
function addReporting(): string {
  return useApp.getState().addDatabase(
    {
      name: 'Reporting (mine)',
      kind: 'postgres',
      host: 'REPORTS.internal',
      port: 5432,
      username: 'app',
      database: 'reports',
      ssl: false,
      uri: false,
      folderId: null,
      sshServerId: null,
      vpnProfileId: null,
      container: null
    },
    { open: false }
  )
}

/** The dialog asks which app first, and looks nowhere until it is told. */
async function choose(app: 'DBeaver' | 'HeidiSQL' = 'DBeaver'): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${app}`) }))
}

describe('the database import dialog', () => {
  it('asks which app to import from before reading anything, then reads only that one', async () => {
    const api = bridge()
    render(<DbImport />)
    await screen.findByText(/Nothing is read until you choose/)
    expect(api.scan).not.toHaveBeenCalled()
    await choose('HeidiSQL')
    await screen.findByText('Orders')
    expect(api.scan).toHaveBeenCalledWith({ source: 'heidisql' })
  })

  it('says which SSH server a connection goes through, and whether it is already saved', async () => {
    bridge()
    render(<DbImport />)
    await choose()
    await screen.findByText('Orders')
    expect(box('Orders').textContent).toContain('Through the SSH server bastion.example.com')
    expect(box('Orders').textContent).toContain('Not in your Connections: will be added')
    expect(screen.getByText(/connections go through an SSH server/)).toBeTruthy()
  })

  it('lists both apps, ticks what is new and can be imported, and says why the rest is not', async () => {
    bridge()
    addReporting()
    render(<DbImport />)
    await choose()
    await screen.findByText('Orders')

    expect(screen.getByText('3 connections, in General')).toBeTruthy()
    expect(screen.getByText('2 connections, in the registry')).toBeTruthy()

    expect(box('Shop').getAttribute('aria-checked')).toBe('true')
    expect(box('Orders').getAttribute('aria-checked')).toBe('true')
    expect(box('Local MySQL').getAttribute('aria-checked')).toBe('true')
    expect(box('Reporting').getAttribute('aria-checked')).toBe('false')
    expect(box('Reporting').textContent).toContain('already added')
    expect(box('Legacy ERP').getAttribute('aria-checked')).toBe('false')
    expect(box('Legacy ERP').getAttribute('aria-disabled')).toBe('true')
    expect(box('Legacy ERP').textContent).toContain("PMF Ops can't connect to Oracle")
    expect(box('Shop').textContent).toContain('no saved password')
    expect(box('Orders').textContent).toContain('Production / EU / ')

    // What cannot be imported cannot be ticked, by click or by Select all.
    fireEvent.click(box('Legacy ERP'))
    expect(box('Legacy ERP').getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Select none' }))
    expect(screen.getByRole('button', { name: 'Import' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    expect(box('Legacy ERP').getAttribute('aria-checked')).toBe('false')
    expect(box('Reporting').getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(box('Reporting'), { key: ' ' })
    expect(box('Reporting').getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('button', { name: 'Import 3' })).toBeTruthy()
  })

  it('imports into folders, opens no tabs, makes one server per tunnel, and maps every password', async () => {
    const api = bridge()
    useApp.setState({ modal: 'import-db' })
    const before = useApp.getState()
    const { unmount } = render(<DbImport />)
    await choose()
    await screen.findByText('Orders')
    fireEvent.click(screen.getByRole('button', { name: 'Import 4' }))
    await waitFor(() => expect(api.commit).toHaveBeenCalled())
    await waitFor(() => expect(useApp.getState().modal).toBeNull())

    const s = useApp.getState()
    const db = (name: string) => {
      const d = s.databases.find((x) => x.name === name)
      if (!d) throw new Error(`no database ${name}`)
      return d
    }
    expect(s.openDatabaseIds).toEqual(before.openDatabaseIds)
    expect(s.activeDatabaseId).toBe(before.activeDatabaseId)

    const folder = (name: string, kind: string) => s.folders.find((f) => f.name === name && f.kind === kind)
    const dbeaver = folder('Imported from DBeaver', 'database')
    const production = s.folders.find((f) => f.name === 'Production' && f.parentId === dbeaver?.id)
    const eu = s.folders.find((f) => f.name === 'EU' && f.parentId === production?.id)
    expect(eu).toBeTruthy()
    expect(db('Orders').folderId).toBe(eu?.id)
    expect(db('Shop').folderId).toBe(dbeaver?.id)
    expect(db('Local MySQL').folderId).toBe(folder('Imported from HeidiSQL', 'database')?.id)
    expect(db('Local MySQL')).toMatchObject({ kind: 'mysql', host: '127.0.0.1', port: 3307, username: 'root' })

    const made = s.servers.filter((x) => !before.servers.some((b) => b.id === x.id))
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({ host: 'bastion.example.com', port: 2222, username: 'deploy', auth: 'key', tags: ['imported'] })
    expect(made[0].folderId).toBe(folder('Imported from DBeaver', 'server')?.id)
    expect(db('Orders').sshServerId).toBe(made[0].id)
    expect(db('Shop').sshServerId).toBe(made[0].id)

    expect(api.commit).toHaveBeenCalledWith({
      token: 'tok-1',
      databases: {
        'dbeaver-1': db('Shop').id,
        'dbeaver-2': db('Orders').id,
        'heidisql-4': db('Local MySQL').id,
        'heidisql-5': db('Reporting').id
      },
      // The server takes its credential from the connection it was set up from.
      servers: { 'dbeaver-2': made[0].id }
    })
    // The records are on disk before main is asked to store anything for them.
    expect(api.calls).toEqual(['save', 'commit'])
    expect(messages()).toContain('Imported 4 databases, and added bastion.example.com to Servers for their SSH tunnels')

    unmount()
    expect(api.discard).not.toHaveBeenCalled()
  })

  it('lets main drop what it found when the dialog closes without importing', async () => {
    const api = bridge()
    const { unmount } = render(<DbImport />)
    await choose()
    await screen.findByText('Orders')
    unmount()
    expect(api.discard).toHaveBeenCalledWith('tok-1')
  })

  it('reads the list again, rather than importing without passwords, once main has let them go', async () => {
    const api = bridge({ touch: vi.fn(async () => false) })
    const count = useApp.getState().databases.length
    render(<DbImport />)
    await choose()
    await screen.findByText('Orders')
    fireEvent.click(screen.getByRole('button', { name: 'Import 4' }))
    await screen.findByText(/The passwords found earlier were no longer held/)
    await waitFor(() => expect(api.scan).toHaveBeenCalledTimes(2))
    expect(api.commit).not.toHaveBeenCalled()
    expect(useApp.getState().databases).toHaveLength(count)
    await screen.findByText('Orders')
  })

  it('names the records whose passwords were not stored when the hand-over fails', async () => {
    bridge({
      commit: vi.fn(async () => {
        throw new Error('IPC went away')
      })
    })
    render(<DbImport />)
    await choose()
    await screen.findByText('Orders')
    fireEvent.click(screen.getByRole('button', { name: 'Import 4' }))
    await waitFor(() => expect(messages()).toContain('IPC went away'))
    expect(messages()).toContain(
      'This device would not store the password for Orders, Local MySQL, Reporting, bastion.example.com. Open each one and enter it again.'
    )
  })

  it('adds a chosen file to the list, and says when it held nothing new', async () => {
    const extra = row({ key: 'heidisql-6', source: 'heidisql', origin: 'portable_settings.txt', name: 'Laptop MySQL', kind: 'mysql', host: 'laptop' })
    const scan = vi.fn(async (req: { pick?: boolean }): Promise<DbImportScanResult> =>
      req.pick
        ? { ...SCAN, connections: [...ROWS, extra], picked: { source: 'heidisql', name: 'portable_settings.txt', found: 2, count: 1 } }
        : SCAN
    )
    const api = bridge({ scan })
    render(<DbImport />)
    await choose()
    await screen.findByText('Orders')
    fireEvent.click(screen.getByRole('button', { name: /Choose a file/ }))
    await screen.findByText('Added 1 connection from portable_settings.txt')
    expect(api.scan).toHaveBeenLastCalledWith({ pick: true, token: 'tok-1' })
    expect(box('Laptop MySQL').getAttribute('aria-checked')).toBe('true')

    scan.mockImplementationOnce(async () => ({
      ...SCAN,
      connections: [...ROWS, extra],
      picked: { source: 'heidisql', name: 'portable_settings.txt', found: 2, count: 0 }
    }))
    fireEvent.click(screen.getByRole('button', { name: /Choose a file/ }))
    await screen.findByText('Everything in portable_settings.txt is in the list already.')
  })

  it('offers the manual route when neither app has anything', async () => {
    bridge({
      scan: vi.fn(async () => ({
        ok: true,
        token: 'tok-1',
        sources: [
          { source: 'dbeaver', state: 'none' },
          { source: 'heidisql', state: 'none' }
        ],
        connections: []
      }))
    })
    render(<DbImport />)
    await choose('HeidiSQL')
    await screen.findByText('HeidiSQL has no saved connections on this computer.')
    // HeidiSQL's line says where a portable or another computer's sessions are.
    expect(screen.getByText(/portable_settings\.txt or settings\.json/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add a database manually' }))
    expect(useApp.getState().modal).toBe('add-database')
  })
})
