// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { stubBridge } from './setup/renderer'
import { useApp } from '../src/renderer/src/store/app'
import { useVault } from '../src/renderer/src/store/vault'
import {
  PORTABLE_SETTINGS,
  applyImport,
  countPlan,
  defaultTargets,
  exportRecords,
  importableSettings,
  neededVaultEntries,
  planImport
} from '../src/renderer/src/lib/connectionTransfer'
import type { TransferContents } from '../src/shared/transfer'

// The window's half of a connection transfer: what an export carries, and how
// an opened file merges into the connection list without removing anything,
// adding a second copy of what is already here, or pointing a database or
// tunnel at a server that does not exist.

const HERE = {
  workspaces: [
    { id: 'w-prod', name: 'Prod', color: 'green', hidden: false, locked: false, hasPassword: false },
    { id: 'w-lab', name: 'Lab', color: 'purple', hidden: false, locked: false, hasPassword: false }
  ],
  folders: [{ id: 'f-eu', workspaceId: 'w-prod', name: 'EU', parentId: null, kind: 'server' }],
  servers: [
    {
      id: 's-here',
      workspaceId: 'w-prod',
      folderId: null,
      name: 'web01 (mine)',
      host: 'WEB01.example',
      port: 22,
      username: 'root',
      auth: 'key',
      status: 'online',
      tags: [],
      favorite: false,
      os: 'Linux',
      route: [],
      vpnProfileId: null
    }
  ],
  databases: [],
  tunnels: []
}

function file(over: Partial<TransferContents> = {}): TransferContents {
  return {
    createdAt: '2026-12-01T10:00:00.000Z',
    app: '0.65.1',
    workspaces: [{ id: 'w-src', name: 'prod' }],
    folders: [
      { id: 'f-src-eu', workspaceId: 'w-src', name: 'eu', parentId: null, kind: 'server' },
      { id: 'f-src-de', workspaceId: 'w-src', name: 'DE', parentId: 'f-src-eu', kind: 'server' }
    ],
    servers: [
      // The same machine and account as s-here, under another name.
      { id: 's-web', workspaceId: 'w-src', name: 'web01', host: 'web01.example', port: 22, username: 'root', auth: 'key', route: [] },
      {
        id: 's-app',
        workspaceId: 'w-src',
        name: 'app01',
        host: '10.0.0.9',
        port: 2222,
        username: 'deploy',
        auth: 'password',
        folderId: 'f-src-de',
        status: 'online',
        route: [{ id: 'h1', label: 'web01', host: 'web01.example', port: 22, username: 'root', auth: 'key', serverId: 's-web' }]
      }
    ],
    databases: [
      { id: 'd-orders', workspaceId: 'w-src', name: 'orders', kind: 'postgres', host: '127.0.0.1', port: 5432, username: 'app', database: 'orders', ssl: false, uri: false, folderId: null, sshServerId: 's-app', vpnProfileId: 'vpn-x' },
      { id: 'd-orphan', workspaceId: 'w-src', name: 'ghost', kind: 'mysql', host: '10.0.0.7', port: 3306, username: 'x', database: '', ssl: false, uri: false, folderId: null, sshServerId: 's-gone', vpnProfileId: null },
      { id: 'd-weird', workspaceId: 'w-src', name: 'odd', kind: 'oracle', host: 'h', port: 1, username: '', database: '', ssl: false, uri: false, folderId: null, sshServerId: null, vpnProfileId: null }
    ],
    tunnels: [{ id: 't-pg', workspaceId: 'w-src', name: 'PG', kind: 'local', serverId: 's-web', listen: '127.0.0.1:15432', target: '10.0.0.5:5432' }],
    settings: { terminalFontSize: 16, modules: { broadcast: true }, vaultAutoLockMinutes: 0, localTerminalEnabled: true, compactDensity: 'yes please' },
    vaultEntries: [
      { id: 'v-app', name: 'app01 deploy', kind: 'login', workspaceId: 'w-src', url: '', username: 'deploy', password: 'pw', notes: '', tags: [], fields: [], createdAt: '', updatedAt: '' }
    ],
    credentials: { 's-app': ['v-app'], 's-web': [], 'd-orders': [] },
    ...over
  }
}

