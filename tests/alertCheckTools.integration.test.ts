import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// The alert-rule and server-group tools on the MCP bridge.
//
// What is under test is the shape of the power, not the evaluation (that is
// tests/alertChecks.test.ts):
//   * an agent's rule is saved PAUSED and waiting for review, and nothing on the
//     bridge can turn it on;
//   * every target is resolved inside the session's own workspace, and a rule
//     cannot be aimed at a server the session may not see;
//   * a command rule's test is approved like execute_command, per server;
//   * the approval dialog describes an alert rule as one, not as "adds a server".


const execs: { serverId: string; command: string }[] = []

const { refreshMcpDataCache } = await import('../src/main/services/mcpDataCache')
const { setAssignment, saveGroup, getGroup, resetPolicyCacheForTests } = await import('../src/main/services/policyStore')
const { setMcpConfig, createSession, resetMcpAuthForTests } = await import('../src/main/services/mcpAuth')
const { startMcpServer, stopMcpServer } = await import('../src/main/services/mcpServer')
const { onApprovalEvent, respondToApproval, resetApprovalVolumeForTests } = await import('../src/main/services/approvals')
const { describeConsequence } = await import('../src/shared/approvalRisk')
const { setAgentConfigWriter } = await import('../src/main/services/agentConfigWrite')
const { AlertCheckEngine, setActiveAlertCheckEngine } = await import('../src/main/services/alertChecks')
const { listCachedServers, listCachedMonitorGroups, listCachedFolders } = await import('../src/main/services/mcpDataCache')
type AgentConfigRequest = import('../src/main/services/agentConfigWrite').AgentConfigRequest
type ApprovalRequest = import('../src/shared/mcp').ApprovalRequest

const PORT = 18931

const sampleData = {
  workspaces: [
    { id: 'ws-a', name: 'Alpha' },
    { id: 'ws-h', name: 'Secret Ops' }
  ],
  folders: [{ id: 'f-prod', workspaceId: 'ws-a', name: 'Prod', parentId: null, kind: 'server' }],
  servers: [
    { id: 's1', workspaceId: 'ws-a', name: 'web-1', host: '10.0.0.1', port: 22, username: 'root', auth: 'key', os: 'Linux', route: [], tags: ['prod'], folderId: 'f-prod' },
    { id: 's2', workspaceId: 'ws-a', name: 'web-2', host: '10.0.0.2', port: 22, username: 'root', auth: 'key', os: 'Linux', route: [], tags: ['prod'] },
    { id: 's3', workspaceId: 'ws-a', name: 'db-1', host: '10.0.0.3', port: 22, username: 'root', auth: 'key', os: 'Linux', route: [] },
    { id: 'sh', workspaceId: 'ws-h', name: 'vault-1', host: '10.9.0.1', port: 22, username: 'root', auth: 'key', os: 'Linux', route: [] }
  ],
  monitorGroups: [
    { id: 'g-web', workspaceId: 'ws-a', name: 'web', collapsed: false, serverIds: ['s1', 's2'] },
    { id: 'g-un', workspaceId: 'ws-a', name: 'Ungrouped', collapsed: false, serverIds: ['s3'], system: true }
  ]
}

let written: AgentConfigRequest[] = []
let file: unknown = null
let engine: InstanceType<typeof AlertCheckEngine>

function newEngine(): InstanceType<typeof AlertCheckEngine> {
  let n = 0
  return new AlertCheckEngine({
    now: () => Date.now(),
    read: () => file,
    write: (f) => {
      file = JSON.parse(JSON.stringify(f))
    },
    newId: () => `chk${++n}`,
    inventory: () => {
      const ws = ['ws-a', 'ws-h']
      return {
        servers: listCachedServers(ws).map((s) => ({ id: s.id, name: s.name, workspaceId: s.workspaceId, tags: s.tags, folderId: s.folderId ?? null })),
        groups: listCachedMonitorGroups(ws).filter((g) => !g.system),
        folders: ws.flatMap((w) => listCachedFolders(w))
      }
    },
    exec: async (serverId, command) => {
      execs.push({ serverId, command })
      return { ok: true, code: 1, stdout: 'inactive', stderr: '' }
    },
    metrics: async () => ({ cpu: 97, memPct: 10, diskPct: 40, inodePct: 1, load1: 1, cores: 2 }) as never,
    notify: () => undefined,
    changed: () => undefined
  })
}

