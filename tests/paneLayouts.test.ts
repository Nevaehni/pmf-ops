import { describe, it, expect, beforeEach } from 'vitest'
import { useApp, MAX_PANES, paneMoveRoom } from '../src/renderer/src/store/app'
import type { LocalShell } from '../src/shared/local'
import type { Server } from '../src/renderer/src/types'

// Tab layouts: a tab dropped onto another, one pane moved to another tab, panes
// rearranged within a tab, and a pane taken out into a tab of its own. What
// every one of these must keep is the pane's ID: `tabSession` and `tabCwd` are
// keyed by it, and the terminal is rendered under it (see PaneLayer), so a
// move that minted a new id would be a new session.

const zsh: LocalShell = {
  id: 'darwin-zsh-b663616e',
  label: 'zsh',
  kind: 'posix',
  path: '/bin/zsh',
  args: ['-l'],
  isDefault: true
}

const server = (id: string, name: string, extra: Partial<Server> = {}): Server => ({
  id,
  workspaceId: 'ws-default',
  folderId: null,
  name,
  host: `${id}.example.test`,
  port: 22,
  username: 'root',
  auth: 'key',
  status: 'offline',
  tags: [],
  favorite: false,
  os: 'Linux',
  route: [],
  vpnProfileId: null,
  ...extra
})

beforeEach(() => {
  useApp.setState({
    tabs: [],
    activeTabId: null,
    tabSession: {},
    tabCwd: {},
    panes: {},
    closedTabs: [],
    servers: [
      server('s1', 'web'),
      server('s2', 'db'),
      server('s3', 'drop', { sftpOnly: true }),
      server('s4', 'other', { workspaceId: 'ws-two' })
    ],
    localShells: [zsh],
    workspaces: [
      { id: 'ws-default', name: 'Personal', color: 'cyan', hidden: false, locked: false, hasPassword: false },
      { id: 'ws-two', name: 'Work', color: 'green', hidden: false, locked: false, hasPassword: false }
    ],
    activeWorkspaceId: 'ws-default'
  })
})

const s = (): ReturnType<typeof useApp.getState> => useApp.getState()
const open = (serverId: string): string => {
  s().newSession(serverId)
  return s().activeTabId!
}
const panesOf = (tabId: string): string[] => s().panes[tabId].panes.map((p) => p.id)
const live = (paneId: string): void => {
  s().setTabSession(paneId, `sess-${paneId}`)
  s().setTabCwd(paneId, '/srv')
}

