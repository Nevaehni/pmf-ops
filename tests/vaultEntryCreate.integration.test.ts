import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// "Create vault entries over MCP." An agent the user hands a secret to had
// nowhere to put it but the chat. create_vault_entry puts it in the vault, and
// what it must never become is a way to touch a credential the agent was NOT
// given: so it only adds, it asks every time short of Bypass, it never prompts
// for the master password, the secret appears in no approval and no audit row,
// and nothing it answers depends on what the vault already holds.

const vault = vi.hoisted(() => ({
  exists: true,
  stage: 'open' as 'open' | 'secured' | 'locked',
  entryReads: 0
}))

vi.mock('../src/main/services/vault', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/services/vault')>()
  return {
    ...real,
    vaultStatus: () => ({ exists: vault.exists, unlocked: vault.stage !== 'locked', stage: vault.stage }),
    // Counted, and holding the very name the tests save: a name check would
    // have to read this, and a name check is an oracle for what the vault holds.
    vaultEntriesForResolve: () => {
      vault.entryReads++
      return [{ id: 'v1', name: 'Grafana admin', kind: 'login', workspaceId: 'ws' }]
    }
  }
})

const { refreshMcpDataCache } = await import('../src/main/services/mcpDataCache')
const { setAssignment, resetPolicyCacheForTests } = await import('../src/main/services/policyStore')
const { listAudit } = await import('../src/main/services/auditLog')
type SessionMode = import('../src/shared/mcp').SessionMode
type ApprovalRequest = import('../src/shared/mcp').ApprovalRequest
const { setMcpConfig, createSession, resetMcpAuthForTests } = await import('../src/main/services/mcpAuth')
const { startMcpServer, stopMcpServer, vaultEntryFromArgs } = await import('../src/main/services/mcpServer')
const { onApprovalEvent, respondToApproval } = await import('../src/main/services/approvals')
const { setAgentConfigWriter } = await import('../src/main/services/agentConfigWrite')
const { describeConsequence, riskReasons } = await import('../src/shared/approvalRisk')
type AgentConfigRequest = import('../src/main/services/agentConfigWrite').AgentConfigRequest

const PORT = 18771
const SECRET = 'hunter2-correct-horse-battery'

let written: AgentConfigRequest[] = []

beforeAll(async () => {
  resetPolicyCacheForTests()
  resetMcpAuthForTests()
  refreshMcpDataCache({
    workspaces: [
      { id: 'ws', name: 'Personal' },
      { id: 'ws2', name: 'Work' }
    ],
    servers: []
  })
  setMcpConfig({ enabled: true, port: PORT, approvalTimeoutSeconds: 5 })
  setAgentConfigWriter((req) => {
    written.push(req)
    return Promise.resolve({ ok: true, id: 'v-new' })
  })
  await startMcpServer()
})

afterAll(async () => await stopMcpServer())

beforeEach(() => {
  written = []
  vault.exists = true
  vault.stage = 'open'
  vault.entryReads = 0
  setAssignment({ level: 'workspace', workspaceId: 'ws' }, 'grp-full')
})

async function clientFor(groupId: string, mode?: SessionMode): Promise<Client> {
  const { token } = createSession({
    agentName: mode ? `Vault Agent (${mode})` : 'Vault Agent',
    workspaces: [{ id: 'ws', name: 'Personal' }],
    groupId,
    groupName: groupId,
    ttlMinutes: null,
    mode
  })
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  })
  const c = new Client({ name: 'vault-entry', version: '1.0.0' })
  await c.connect(transport)
  return c
}

async function call(c: Client, args: Record<string, unknown>): Promise<string> {
  const r = (await c.callTool({ name: 'create_vault_entry', arguments: args })) as { content: { text: string }[] }
  return r.content.map((x) => x.text).join('\n')
}