beforeAll(async () => {
  resetPolicyCacheForTests()
  resetMcpAuthForTests()
  refreshMcpDataCache(sampleData)
  setMcpConfig({ enabled: true, port: PORT, approvalTimeoutSeconds: 5 })
  setAgentConfigWriter((req) => {
    written.push(req)
    return Promise.resolve({ ok: true, id: 'new-id' })
  })
  await startMcpServer()
})

afterAll(async () => {
  setActiveAlertCheckEngine(null)
  await stopMcpServer()
})

beforeEach(() => {
  written = []
  execs.length = 0
  file = null
  engine = newEngine()
  setActiveAlertCheckEngine(engine)
  resetApprovalVolumeForTests()
  refreshMcpDataCache(sampleData)
  setAssignment({ level: 'workspace', workspaceId: 'ws-a' }, 'grp-full')
  const full = getGroup('grp-full')!
  saveGroup({ ...full, id: 'grp-manage-ask', name: 'Manage Ask', builtIn: false, capabilities: { ...full.capabilities, manageServers: 'ask' } })
  saveGroup({ ...full, id: 'grp-no-manage', name: 'No Manage', builtIn: false, capabilities: { ...full.capabilities, manageServers: 'deny' } })
  saveGroup({ ...full, id: 'grp-manage-confirm', name: 'Manage Confirm', builtIn: false, confirmRisky: true, capabilities: { ...full.capabilities, manageServers: 'allow' } })
})

async function withClient(groupId: string, fn: (c: Client) => Promise<void>): Promise<void> {
  const { token } = createSession({
    agentName: 'Monitor Agent',
    workspaces: [{ id: 'ws-a', name: 'Alpha' }],
    groupId,
    groupName: groupId,
    ttlMinutes: null
  })
  const c = new Client({ name: 'alert-tools-test', version: '1.0.0' })
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    })
  )
  try {
    await fn(c)
  } finally {
    await c.close()
  }
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[] }
  return r.content.map((x) => x.text).join('\n')
}

function autoRespond(decision: 'approved' | 'denied'): { stop: () => void; requests: ApprovalRequest[] } {
  const requests: ApprovalRequest[] = []
  const stop = onApprovalEvent((e) => {
    if (e.type === 'created') {
      requests.push({ ...e.request })
      respondToApproval(e.request.id, decision)
    }
  })
  return { stop, requests }
}