let commits: unknown[] = []
let discards: string[] = []

beforeEach(() => {
  commits = []
  discards = []
  stubBridge({
    transfer: {
      commit: vi.fn(async (req: unknown) => {
        commits.push(req)
        return { ok: true, stored: 2, skipped: 1, failed: 0 }
      }),
      discard: vi.fn(async (token: string) => void discards.push(token))
    },
    // The real createEntry runs, so the entry it makes is in the store to check.
    vault: { save: vi.fn(async () => ({ ok: true })) }
  })
  useApp.setState({
    ...HERE,
    activeWorkspaceId: 'w-lab',
    openDatabaseIds: [],
    activeDatabaseId: null,
    unlockedWorkspaces: []
  } as never)
  useVault.setState({ stage: 'open', unlocked: true, entries: [], error: null } as never)
})

describe('an export', () => {
  it('carries the chosen workspaces only, without this machine’s live state', () => {
    const r = exportRecords(useApp.getState(), ['w-prod'], false)
    expect(r.workspaces).toEqual([{ id: 'w-prod', name: 'Prod' }])
    expect(r.servers).toHaveLength(1)
    expect(r.servers[0]).not.toHaveProperty('status')
    expect(r.settings).toBeNull()
    expect(exportRecords(useApp.getState(), ['w-lab'], false).servers).toEqual([])
  })

  it('carries only portable settings', () => {
    const r = exportRecords(useApp.getState(), ['w-prod'], true)
    for (const key of Object.keys(r.settings ?? {})) expect(PORTABLE_SETTINGS).toContain(key)
    for (const key of ['modules', 'localTerminalEnabled', 'vaultAutoLockMinutes', 'sshAgentForwarding', 'externalEditorCommand'])
      expect(PORTABLE_SETTINGS).not.toContain(key)
  })
})

describe('importing settings', () => {
  it('takes portable settings of the right shape and nothing else', () => {
    const got = importableSettings(file().settings, useApp.getState().settings)
    expect(got).toEqual({ terminalFontSize: 16 })
  })
})

describe('the plan', () => {
  const plan = (skipExisting = true, f = file()) =>
    planImport(f, useApp.getState(), defaultTargets(f, useApp.getState().workspaces, () => true), skipExisting)

  it('sends a workspace into the one here with the same name', () => {
    expect(defaultTargets(file(), useApp.getState().workspaces, () => true)).toEqual({ 'w-src': { existing: 'w-prod' } })
  })

  it('makes a new workspace when none here has the name, or the one here is locked', () => {
    expect(defaultTargets(file(), useApp.getState().workspaces, (id) => id !== 'w-prod')).toEqual({
      'w-src': { create: 'prod' }
    })
  })

  it('merges folders by path', () => {
    const p = plan()
    expect(p.folders[0].resolution).toEqual({ reuse: 'f-eu' })
    expect(p.folders[1].resolution).toEqual({ create: true })
  })

  it('reuses a connection to the same host, port and account, whatever it is called', () => {
    const p = plan()
    expect(p.servers[0].resolution).toEqual({ reuse: 's-here' })
    expect(p.servers[1].resolution).toEqual({ create: true })
    expect(plan(false).servers[0].resolution).toEqual({ create: true })
  })

  it('does not import a database whose server is neither in the file nor here, or of a kind this version lacks', () => {
    const p = plan()
    expect(p.databases.map((d) => d.resolution)).toEqual([
      { create: true },
      { unresolved: 'server' },
      { unresolved: 'invalid' }
    ])
    expect(countPlan(p.databases)).toEqual({ create: 1, reuse: 0, unresolved: 2 })
  })

  it('names the vault entries only for credentials of connections it creates', () => {
    expect(neededVaultEntries(file(), plan())).toEqual(['v-app'])
    expect(neededVaultEntries(file({ credentials: { 's-web': ['v-app'] } }), plan())).toEqual([])
  })
})

