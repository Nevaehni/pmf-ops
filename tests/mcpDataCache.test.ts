import { describe, it, expect, beforeEach } from 'vitest'
import {
  refreshMcpDataCache,
  listCachedServers,
  listCachedWorkspaces,
  getCachedServer,
  serverToSshConfig
} from '../src/main/services/mcpDataCache'

const sampleData = {
  workspaces: [
    { id: 'ws-prod', name: 'Production' },
    { id: 'ws-dev', name: 'Development' }
  ],
  servers: [
    {
      id: 's1',
      workspaceId: 'ws-prod',
      name: 'Nginx Server Prod',
      host: '10.0.0.1',
      port: 22,
      username: 'root',
      auth: 'key',
      os: 'Linux',
      route: [{ host: '10.0.0.254', port: 22, username: 'bastion', auth: 'key', serverId: 'bastion-1' }]
    },
    { id: 's2', workspaceId: 'ws-dev', name: 'Dev Box', host: '10.0.1.1', port: 22, username: 'dev', auth: 'password' }
  ]
}

describe('mcpDataCache', () => {
  beforeEach(() => refreshMcpDataCache(sampleData))

  it('parses workspaces and servers from the persisted blob', () => {
    expect(listCachedWorkspaces()).toHaveLength(2)
    expect(listCachedServers()).toHaveLength(2)
  })

  it('workspace isolation: filtering by workspace hides other workspaces servers', () => {
    const prodServers = listCachedServers('ws-prod')
    expect(prodServers).toHaveLength(1)
    expect(prodServers[0].id).toBe('s1')
    expect(prodServers.some((s) => s.workspaceId === 'ws-dev')).toBe(false)
  })

  it('preserves the jump-server chain for credential resolution', () => {
    const s1 = getCachedServer('s1')!
    expect(s1.route).toHaveLength(1)
    expect(s1.route[0].serverId).toBe('bastion-1')
  })

  it('serverToSshConfig carries the server id and hop chain through', () => {
    const cfg = serverToSshConfig(getCachedServer('s1')!)
    expect(cfg.serverId).toBe('s1')
    expect(cfg.hops).toHaveLength(1)
  })

  it('tolerates a missing or malformed blob without throwing', () => {
    expect(() => refreshMcpDataCache(null)).not.toThrow()
    expect(listCachedServers()).toHaveLength(0)
    expect(() => refreshMcpDataCache({ servers: 'not-an-array' })).not.toThrow()
  })
})

// Agent forwarding for an agent's commands follows the same opt-in as the
// user's terminal: the server must still be the one it was turned on for, and
// the key list is the one chosen for the source in use.
describe('mcpDataCache forwarding', () => {
  const identity = (s: { username: string; host: string; port: number }): string =>
    JSON.stringify([s.username, s.host, s.port, null])
  const s1 = sampleData.servers[0]

  it('forwards nothing when the server was never opted in', () => {
    refreshMcpDataCache({ ...sampleData, settings: {} })
    expect(serverToSshConfig(getCachedServer('s1')!)).not.toHaveProperty('forwardAgent')
  })

  it('forwards with the source and keys chosen for it', () => {
    refreshMcpDataCache({
      ...sampleData,
      settings: {
        sshAgentForwarding: { s1: identity(s1) },
        sshAgentForwardSource: 'vault',
        sshAgentForwardKeys: { s1: { vault: ['entry-1'], system: ['SHA256:x'] } }
      }
    })
    const cfg = serverToSshConfig(getCachedServer('s1')!) as { forwardAgent?: boolean; forward?: unknown }
    expect(cfg.forwardAgent).toBe(true)
    expect(cfg.forward).toEqual({ source: 'vault', keys: ['entry-1'] })
  })

  it('uses the source the connection chose over the default in Settings', () => {
    refreshMcpDataCache({
      ...sampleData,
      settings: {
        sshAgentForwarding: { s1: identity(s1) },
        sshAgentForwardSource: 'vault',
        sshAgentForwardSources: { s1: 'system' },
        sshAgentForwardKeys: { s1: { vault: ['entry-1'], system: ['SHA256:x'] } }
      }
    })
    expect((serverToSshConfig(getCachedServer('s1')!) as { forward?: unknown }).forward).toEqual({
      source: 'system',
      keys: ['SHA256:x']
    })
  })

  it('defaults to the system agent with every key', () => {
    refreshMcpDataCache({ ...sampleData, settings: { sshAgentForwarding: { s1: identity(s1) } } })
    expect((serverToSshConfig(getCachedServer('s1')!) as { forward?: unknown }).forward).toEqual({ source: 'system' })
  })

  it('stops forwarding once the server points somewhere else', () => {
    refreshMcpDataCache({
      ...sampleData,
      settings: { sshAgentForwarding: { s1: identity({ ...s1, host: '10.9.9.9' }) } }
    })
    expect(serverToSshConfig(getCachedServer('s1')!)).not.toHaveProperty('forwardAgent')
  })
})