describe('create_alert_check', () => {
  it('saves a log rule paused and waiting for a person, and says so', async () => {
    await withClient('grp-full', async (c) => {
      const out = await call(c, 'create_alert_check', {
        type: 'log',
        logFile: '/var/log/nginx/error.log',
        pattern: 'upstream timed out|502',
        regex: true,
        target: 'group',
        group: 'web'
      })
      expect(out).toContain('PAUSED')
      const [check] = engine.list()
      expect(check).toMatchObject({ enabled: false, needsReview: true, status: 'review', author: { kind: 'agent', name: 'Monitor Agent' } })
      expect(check.target).toEqual({ kind: 'group', groupId: 'g-web' })
      // Nothing runs on the agent's word.
      await engine.runDue()
      expect(execs).toEqual([])
    })
  })

  it('cannot be turned on from the bridge: there is no resume, and the engine refuses one', async () => {
    await withClient('grp-full', async (c) => {
      const tools = (await c.listTools()).tools.map((t) => t.name)
      expect(tools).toContain('pause_alert_check')
      expect(tools.some((n) => /resume|enable|approve/.test(n))).toBe(false)
      await call(c, 'create_alert_check', { type: 'metric', metric: 'cpu', above: 90, target: 'all' })
      const [check] = engine.list()
      expect(engine.setEnabled(check.id, true, { kind: 'agent', name: 'Monitor Agent' }).ok).toBe(false)
    })
  })

  it('resolves targets inside the session workspace only', async () => {
    await withClient('grp-full', async (c) => {
      expect(await call(c, 'create_alert_check', { type: 'metric', metric: 'cpu', above: 90, target: 'servers', servers: ['vault-1'] })).toMatch(
        /No server named "vault-1"/
      )
      expect(await call(c, 'create_alert_check', { type: 'metric', metric: 'cpu', above: 90, target: 'tag', tag: 'PROD' })).toContain('Proposed')
      expect(engine.list()[0].target).toEqual({ kind: 'tag', tag: 'prod' })
      expect(engine.list()[0].targetCount).toBe(2)
    })
  })

  it('refuses a destructive command before asking anyone', async () => {
    const a = autoRespond('approved')
    try {
      await withClient('grp-full', async (c) => {
        const out = await call(c, 'create_alert_check', { type: 'command', command: 'rm -rf /var/lib/app', target: 'all' })
        expect(out).toMatch(/unattended/)
        expect(engine.list()).toHaveLength(0)
      })
    } finally {
      a.stop()
    }
  })

  it('is refused without manageServers, and asks with the rule in words when it is ask', async () => {
    await withClient('grp-no-manage', async (c) => {
      expect(await call(c, 'create_alert_check', { type: 'metric', metric: 'disk', above: 85, target: 'all' })).toMatch(/^Denied/)
    })
    const a = autoRespond('approved')
    try {
      await withClient('grp-manage-ask', async (c) => {
        await call(c, 'create_alert_check', { type: 'metric', metric: 'disk', above: 85, target: 'all' })
      })
      expect(a.requests).toHaveLength(1)
      const consequence = describeConsequence(a.requests[0]).text
      expect(consequence).toContain('stays paused')
      expect(consequence).toContain('disk')
      expect(consequence).not.toMatch(/Adds a server/)
    } finally {
      a.stop()
    }
  })
})

describe('update, pause and delete', () => {
  it('re-aiming a rule a person approved puts it back in review; a rename does not', async () => {
    await withClient('grp-full', async (c) => {
      await call(c, 'create_alert_check', { type: 'metric', metric: 'cpu', above: 90, target: 'all', name: 'Hot' })
      const id = engine.list()[0].id
      engine.setEnabled(id, true)
      await call(c, 'update_alert_check', { check: 'Hot', name: 'Hot CPU' })
      expect(engine.get(id)).toMatchObject({ enabled: true, needsReview: false, name: 'Hot CPU' })
      const out = await call(c, 'update_alert_check', { check: id, target: 'servers', servers: ['db-1'] })
      expect(out).toContain('paused until the user approves')
      expect(engine.get(id)).toMatchObject({ enabled: false, needsReview: true })
    })
  })

  it('pauses, and deletes like removing a saved server: asked under Confirm risky actions', async () => {
    const a = autoRespond('approved')
    try {
      await withClient('grp-manage-confirm', async (c) => {
        await call(c, 'create_alert_check', { type: 'metric', metric: 'cpu', above: 90, target: 'all', name: 'Hot' })
        const id = engine.list()[0].id
        engine.setEnabled(id, true)
        expect(await call(c, 'pause_alert_check', { check: 'Hot' })).toContain('Paused')
        expect(engine.get(id)?.enabled).toBe(false)
        const before = a.requests.length
        expect(await call(c, 'delete_alert_check', { check: 'Hot' })).toContain('Deleted')
        expect(engine.list()).toHaveLength(0)
        // Adding and pausing were silent under allow; the delete asked.
        expect(before).toBe(0)
        expect(a.requests.length).toBe(before + 1)
      })
    } finally {
      a.stop()
    }
  })
})