describe('applying it', () => {
  it('adds what is new, points everything at the records it became, and opens nothing', async () => {
    const f = file()
    const report = await applyImport(f, {
      targets: defaultTargets(f, useApp.getState().workspaces, () => true),
      skipExisting: true,
      withSettings: true,
      withCredentials: true,
      token: 'tok'
    })
    const st = useApp.getState()

    expect(report.servers).toEqual({ create: 1, reuse: 1, unresolved: 0 })
    const app = st.servers.find((s) => s.name === 'app01')!
    expect(app.workspaceId).toBe('w-prod')
    expect(app.status).toBe('offline')
    // Its hop named the file's web01, which is s-here on this machine.
    expect(app.route[0].serverId).toBe('s-here')
    // In EU/DE: EU was already here, DE is new and sits inside it.
    const de = st.folders.find((x) => x.id === app.folderId)!
    expect(de.name).toBe('DE')
    expect(de.parentId).toBe('f-eu')

    const db = st.databases.find((d) => d.name === 'orders')!
    expect(db.sshServerId).toBe(app.id)
    // A VPN profile does not travel; the database arrives direct.
    expect(db.vpnProfileId).toBeNull()
    expect(st.databases.some((d) => d.name === 'ghost' || d.name === 'odd')).toBe(false)
    expect(st.openDatabaseIds).toEqual([])

    expect(st.tunnels.find((x) => x.name === 'PG')?.serverId).toBe('s-here')
    expect(st.settings.terminalFontSize).toBe(16)
    expect(st.servers.filter((s) => s.host.toLowerCase() === 'web01.example')).toHaveLength(1)

    // Credentials go to main under the NEW ids, for created records only, and
    // the vault entry they name was created here first.
    const entry = useVault.getState().entries.find((e) => e.name === 'app01 deploy')!
    expect(entry.workspaceId).toBe('w-prod')
    expect(commits).toEqual([{ token: 'tok', ids: { 's-app': app.id, 'd-orders': db.id }, vaultEntries: { 'v-app': entry.id } }])
  })

  it('uses a vault entry already here under the same id instead of copying it', async () => {
    useVault.setState({ entries: [{ id: 'v-app', name: 'mine', kind: 'login' }] } as never)
    const f = file()
    await applyImport(f, { targets: defaultTargets(f, useApp.getState().workspaces, () => true), skipExisting: true, withSettings: false, withCredentials: true, token: 'tok' })
    expect(useVault.getState().entries).toHaveLength(1)
    expect((commits[0] as { vaultEntries: Record<string, string> }).vaultEntries).toEqual({ 'v-app': 'v-app' })
  })

  it('brings no vault entry while the vault is not open, and main then skips that credential', async () => {
    useVault.setState({ stage: 'secured', unlocked: false } as never)
    const f = file()
    await applyImport(f, { targets: defaultTargets(f, useApp.getState().workspaces, () => true), skipExisting: true, withSettings: false, withCredentials: true, token: 'tok' })
    expect((commits[0] as { vaultEntries: Record<string, string> }).vaultEntries).toEqual({})
  })

  it('tells main to drop the credentials when they are not wanted', async () => {
    const f = file()
    await applyImport(f, { targets: { 'w-src': { create: 'Imported' } }, skipExisting: true, withSettings: false, withCredentials: false, token: 'tok' })
    expect(commits).toEqual([])
    expect(discards).toEqual(['tok'])
    expect(useApp.getState().workspaces.some((w) => w.name === 'Imported')).toBe(true)
    // Nothing that was here before went anywhere.
    expect(useApp.getState().servers.some((s) => s.id === 's-here')).toBe(true)
  })
})
