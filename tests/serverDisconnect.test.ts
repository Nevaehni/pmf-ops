import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Client } from 'ssh2'
import {
  acquire,
  poolDisconnectServer,
  poolDisposeAll,
  poolList,
  release,
  setDemoConnector
} from '../src/main/services/ssh'
import {
  forgetServerSessions,
  liveSessionCount,
  resetServerSessions,
  serverStatusOf,
  trackServerSession
} from '../src/renderer/src/lib/serverSessions'
import { useApp } from '../src/renderer/src/store/app'
import type { Server } from '../src/renderer/src/types'

/**
 * "Close a connection via right-click: the green dot makes it seem the
 * connection is kept online until the app closes."
 *
 * Three things were wrong and each is pinned here: the dot was last-writer-wins
 * across every session to a server, closing a tab never reported the session
 * gone, and there was no way to hang up a server short of quitting.
 */

describe('the status a server shows is what all its sessions add up to', () => {
  beforeEach(() => resetServerSessions())

  it('stays online while any session is, and goes offline with the last', () => {
    expect(trackServerSession('s1', 'a', 'online')).toBe('online')
    expect(trackServerSession('s1', 'b', 'online')).toBe('online')
    // The bug: one of two panes closing marked the host offline while the
    // other was still a live shell on it.
    expect(trackServerSession('s1', 'a', 'offline')).toBe('online')
    expect(trackServerSession('s1', 'b', 'offline')).toBe('offline')
  })

  it('is connecting only while nothing is already online', () => {
    expect(trackServerSession('s1', 'a', 'connecting')).toBe('connecting')
    expect(trackServerSession('s1', 'b', 'online')).toBe('online')
    expect(trackServerSession('s1', 'b', 'offline')).toBe('connecting')
  })

  it('keeps servers apart', () => {
    trackServerSession('s1', 'a', 'online')
    expect(serverStatusOf('s2')).toBe('offline')
  })

  it('takes a second offline for the same session as a no-op', () => {
    // The hook reports 'offline' from the close event AND from its cleanup.
    trackServerSession('s1', 'a', 'online')
    trackServerSession('s1', 'b', 'online')
    trackServerSession('s1', 'a', 'offline')
    expect(trackServerSession('s1', 'a', 'offline')).toBe('online')
    expect(liveSessionCount('s1')).toBe(1)
  })

  it('forgets a whole server at once for Disconnect', () => {
    trackServerSession('s1', 'a', 'online')
    trackServerSession('s1', 'b', 'connecting')
    forgetServerSessions('s1')
    expect(serverStatusOf('s1')).toBe('offline')
    expect(liveSessionCount('s1')).toBe(0)
  })
})

describe('the terminal hook reports a closed tab', () => {
  it('says offline from its cleanup, which is the only path a user-closed tab takes', () => {
    const src = readFileSync('src/renderer/src/hooks/useTerminalSession.ts', 'utf8').replace(/\r\n/g, '\n')
    const cleanup = src.slice(src.indexOf('      offClose()\n'))
    const body = cleanup.slice(0, cleanup.indexOf('\n    }\n'))
    // After the unsubscribe, the close event can no longer deliver it.
    expect(body).toContain("transport.onLifecycle?.('offline', sessionId)")
  })
})

class FakeClient extends EventEmitter {
  ended = 0
  end(): void {
    this.ended++
    this.emit('close')
  }
}

