import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { BrowseRequest } from '../src/shared/dbBrowse'

/**
 * list_tables, describe_table and browse_table: the Data view, for agents.
 *
 * What matters is what they are gated as. They are reads PMF Ops composes
 * itself, so a group that may read a database may use them without being
 * asked per call, and a group that may not is refused before anything
 * connects. The SQL they run is the Data view's, tested in dbBrowse.test.ts.
 */

const calls: { fn: string; arg?: unknown }[] = []

vi.mock('../src/main/services/dbBrowse', () => ({
  dbObjects: () => {
    calls.push({ fn: 'objects' })
    return Promise.resolve({
      ok: true,
      objects: [
        { schema: 'public', name: 'orders', kind: 'table' },
        { schema: 'public', name: 'open_orders', kind: 'view' },
        { schema: 'audit', name: 'log', kind: 'table' }
      ]
    })
  },
  dbDescribe: (_cfg: unknown, ref: unknown) => {
    calls.push({ fn: 'describe', arg: ref })
    return Promise.resolve({
      ok: true,
      table: { schema: 'public', name: 'orders' },
      kind: 'table',
      rowEstimate: 1200,
      columns: [
        { name: 'id', type: 'integer', nullable: false, pk: true, generated: true },
        { name: 'customer_id', type: 'integer', nullable: true, pk: false, references: { schema: 'public', table: 'customers', column: 'id' } },
        { name: 'status', type: 'text', nullable: false, pk: false, defaultValue: "'open'::text" }
      ]
    })
  },
  dbBrowse: (_cfg: unknown, req: BrowseRequest) => {
    calls.push({ fn: 'browse', arg: req })
    return Promise.resolve({
      ok: true,
      columns: ['id', 'status', 'note'],
      rows: [
        [1, 'open', null],
        [2, 'open', 'rush']
      ],
      hasMore: true,
      sql: `SELECT * FROM "public"."orders" WHERE "status" = 'open' ORDER BY "id" LIMIT 3`
    })
  },
  dbCount: (_cfg: unknown, req: BrowseRequest) => {
    calls.push({ fn: 'count', arg: req })
    return Promise.resolve({ ok: true, count: 42 })
  }
}))

const { refreshMcpDataCache } = await import('../src/main/services/mcpDataCache')
const { setAssignment, resetPolicyCacheForTests } = await import('../src/main/services/policyStore')
const { setMcpConfig, createSession, resetMcpAuthForTests } = await import('../src/main/services/mcpAuth')
const { startMcpServer, stopMcpServer } = await import('../src/main/services/mcpServer')
const { onApprovalEvent } = await import('../src/main/services/approvals')
const { listAudit } = await import('../src/main/services/auditLog')

const PORT = 18745

beforeAll(async () => {
  resetPolicyCacheForTests()
  resetMcpAuthForTests()
  refreshMcpDataCache({
    workspaces: [{ id: 'ws', name: 'Prod' }],
    tunnels: [],
    servers: [],
    databases: [
      { id: 'db1', workspaceId: 'ws', name: 'Orders', kind: 'postgres', host: '10.0.0.5', port: 5432, username: 'app', database: 'orders', ssl: false, uri: false, sshServerId: null },
      { id: 'db2', workspaceId: 'ws', name: 'Cache', kind: 'redis', host: '10.0.0.6', port: 6379, username: '', database: '', ssl: false, uri: false, sshServerId: null }
    ]
  })
  setMcpConfig({ enabled: true, port: PORT, approvalTimeoutSeconds: 5 })
  await startMcpServer()
})
afterAll(async () => await stopMcpServer())
beforeEach(() => {
  calls.length = 0
})

async function clientFor(groupId: string): Promise<Client> {
  setAssignment({ level: 'workspace', workspaceId: 'ws' }, groupId)
  const { token } = createSession({
    agentName: 'Browse Test',
    workspaces: [{ id: 'ws', name: 'Prod' }],
    groupId,
    groupName: groupId,
    ttlMinutes: null
  })
  const t = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  })
  const c = new Client({ name: 'browse-test', version: '1.0.0' })
  await c.connect(t)
  return c
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[] }
  return r.content.map((x) => x.text).join('\n')
}