describe('dropping a tab onto another', () => {
  it('moves its panes, ids and sessions included, and the emptied tab goes without counting as closed', () => {
    const a = open('s1')
    const b = open('s2')
    const [pa] = panesOf(a)
    const [pb] = panesOf(b)
    live(pa)

    expect(s().movePanes({ tabId: a }, b, 'v', 'start')).toBe(true)

    expect(panesOf(b)).toEqual([pa, pb])
    expect(s().panes[b]).toMatchObject({ direction: 'v', activePaneId: pa })
    expect(s().tabs.map((t) => t.id)).toEqual([b])
    expect(s().panes[a]).toBeUndefined()
    expect(s().activeTabId).toBe(b)
    // Still the same session: nothing pruned, and nothing to reopen.
    expect(s().tabSession[pa]).toBe(`sess-${pa}`)
    expect(s().tabCwd[pa]).toBe('/srv')
    expect(s().closedTabs).toHaveLength(0)
  })

  it('puts them after the target’s panes on "end", along the chosen axis', () => {
    const a = open('s1')
    const b = open('s2')
    const [pa] = panesOf(a)
    const [pb] = panesOf(b)
    s().movePanes({ tabId: a }, b, 'h', 'end')
    expect(panesOf(b)).toEqual([pb, pa])
    expect(s().panes[b].direction).toBe('h')
  })

  it('shows the target on its terminals', () => {
    const a = open('s1')
    const b = open('s2')
    s().setTabView(b, 'files')
    s().movePanes({ tabId: a }, b, 'v', 'end')
    expect(s().tabs.find((t) => t.id === b)?.view).toBe('terminal')
  })

  it('wakes a restored target when a connected tab joins it, and not otherwise', () => {
    const a = open('s1')
    const b = open('s2')
    useApp.setState({ tabs: s().tabs.map((t) => (t.id === b ? { ...t, dormant: true } : t)) })
    s().movePanes({ tabId: a }, b, 'v', 'end')
    expect(s().tabs.find((t) => t.id === b)?.dormant).toBeUndefined()

    const c = open('s1')
    const d = open('s2')
    useApp.setState({ tabs: s().tabs.map((t) => (t.id === c || t.id === d ? { ...t, dormant: true } : t)) })
    s().movePanes({ tabId: c }, d, 'v', 'end')
    expect(s().tabs.find((t) => t.id === d)?.dormant).toBe(true)
  })

  it(`refuses past ${MAX_PANES} panes, and says the tab is full`, () => {
    const a = open('s1')
    s().splitPane(a, 'v')
    const b = open('s2')
    s().splitPane(b, 'v')
    s().splitPane(b, 'v')
    const before = s().panes
    expect(paneMoveRoom(s(), { tabId: a }, b)).toEqual({ ok: false, reason: 'full' })
    expect(s().movePanes({ tabId: a }, b, 'v', 'end')).toBe(false)
    expect(s().panes).toBe(before)
    // One pane still fits.
    expect(paneMoveRoom(s(), { tabId: a, paneId: panesOf(a)[0] }, b)).toEqual({ ok: true, total: 4 })
  })

  it('refuses a remote desktop, a files-only account, the tab itself and another workspace', () => {
    const a = open('s1')
    s().openTab({ kind: 'rdp', serverId: 's1', title: 'desk', view: 'desktop' })
    const rdp = s().activeTabId!
    s().openServer('s3')
    const files = s().activeTabId!
    s().openTab({ kind: 'ssh', serverId: 's4', title: 'other', view: 'terminal', workspaceId: 'ws-two' })
    const elsewhere = s().activeTabId!

    for (const [from, to] of [
      [rdp, a],
      [a, rdp],
      [files, a],
      [a, files],
      [a, a],
      [elsewhere, a]
    ]) {
      expect(paneMoveRoom(s(), { tabId: from }, to)).toEqual({ ok: false, reason: 'unsupported' })
      expect(s().movePanes({ tabId: from }, to, 'v', 'end')).toBe(false)
    }
  })
})

describe('moving one pane to another tab', () => {
  it('leaves the rest of its tab, with a focus that still exists', () => {
    const a = open('s1')
    s().splitPane(a, 'v')
    const [p1, p2] = panesOf(a)
    expect(s().panes[a].activePaneId).toBe(p2)
    const b = open('s2')
    const [pb] = panesOf(b)

    expect(s().movePanes({ tabId: a, paneId: p2 }, b, 'h', 'end')).toBe(true)

    expect(panesOf(a)).toEqual([p1])
    expect(s().panes[a].activePaneId).toBe(p1)
    expect(panesOf(b)).toEqual([pb, p2])
    expect(s().panes[b]).toMatchObject({ direction: 'h', activePaneId: p2 })
    expect(s().tabs.map((t) => t.id)).toEqual([a, b])
  })
})