describe('hanging up the shared connection to a server', () => {
  const made: FakeClient[] = []
  beforeEach(() => {
    made.length = 0
    setDemoConnector(() => {
      const c = new FakeClient()
      made.push(c)
      return c as unknown as Client
    })
  })
  afterEach(() => poolDisposeAll())

  const dial = (serverId: string): ReturnType<typeof acquire> =>
    acquire({ serverId, host: `${serverId}.test`, port: 22, username: 'root', auth: 'password' })

  it('closes an idle connection at once instead of leaving it for the idle window', async () => {
    const conn = await dial('s1')
    release(conn)
    // Released but kept: this is the ControlMaster idle window, and the
    // "still online" the user was looking at.
    expect(poolList()).toHaveLength(1)
    expect(poolDisconnectServer('s1')).toEqual({ closed: 1, inUse: 0 })
    expect(poolList()).toHaveLength(0)
    expect(made[0].ended).toBe(1)
  })

  it('does not cut a connection something still holds, and closes it when that lets go', async () => {
    const conn = await dial('s1')
    // A tunnel or the sampler still riding on it.
    expect(poolDisconnectServer('s1')).toEqual({ closed: 0, inUse: 1 })
    expect(made[0].ended).toBe(0)
    // Out of the pool, so nothing new is handed it.
    expect(poolList()).toHaveLength(0)
    release(conn)
    expect(made[0].ended).toBe(1)
  })

  it('leaves other servers alone', async () => {
    const a = await dial('s1')
    const b = await dial('s2')
    release(a)
    release(b)
    poolDisconnectServer('s1')
    expect(poolList().map((e) => e.host)).toEqual(['s2.test'])
  })
})

const server = (id: string): Server => ({
  id,
  workspaceId: 'ws-default',
  folderId: null,
  name: id,
  host: `${id}.test`,
  port: 22,
  username: 'root',
  auth: 'key',
  status: 'online',
  tags: [],
  favorite: false,
  os: 'Linux',
  route: [],
  vpnProfileId: null
})

describe('Disconnect in the store', () => {
  beforeEach(() => {
    resetServerSessions()
    useApp.setState({
      servers: [server('s1'), server('s2')],
      tabs: [
        { id: 't1', kind: 'ssh', serverId: 's1', title: 's1', view: 'terminal', workspaceId: 'ws-default' },
        { id: 't2', kind: 'ssh', serverId: 's2', title: 's2', view: 'terminal', workspaceId: 'ws-default' },
        // Another workspace: Disconnect means the server, wherever it is open.
        { id: 't3', kind: 'ssh', serverId: 's1', title: 's1', view: 'files', workspaceId: 'ws-other' }
      ],
      activeTabId: 't2',
      tabSession: { p1: 'x', p2: 'y', p2b: 'z', p3: 'w' },
      tabCwd: {},
      panes: {
        t1: { direction: 'v', panes: [{ id: 'p1', target: { kind: 'ssh', serverId: 's1' } }], activePaneId: 'p1' },
        // s1 split into s2's tab.
        t2: {
          direction: 'v',
          panes: [
            { id: 'p2', target: { kind: 'ssh', serverId: 's2' } },
            { id: 'p2b', target: { kind: 'ssh', serverId: 's1' } }
          ],
          activePaneId: 'p2b'
        },
        t3: { direction: 'v', panes: [{ id: 'p3', target: { kind: 'ssh', serverId: 's1' } }], activePaneId: 'p3' }
      },
      closedTabs: []
    })
  })

  it('closes the server tabs everywhere and only its panes elsewhere', () => {
    useApp.getState().disconnectServer('s1')
    const s = useApp.getState()
    expect(s.tabs.map((t) => t.id)).toEqual(['t2'])
    expect(s.panes.t2.panes.map((p) => p.id)).toEqual(['p2'])
    // Focus moves off the pane that went.
    expect(s.panes.t2.activePaneId).toBe('p2')
    expect(s.tabSession).toEqual({ p2: 'y' })
    expect(s.servers.find((sv) => sv.id === 's1')?.status).toBe('offline')
    expect(s.servers.find((sv) => sv.id === 's2')?.status).toBe('online')
  })

  it('can be undone tab by tab, like any other close', () => {
    useApp.getState().disconnectServer('s1')
    expect(useApp.getState().closedTabs.map((e) => e.tab.id)).toEqual(['t1', 't3'])
  })
})