function watch(decision: 'approved' | 'denied'): { stop: () => void; asked: ApprovalRequest[] } {
  const asked: ApprovalRequest[] = []
  const stop = onApprovalEvent((e) => {
    if (e.type === 'created') {
      asked.push(e.request)
      respondToApproval(e.request.id, decision)
    }
  })
  return { stop, asked }
}

const login = { name: 'Grafana admin', kind: 'login', username: 'admin', secret: SECRET, url: 'https://grafana.example' }

describe('create_vault_entry', () => {
  it('saves a login after asking, even on Full Access, and keeps the secret out of the approval and the audit log', async () => {
    const a = watch('approved')
    const c = await clientFor('grp-full')
    try {
      const out = await call(c, login)
      expect(out).toContain('Saved "Grafana admin" in the vault')
      expect(a.asked).toHaveLength(1)
      const asked = a.asked[0]
      expect(asked.structural).toEqual({ kind: 'vaultEntryCreate', name: 'Grafana admin', workspace: 'Personal' })
      expect(JSON.stringify(asked)).not.toContain(SECRET)

      const req = written[0] as Extract<AgentConfigRequest, { kind: 'vault.add' }>
      expect(req.kind).toBe('vault.add')
      expect(req.workspaceId).toBe('ws')
      expect(req.entry).toMatchObject({ kind: 'login', username: 'admin', secret: SECRET, url: 'https://grafana.example' })

      expect(JSON.stringify(listAudit())).not.toContain(SECRET)
    } finally {
      a.stop()
      await c.close()
    }
  })

  it('writes nothing when the user says no', async () => {
    const a = watch('denied')
    const c = await clientFor('grp-full')
    try {
      await call(c, { ...login, name: 'Refused' })
      expect(a.asked).toHaveLength(1)
      expect(written).toHaveLength(0)
    } finally {
      a.stop()
      await c.close()
    }
  })

  it('does not ask in a Bypass session, and audits it as bypassed', async () => {
    const a = watch('approved')
    const c = await clientFor('grp-full', 'bypass')
    try {
      await call(c, { ...login, name: 'Bypassed entry' })
      expect(a.asked).toHaveLength(0)
      expect(written).toHaveLength(1)
      const row = listAudit().find((e) => e.action.startsWith('Save vault entry "Bypassed entry"'))
      expect(row?.approval).toBe('bypassed')
    } finally {
      a.stop()
      await c.close()
    }
  })

  it('is refused in a Read-only session', async () => {
    const a = watch('approved')
    const c = await clientFor('grp-full', 'readOnly')
    try {
      const out = await call(c, { ...login, name: 'Read only' })
      expect(out).toMatch(/denied/i)
      expect(written).toHaveLength(0)
    } finally {
      a.stop()
      await c.close()
    }
  })

  it('says to unlock the vault, without asking anyone, when it is locked or only secured', async () => {
    for (const stage of ['locked', 'secured'] as const) {
      vault.stage = stage
      const a = watch('approved')
      const c = await clientFor('grp-full')
      try {
        const out = await call(c, { ...login, name: `While ${stage}` })
        expect(out).toMatch(/unlock it in OpsMaxx/)
        expect(out).toMatch(/Do not ask them for the master password/)
        expect(a.asked).toHaveLength(0)
        expect(written).toHaveLength(0)
      } finally {
        a.stop()
        await c.close()
      }
    }
  })

  it('says there is no vault yet when there is none', async () => {
    vault.exists = false
    const c = await clientFor('grp-full')
    try {
      expect(await call(c, login)).toMatch(/no vault yet/)
      expect(written).toHaveLength(0)
    } finally {
      await c.close()
    }
  })

  it('never looks at what the vault holds, so its answer cannot say whether a name is taken', async () => {
    // A refusal for a taken name, before anyone was asked, would let an agent
    // test names one at a time and learn which entries a personal vault holds.
    const a = watch('approved')
    const c = await clientFor('grp-full')
    try {
      expect(await call(c, login)).toContain('Saved "Grafana admin" in the vault')
      expect(a.asked).toHaveLength(1)
      expect(written).toHaveLength(1)
      expect(vault.entryReads).toBe(0)
    } finally {
      a.stop()
      await c.close()
    }
  })

  it('imports nothing from the vault but its status', () => {
    // The runtime test above covers one path; this covers the next tool
    // someone adds. Credentials still reach SSH and databases through
    // credentialResolver, which is how a saved server authenticates; what may
    // not happen is the bridge itself reading an entry.
    const src = readFileSync('src/main/services/mcpServer.ts', 'utf8')
    const named = [...src.matchAll(/import\s*(type\s*)?\{([^}]*)\}\s*from\s*'\.\/vault'/g)].flatMap((m) =>
      m[2]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
    expect(named).toEqual(['vaultStatus'])
    // Nor a namespace or default import, which would reach every export.
    expect(src).not.toMatch(/import\s+(\*\s+as\s+\w+|\w+)\s+from\s*'\.\/vault'/)
  })
})

