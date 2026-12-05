import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// The MCP terminal tools act on the user's own terminals through the window.
// What has to hold: a terminal on a server outside the session's scope does
// not exist for the agent, a command typed into one passes the same policy as
// execute_command, and the window is only asked once that has been decided.

vi.mock('../src/main/services/ssh', () => ({
  sshExec: () => Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 }),
  sshTest: () => Promise.resolve({ ok: true })
}))

const { refreshMcpDataCache } = await import('../src/main/services/mcpDataCache')
const { setAssignment, resetPolicyCacheForTests } = await import('../src/main/services/policyStore')
const { setMcpConfig, createSession, resetMcpAuthForTests } = await import('../src/main/services/mcpAuth')
const { startMcpServer, stopMcpServer } = await import('../src/main/services/mcpServer')
const { setTerminalBridgeSender, windowAnswered } = await import('../src/main/services/terminalBridge')
const { onApprovalEvent, respondToApproval } = await import('../src/main/services/approvals')

const PORT = 18800

const sampleData = {
  workspaces: [
    { id: 'ws', name: 'Personal' },
    { id: 'other', name: 'Other' }
  ],
  servers: [
    { id: 's1', workspaceId: 'ws', name: 'Web01', host: '10.9.0.1', port: 22, username: 'ada', auth: 'key', os: 'Linux', route: [] },
    { id: 's2', workspaceId: 'other', name: 'Secret01', host: '10.9.0.2', port: 22, username: 'ada', auth: 'key', os: 'Linux', route: [] }
  ]
}

/** What the fake window was asked, in order. */
let asked: { kind: string; [k: string]: unknown }[] = []

beforeAll(async () => {
  resetPolicyCacheForTests()
  resetMcpAuthForTests()
  refreshMcpDataCache(sampleData)
  setMcpConfig({ enabled: true, port: PORT, approvalTimeoutSeconds: 1 })
  await startMcpServer()
  setTerminalBridgeSender(({ id, request }) => {
    asked.push(request as { kind: string })
    const answer =
      request.kind === 'list'
        ? [
            { terminal: 'pane-web', tab: 'Web01', serverId: 's1', live: true, active: true, busy: false },
            { terminal: 'pane-secret', tab: 'Secret01', serverId: 's2', live: true, active: false, busy: false },
            // A pane on Web01 dropped into the tab opened on Secret01, to its right.
            {
              terminal: 'pane-web-2',
              tab: 'Secret01',
              tabId: 'tab-secret',
              serverId: 's1',
              live: true,
              active: false,
              focused: true,
              tabShown: false,
              pane: 2,
              panes: 2,
              arrangement: 'v',
              position: 'right',
              busy: false
            }
          ]
        : request.kind === 'run'
          ? { ok: true, output: 'hello', finished: true }
          : request.kind === 'read'
            ? { ok: true, text: 'ada@web01:~$ ls' }
            : { ok: true }
    queueMicrotask(() => windowAnswered(id, answer))
    return true
  })
})

afterAll(async () => {
  setTerminalBridgeSender(null)
  await stopMcpServer()
})

beforeEach(() => {
  asked = []
})

async function clientFor(groupId: string): Promise<Client> {
  setAssignment({ level: 'workspace', workspaceId: 'ws' }, groupId)
  const { token } = createSession({
    agentName: 'Test Agent',
    workspaces: [{ id: 'ws', name: 'Personal' }],
    groupId,
    groupName: groupId,
    ttlMinutes: null
  })
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  })
  const c = new Client({ name: 'terminal-tools', version: '1.0.0' })
  await c.connect(transport)
  return c
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[] }
  return r.content.map((x) => x.text).join('\n')
}

describe('the MCP terminal tools', () => {
  it('list only terminals on servers in the session, by name, never the host', async () => {
    const c = await clientFor('grp-full')
    const out = await call(c, 'list_terminals', {})
    expect(out).toContain('pane-web: Web01')
    expect(out).not.toContain('pane-secret')
    expect(out).not.toContain('Secret01')
    expect(out).not.toContain('10.9.0.1')
  })

  it('say where a terminal sits in a split tab, without naming a tab after a server the session cannot see', async () => {
    const c = await clientFor('grp-full')
    const out = await call(c, 'list_terminals', {})
    expect(out).toMatch(/Tab 2 \(2 panes, side by side\):\n {2}- pane-web-2: Web01, right pane \(connected, focused in its tab\)/)
    expect(out).not.toContain('Secret01')
  })

  it('treat a terminal outside the session as not there, and never type into it', async () => {
    const c = await clientFor('grp-full')
    const out = await call(c, 'run_in_terminal', { terminal: 'pane-secret', command: 'id' })
    expect(out).toMatch(/No terminal "pane-secret"/)
    expect(asked.some((r) => r.kind === 'run')).toBe(false)
  })

  it('type the command and return its output when the policy allows it', async () => {
    const c = await clientFor('grp-full')
    const out = await call(c, 'run_in_terminal', { terminal: 'pane-web', command: 'echo hello' })
    expect(out).toContain('hello')
    expect(asked.find((r) => r.kind === 'run')).toMatchObject({ terminal: 'pane-web', command: 'echo hello', agent: 'Test Agent' })
  })

  it('refuse to type a change on a read-only profile, as execute_command would', async () => {
    const c = await clientFor('grp-read-only')
    const out = await call(c, 'run_in_terminal', { terminal: 'pane-web', command: 'rm -rf /var/www' })
    expect(out).toMatch(/Denied/)
    expect(asked.some((r) => r.kind === 'run')).toBe(false)
  })

  it('refuse more than one command line', async () => {
    const c = await clientFor('grp-full')
    const out = await call(c, 'run_in_terminal', { terminal: 'pane-web', command: 'ls\nrm -rf /' })
    expect(out).toMatch(/One command line only/)
    expect(asked.some((r) => r.kind === 'run')).toBe(false)
  })

  it('ask before closing a terminal, even where everything else is allowed', async () => {
    const c = await clientFor('grp-full')
    const prompts: string[] = []
    const off = onApprovalEvent((e) => {
      if (e.type !== 'created') return
      prompts.push(e.request.id)
      setTimeout(() => respondToApproval(e.request.id, 'denied'), 10)
    })
    try {
      const out = await call(c, 'arrange_terminal', { terminal: 'pane-web', action: 'close' })
      expect(prompts).toHaveLength(1)
      expect(out).not.toBe('Done.')
      expect(asked.some((r) => r.kind === 'arrange')).toBe(false)
    } finally {
      off()
    }
  })

  it('arrange without asking when it only moves things around', async () => {
    const c = await clientFor('grp-full')
    expect(await call(c, 'arrange_terminal', { terminal: 'pane-web', action: 'split_right' })).toMatch(/^Done/)
    expect(asked.find((r) => r.kind === 'arrange')).toMatchObject({ action: 'split-right', terminal: 'pane-web' })
  })
})