describe('the Data view tools', () => {
  it('are read-only tools, so a client can tell them from query_database', async () => {
    const c = await clientFor('grp-read-only')
    try {
      const { tools } = await c.listTools()
      for (const name of ['list_tables', 'describe_table', 'browse_table']) {
        const tool = tools.find((t) => t.name === name)
        expect(tool, name).toBeTruthy()
        expect(tool!.annotations?.readOnlyHint, name).toBe(true)
      }
    } finally {
      await c.close()
    }
  })

  it('lists tables with their schema, hiding the default one', async () => {
    const c = await clientFor('grp-read-only')
    const asked: string[] = []
    const off = onApprovalEvent((e) => e.type === 'created' && asked.push(e.request.id))
    try {
      const out = await call(c, 'list_tables', { databaseName: 'Orders' })
      expect(out).toBe('- orders\n- open_orders (view)\n- audit.log')
      // A read a group allows is not put to the person.
      expect(asked).toEqual([])
    } finally {
      off()
      await c.close()
    }
  })

  it('describes a table: key, nullability, defaults and foreign keys', async () => {
    const c = await clientFor('grp-read-only')
    try {
      const out = await call(c, 'describe_table', { databaseName: 'Orders', table: 'orders' })
      expect(calls[0]).toEqual({ fn: 'describe', arg: { name: 'orders' } })
      expect(out).toContain('Table orders, about 1200 rows')
      expect(out).toContain('- id: integer, primary key, not null, filled in by the database')
      expect(out).toContain('- customer_id: integer, references customers.id')
      expect(out).toContain("- status: text, not null, default 'open'::text")
    } finally {
      await c.close()
    }
  })

  it('browses with the filters passed through as data, and says where the next page starts', async () => {
    const c = await clientFor('grp-read-only')
    try {
      const out = await call(c, 'browse_table', {
        databaseName: 'Orders',
        table: 'audit.log',
        filters: [{ column: 'status', op: 'eq', value: "open'; DROP TABLE orders; --" }],
        sort: { column: 'id', dir: 'desc' },
        limit: 2,
        count: true
      })
      const browse = calls.find((x) => x.fn === 'browse')!.arg as BrowseRequest
      expect(browse).toEqual({
        table: { schema: 'audit', name: 'log' },
        filters: [{ column: 'status', op: 'eq', value: "open'; DROP TABLE orders; --" }],
        search: undefined,
        sort: { column: 'id', dir: 'desc' },
        offset: 0,
        limit: 2
      })
      expect(out).toContain('Rows 1-2 of 42. More rows match: call again with offset 2.')
      expect(out).toContain('Ran: SELECT * FROM "public"."orders"')
      expect(out).toContain('1 | open | NULL')
      expect(out).toContain('2 | open | rush')
      // The audit names the table and the filters, as a statement would.
      const entry = listAudit(20)
        .reverse()
        .find((e) => e.action.startsWith('browse '))
      expect(entry?.action).toMatch(/^browse audit\.log \{"filters":\[\{"column":"status"/)
      expect(entry?.result).toBe('success')
    } finally {
      await c.close()
    }
  })

  it('refuses a group that may not read databases, before connecting', async () => {
    const c = await clientFor('grp-observer')
    try {
      expect(await call(c, 'browse_table', { databaseName: 'Orders', table: 'orders' })).toMatch(/denied|not allowed|may not/i)
      expect(calls).toEqual([])
    } finally {
      await c.close()
    }
  })

  it('sends Redis to query_database, which is what it has instead of tables', async () => {
    const c = await clientFor('grp-read-only')
    try {
      expect(await call(c, 'list_tables', { databaseName: 'Cache' })).toMatch(/Redis.*query_database/)
      expect(calls).toEqual([])
    } finally {
      await c.close()
    }
  })

  it('caps a page at what an agent can read', async () => {
    const c = await clientFor('grp-read-only')
    try {
      const out = await call(c, 'browse_table', { databaseName: 'Orders', table: 'orders', limit: 5000 })
      expect(out).toMatch(/limit|200|too big|less than or equal/i)
      expect(calls).toEqual([])
    } finally {
      await c.close()
    }
  })
})