describe('what an entry may hold', () => {
  const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----'

  it('takes each kind with the fields that kind shows', () => {
    expect(vaultEntryFromArgs({ name: ' Token ', kind: 'key', secret: 'abc', url: 'https://api' })).toMatchObject({
      name: 'Token',
      kind: 'key',
      secret: 'abc'
    })
    expect(vaultEntryFromArgs({ name: 'Deploy key', kind: 'sshkey', privateKey: pem, username: 'deploy' })).toMatchObject({
      kind: 'sshkey',
      privateKey: `${pem}\n`
    })
    expect(vaultEntryFromArgs({ name: 'Runbook', kind: 'note', notes: 'Restart order: db, api, web' })).toMatchObject({
      kind: 'note'
    })
  })

  it('refuses a value in a field the kind would hide, rather than saving it out of sight', () => {
    expect(vaultEntryFromArgs({ name: 'n', kind: 'note', notes: 'x', secret: 's' })).toEqual({
      error: 'secret does not apply to a note entry.'
    })
    expect(vaultEntryFromArgs({ name: 'k', kind: 'key', secret: 's', username: 'u' })).toEqual({
      error: 'username does not apply to a key entry.'
    })
  })

  it('refuses an entry missing the one thing it is for', () => {
    expect(vaultEntryFromArgs({ name: 'l', kind: 'login', username: 'u' })).toHaveProperty('error')
    expect(vaultEntryFromArgs({ name: 'k', kind: 'key' })).toHaveProperty('error')
    expect(vaultEntryFromArgs({ name: 'n', kind: 'note', notes: '   ' })).toHaveProperty('error')
    expect(vaultEntryFromArgs({ name: 's', kind: 'sshkey', privateKey: 'not a key' })).toHaveProperty('error')
  })

  it('caps the size of what one call can store', () => {
    expect(vaultEntryFromArgs({ name: 'big', kind: 'key', secret: 'x'.repeat(20_000) })).toEqual({
      error: 'secret is at most 16384 characters.'
    })
  })
})

describe('what the person approving is told', () => {
  it('describes saving a vault entry as that, not as adding a server', () => {
    const s = {
      capability: 'manageServers' as const,
      action: 'Save vault entry "Grafana admin" (login, username admin, credential supplied by the agent)',
      risk: 'high',
      // What the bridge sends: the entry's name where a server's would go, as
      // add_server sends the new server's.
      serverName: 'Grafana admin',
      workspaceName: 'Personal',
      structural: { kind: 'vaultEntryCreate' as const, name: 'Grafana admin', workspace: 'Personal' }
    }
    const said = `${riskReasons(s as never).join(' ')} ${describeConsequence(s as never).text}`
    expect(said).toContain('vault')
    expect(said).toContain('Grafana admin')
    expect(said).not.toMatch(/connection list|adds a server/i)
  })
})