describe('test_alert_check and list_alert_checks', () => {
  it('runs a command rule once, per server, without recording anything', async () => {
    const a = autoRespond('approved')
    try {
      await withClient('grp-full', async (c) => {
        await call(c, 'create_alert_check', {
          type: 'command',
          command: 'systemctl is-active nginx',
          alertWhen: 'exit-nonzero',
          target: 'group',
          group: 'web',
          name: 'nginx up'
        })
        const out = await call(c, 'test_alert_check', { check: 'nginx up' })
        expect(out).toContain('WOULD FIRE')
        expect(execs.map((e) => e.serverId).sort()).toEqual(['s1', 's2'])
        // Still paused, still waiting, nothing recorded.
        expect(engine.list()[0]).toMatchObject({ enabled: false, status: 'review' })
        expect(engine.list()[0].lastCheckedAt).toBeUndefined()
        const listed = await call(c, 'list_alert_checks', {})
        expect(listed).toContain('nginx up  [review]')
        expect(listed).toContain('waiting for a person to approve it')
      })
    } finally {
      a.stop()
    }
  })
})

describe('server groups and tags', () => {
  it('lists groups and tags, and moves a server into a new group through the renderer', async () => {
    await withClient('grp-full', async (c) => {
      const out = await call(c, 'list_server_groups', {})
      expect(out).toContain('web (2): web-1, web-2')
      expect(out).toContain('Ungrouped (1): db-1')
      expect(out).toContain('prod: web-1, web-2')
      expect(out).not.toContain('vault-1')
      expect(await call(c, 'set_server_group', { serverName: 'db-1', group: 'databases' })).toContain('(new)')
      expect(written).toEqual([{ kind: 'monitorGroup.assign', serverId: 's3', groupId: null, newGroupName: 'databases' }])
      await call(c, 'set_server_group', { serverName: 'db-1', group: 'web' })
      expect(written[1]).toEqual({ kind: 'monitorGroup.assign', serverId: 's3', groupId: 'g-web' })
      await call(c, 'set_server_tags', { serverName: 'db-1', tags: [' DB ', 'db', 'Primary'] })
      expect(written[2]).toEqual({ kind: 'server.tags', serverId: 's3', tags: ['db', 'primary'] })
    })
  })
})

describe('monitoring settings on the bridge', () => {
  const withSettings = (settings: Record<string, unknown>): void => refreshMcpDataCache({ ...sampleData, settings })

  it('reads them, naming only the watched services of servers this session can see', async () => {
    withSettings({
      resourceAlertsEnabled: false,
      resourceAlertThreshold: 90,
      watchedUnits: ['*|nginx.service', 's1|apache2.service', 'sh|secret.service'],
      fleetSamplingEnabled: false
    })
    await withClient('grp-full', async (c) => {
      const out = await call(c, 'get_monitoring_settings', {})
      expect(out).toContain('Built-in alerts: off (CPU and memory threshold 90%)')
      expect(out).toContain('only watched services')
      expect(out).toContain('nginx.service on every server; apache2.service on web-1')
      expect(out).not.toContain('secret.service')
      expect(out).not.toContain('vault-1')
    })
  })

  it('watches a service on a named server and turns alerts on, through the renderer', async () => {
    await withClient('grp-full', async (c) => {
      const out = await call(c, 'set_monitoring_settings', {
        alerts: true,
        watch: [{ service: 'nginx.service', serverName: 'web-1' }, { service: 'cron.service' }]
      })
      expect(out).toContain('Monitoring updated')
    })
    expect(written).toEqual([
      { kind: 'monitoring.settings', patch: { resourceAlertsEnabled: true }, watch: ['s1|nginx.service', '*|cron.service'], unwatch: [] }
    ])
  })

  it('cannot reach a server outside the session, and is refused without manageServers', async () => {
    await withClient('grp-full', async (c) => {
      const out = await call(c, 'set_monitoring_settings', { watch: [{ service: 'x.service', serverName: 'vault-1' }] })
      expect(out).not.toContain('Monitoring updated')
    })
    await withClient('grp-no-manage', async (c) => {
      const out = await call(c, 'set_monitoring_settings', { alerts: false })
      expect(out).toMatch(/may not manage servers/)
    })
    expect(written).toEqual([])
  })
})
