import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// Findings from the MCP review that each needed a server to show:
//  - write_file reported UTF-16 code units as bytes.
//  - get_server_details answered "Denied" for a server whose viewServer is Ask,
//    while list_servers listed it.

const written: { path: string; content: string }[] = []

vi.mock('../src/main/services/sftp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/services/sftp')>()),
  sftpConnect: async () => ({ ok: true }),
  sftpWrite: async (_key: string, path: string, content: string) => {
    written.push({ path, content })
    return { ok: true }
  },
  sftpDisconnect: () => undefined
}))

const { refreshMcpDataCache } = await import('../src/main/services/mcpDataCache')
const { saveGroup, getGroup, resetPolicyCacheForTests } = await import('../src/main/services/policyStore')
const { setMcpConfig, createSession, resetMcpAuthForTests } = await import('../src/main/services/mcpAuth')
const { startMcpServer, stopMcpServer } = await import('../src/main/services/mcpServer')
const { onApprovalEvent, respondToApproval } = await import('../src/main/services/approvals')

const PORT = 18893

beforeAll(async () => {
  resetPolicyCacheForTests()
  resetMcpAuthForTests()
  refreshMcpDataCache({
    workspaces: [{ id: 'ws', name: 'W' }],
    servers: [{ id: 's1', workspaceId: 'ws', name: 'Box', host: '10.0.0.1', port: 22, username: 'root', auth: 'key', os: 'Linux', route: [] }]
  })
  const full = getGroup('grp-full')!
  saveGroup({ ...full, id: 'grp-view-ask', name: 'View Ask', builtIn: false, capabilities: { ...full.capabilities, viewServer: 'ask' } })
  setMcpConfig({ enabled: true, port: PORT, approvalTimeoutSeconds: 5 })
  await startMcpServer()
})

afterAll(async () => await stopMcpServer())

async function connect(groupId: string): Promise<Client> {
  const { token } = createSession({
    agentName: 'Review Fixes',
    workspaces: [{ id: 'ws', name: 'W' }],
    groupId,
    groupName: groupId,
    ttlMinutes: null
  })
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  })
  const c = new Client({ name: 'review-fixes', version: '1.0.0' })
  await c.connect(transport)
  return c
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[] }
  return r.content.map((x) => x.text).join('\n')
}

function answerWith(decision: 'approved' | 'denied'): { asked: () => number; stop: () => void } {
  let n = 0
  const off = onApprovalEvent((e) => {
    if (e.type !== 'created') return
    n++
    respondToApproval(e.request.id, decision, 'once')
  })
  return { asked: () => n, stop: off }
}

describe('write_file', () => {
  it('counts UTF-8 bytes, not UTF-16 code units', async () => {
    const w = answerWith('approved')
    const c = await connect('grp-full')
    try {
      // 5 characters, 8 bytes in UTF-8: é is 2, € is 3.
      const out = await call(c, 'write_file', { serverName: 'Box', path: '/tmp/x.txt', content: 'é€abc' })
      expect(out).toContain('Wrote 8 bytes to /tmp/x.txt')
      expect(written.at(-1)?.content).toBe('é€abc')
    } finally {
      w.stop()
      await c.close()
    }
  })
})

describe('get_server_details on a server whose viewServer is Ask', () => {
  it('asks, and answers once approved', async () => {
    const w = answerWith('approved')
    const c = await connect('grp-view-ask')
    try {
      const out = await call(c, 'get_server_details', { serverName: 'Box' })
      expect(w.asked()).toBe(1)
      expect(out).toContain('Server: Box')
      expect(out).not.toMatch(/^Denied/)
    } finally {
      w.stop()
      await c.close()
    }
  })

  it('reports a refusal as the user refusing, not as a policy denial', async () => {
    const w = answerWith('denied')
    const c = await connect('grp-view-ask')
    try {
      const out = await call(c, 'get_server_details', { serverName: 'Box' })
      expect(w.asked()).toBe(1)
      expect(out).toContain('the user rejected this action')
    } finally {
      w.stop()
      await c.close()
    }
  })

  it('still answers without asking where viewServer is allowed', async () => {
    const w = answerWith('approved')
    const c = await connect('grp-full')
    try {
      expect(await call(c, 'get_server_details', { serverName: 'Box' })).toContain('Server: Box')
      expect(w.asked()).toBe(0)
    } finally {
      w.stop()
      await c.close()
    }
  })
})