describe('rearranging a tab', () => {
  const three = (): { tab: string; ids: string[] } => {
    const tab = open('s1')
    s().splitPane(tab, 'v')
    s().splitPane(tab, 'v')
    return { tab, ids: panesOf(tab) }
  }

  it('puts a pane against an edge, and the edge picks the axis', () => {
    const { tab, ids } = three()
    const [p1, p2, p3] = ids
    s().dropPaneOnPane(tab, p3, p1, 'left')
    expect(panesOf(tab)).toEqual([p3, p1, p2])
    expect(s().panes[tab]).toMatchObject({ direction: 'v', activePaneId: p3 })

    s().dropPaneOnPane(tab, p3, p2, 'bottom')
    expect(panesOf(tab)).toEqual([p1, p2, p3])
    expect(s().panes[tab].direction).toBe('h')

    s().dropPaneOnPane(tab, p1, p3, 'top')
    expect(panesOf(tab)).toEqual([p2, p1, p3])
  })

  it('swaps two panes in a grid', () => {
    const { tab, ids } = three()
    const [p1, p2, p3] = ids
    s().setPaneLayout(tab, 'tiles')
    s().dropPaneOnPane(tab, p1, p3, 'left')
    expect(panesOf(tab)).toEqual([p3, p2, p1])
    expect(s().panes[tab].direction).toBe('tiles')
  })

  it('does nothing when a pane is dropped on itself', () => {
    const { tab, ids } = three()
    const before = s().panes
    s().dropPaneOnPane(tab, ids[0], ids[0], 'right')
    expect(s().panes).toBe(before)
  })
})

describe('taking a pane out into a tab of its own', () => {
  it('builds a tab of the pane’s own kind around the same pane, next to its old tab', () => {
    const a = open('s1')
    s().splitPane(a, 'v', { kind: 'local', shellId: zsh.id, cwd: '/work' })
    const [p1, p2] = panesOf(a)
    const b = open('s2')

    s().detachPane(a, p2)

    const made = s().tabs.find((t) => t.id === s().activeTabId)!
    expect(made).toMatchObject({ kind: 'local', shellId: zsh.id, cwd: '/work', view: 'terminal', title: 'zsh' })
    expect(panesOf(made.id)).toEqual([p2])
    expect(panesOf(a)).toEqual([p1])
    expect(s().tabs.map((t) => t.id)).toEqual([a, made.id, b])
  })

  it('lands where it was dropped among the visible tabs', () => {
    const a = open('s1')
    const b = open('s2')
    s().splitPane(b, 'v')
    const [, p2] = panesOf(b)
    s().detachPane(b, p2, 0)
    const made = s().activeTabId!
    expect(s().tabs.map((t) => t.id)).toEqual([made, a, b])
    expect(s().tabs.find((t) => t.id === made)).toMatchObject({ kind: 'ssh', serverId: 's2', title: 'db (2)' })
  })

  it('keeps a container shell a container shell', () => {
    const a = open('s1')
    s().splitPane(a, 'v', { kind: 'container', serverId: 's1', containerRef: 'api', sudo: true })
    s().detachPane(a, panesOf(a)[1])
    expect(s().tabs.find((t) => t.id === s().activeTabId)).toMatchObject({
      kind: 'ssh',
      serverId: 's1',
      containerRef: 'api',
      containerSudo: true,
      title: 'api'
    })
  })

  it('will not take out the only pane: that is the tab itself', () => {
    const a = open('s1')
    const before = s().tabs
    s().detachPane(a, panesOf(a)[0])
    expect(s().tabs).toBe(before)
  })
})

describe('the tiles layout', () => {
  it('needs two panes, keeps itself when a pane is added, and gives way to a split button', () => {
    const a = open('s1')
    s().setPaneLayout(a, 'tiles')
    expect(s().panes[a].direction).toBe('v')

    s().splitPane(a, 'v')
    s().splitPane(a, 'v')
    s().setPaneLayout(a, 'tiles')
    expect(s().panes[a].direction).toBe('tiles')

    s().splitPane(a, 'tiles')
    expect(s().panes[a]).toMatchObject({ direction: 'tiles' })
    expect(panesOf(a)).toHaveLength(4)

    s().toggleSplit(a, 'v')
    expect(s().panes[a].direction).toBe('v')
    expect(panesOf(a)).toHaveLength(4)
  })
})
