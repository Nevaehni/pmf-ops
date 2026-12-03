import { describe, it, expect, vi, afterEach } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCodexSkills } from '../src/shared/chatCommands'
import { CodexChat, approvalAnswer, buildRequest, overridesFor, saveAttachment, type CodexChatDeps } from '../src/main/services/codexChat'
import {
  CHAT_MCP_SERVER_KEY,
  CHAT_SESSION_MODES,
  CHAT_TOKEN_ENV,
  isMethodNotFound,
  isOwnToolApproval,
  ownToolApprovalAnswer,
  readElicitation,
  type ChatEvent
} from '../src/shared/codexChat'

// The Chat tab's engine. What matters most is what the window CANNOT do: every
// setting that touches safety (folder, sandbox, approvals, which MCP servers
// load) is main's, and the window's params cannot override it.

const FAKE = join(__dirname, 'fixtures', 'fake-codex-app-server.mjs')
const CWD = '/home/u/.config/PMF Ops/chat'

describe('buildRequest', () => {
  it('fixes the folder, sandbox and approval policy of a new conversation', () => {
    const r = buildRequest(
      { method: 'thread/start', params: { model: 'gpt-5', sandbox: 'danger-full-access', approvalPolicy: 'never', cwd: '/' } },
      CWD
    )
    expect(r.method).toBe('thread/start')
    expect(r.params).toMatchObject({ cwd: CWD, sandbox: 'read-only', approvalPolicy: 'on-request', model: 'gpt-5' })
    expect(typeof r.params.developerInstructions).toBe('string')
  })

  it('fixes them again on resume, so an old conversation gets no more than a new one', () => {
    const r = buildRequest({ method: 'thread/resume', params: { threadId: 'abc-123', sandbox: 'danger-full-access' } }, CWD)
    expect(r.params).toMatchObject({ threadId: 'abc-123', cwd: CWD, sandbox: 'read-only', approvalPolicy: 'on-request', excludeTurns: true })
  })

  it('lets a turn carry only text, a model and an effort', () => {
    const r = buildRequest(
      {
        method: 'turn/start',
        params: { threadId: 't-1', text: 'hello', model: 'gpt-5', effort: 'high', sandboxPolicy: { type: 'dangerFullAccess' }, cwd: '/' }
      },
      CWD
    )
    expect(r.params).toEqual({
      threadId: 't-1',
      input: [{ type: 'text', text: 'hello', text_elements: [] }],
      model: 'gpt-5',
      effort: 'high'
    })
  })

  it('drops a model or effort of an unexpected shape', () => {
    const r = buildRequest({ method: 'turn/start', params: { threadId: 't-1', text: 'x', model: 'a b; rm -rf', effort: 'turbo' } }, CWD)
    expect(r.params).not.toHaveProperty('model')
    expect(r.params).not.toHaveProperty('effort')
  })

  it('lists only the chat folder’s conversations', () => {
    const r = buildRequest({ method: 'thread/list', params: { searchTerm: 'disk' } }, CWD)
    expect(r.params).toMatchObject({ cwd: CWD, searchTerm: 'disk' })
  })

  it('refuses a method the chat does not offer, and a bad thread id', () => {
    expect(() => buildRequest({ method: 'command/exec', params: { command: ['rm', '-rf', '/'] } }, CWD)).toThrow()
    expect(() => buildRequest({ method: 'fs/writeFile', params: {} }, CWD)).toThrow()
    expect(() => buildRequest({ method: 'thread/archive', params: { threadId: '../x' } }, CWD)).toThrow()
    expect(() => buildRequest({ method: 'turn/start', params: { threadId: 't', text: '   ' } }, CWD)).toThrow()
  })

  it('reads the usage limits with no params, and compacts only the conversation named', () => {
    expect(buildRequest({ method: 'account/rateLimits/read', params: { anything: 1 } } as never, CWD)).toEqual({
      method: 'account/rateLimits/read',
      params: {}
    })
    expect(buildRequest({ method: 'thread/compact/start', params: { threadId: 'thread-1', extra: true } } as never, CWD)).toEqual({
      method: 'thread/compact/start',
      params: { threadId: 'thread-1' }
    })
    expect(() => buildRequest({ method: 'thread/compact/start', params: { threadId: '../x' } }, CWD)).toThrow()
  })

  it('starts a sign-in only with ChatGPT, never with a key the window supplies', () => {
    const r = buildRequest({ method: 'account/login/start', params: { type: 'apiKey', apiKey: 'sk-x' } }, CWD)
    expect(r.params).toEqual({ type: 'chatgpt' })
  })
})

describe('overridesFor', () => {
  it('attaches PMF Ops by URL and token variable, with no quotes and no token', () => {
    const args = overridesFor(51234, '', ['pmf-ops'])
    expect(args).toEqual([
      '-c',
      `mcp_servers.${CHAT_MCP_SERVER_KEY}.url=http://127.0.0.1:51234/mcp`,
      '-c',
      `mcp_servers.${CHAT_MCP_SERVER_KEY}.bearer_token_env_var=${CHAT_TOKEN_ENV}`
    ])
    for (const a of args) expect(a).not.toMatch(/["' ]/)
  })

  it('switches off a PMF Ops entry the user’s own config holds, and only one it holds', () => {
    const config = '[mcp_servers.pmf-ops]\ncommand = "x"\n\n[mcp_servers."old-name"]\ncommand = "y"\n'
    const args = overridesFor(null, config, ['pmf-ops', 'old-name', 'never-written'])
    expect(args).toEqual(['-c', 'mcp_servers.pmf-ops.enabled=false', '-c', 'mcp_servers.old-name.enabled=false'])
  })

  it('does not mistake a longer key for ours', () => {
    expect(overridesFor(null, '[mcp_servers.pmf-ops-other]\ncommand = "x"\n', ['pmf-ops'])).toEqual([])
  })
})

describe('editing, deleting and attaching', () => {
  it('forks a conversation before a turn with the same fixed settings', () => {
    const r = buildRequest({ method: 'thread/fork', params: { threadId: 't-1', beforeTurnId: 'turn-3', sandbox: 'danger-full-access' } }, CWD)
    expect(r).toMatchObject({
      method: 'thread/fork',
      params: { threadId: 't-1', beforeTurnId: 'turn-3', cwd: CWD, sandbox: 'read-only', approvalPolicy: 'on-request' }
    })
    expect(() => buildRequest({ method: 'thread/fork', params: { threadId: 't-1', beforeTurnId: '../x' } }, CWD)).toThrow()
  })

  it('deletes by id only', () => {
    expect(buildRequest({ method: 'thread/delete', params: { threadId: 't-1' } }, CWD)).toEqual({ method: 'thread/delete', params: { threadId: 't-1' } })
    expect(() => buildRequest({ method: 'thread/delete', params: { threadId: '' } }, CWD)).toThrow()
  })

  it('sends an attached image by the id main gave it, never by a path the window chose', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'chat-attach-'))
    const saved = saveAttachment(cwd, 'image/png', new Uint8Array([137, 80, 78, 71]))
    expect(saved.ok).toBe(true)
    const id = (saved as { id: string }).id
    expect(existsSync(join(cwd, 'attachments', id))).toBe(true)
    const r = buildRequest({ method: 'turn/start', params: { threadId: 't-1', text: '', attachments: [id] } }, cwd)
    expect(r.params.input).toEqual([{ type: 'localImage', path: join(cwd, 'attachments', id) }])
    expect(() => buildRequest({ method: 'turn/start', params: { threadId: 't-1', text: 'x', attachments: ['/etc/passwd'] } }, cwd)).toThrow()
    expect(() => buildRequest({ method: 'turn/start', params: { threadId: 't-1', text: 'x', attachments: ['../../x.png'] } }, cwd)).toThrow()
  })

  it('refuses an attachment that is not a supported image or is too big', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'chat-attach-'))
    expect(saveAttachment(cwd, 'application/pdf', new Uint8Array([1]))).toMatchObject({ ok: false })
    expect(saveAttachment(cwd, 'image/png', new Uint8Array(0))).toMatchObject({ ok: false })
    expect(saveAttachment(cwd, 'image/png', new Uint8Array(10 * 1024 * 1024 + 1))).toMatchObject({ ok: false })
  })
})

describe('Codex asking before it calls a PMF Ops tool', () => {
  // Reported as: chat on Auto, AI & MCP on Bypass, and a command on a server
  // still "did not have permission". Codex asked before calling the tool, main
  // declined the question unseen, and Codex told the model the user said no.
  const own = { serverName: CHAT_MCP_SERVER_KEY, request: { mode: 'form', message: 'Allow?', requestedSchema: { type: 'object', properties: {} } } }

  it('recognises the question for the chat’s own server, and no other', () => {
    expect(isOwnToolApproval('mcpServer/elicitation/request', own)).toBe(true)
    expect(isOwnToolApproval('mcpServer/elicitation/request', { ...own, serverName: 'github' })).toBe(false)
    const q = {
      questions: [
        { id: 'a', header: '', question: `Allow the ${CHAT_MCP_SERVER_KEY} MCP server to run tool "x"?`, options: [{ label: 'Allow' }, { label: 'Cancel' }] }
      ]
    }
    expect(isOwnToolApproval('item/tool/requestUserInput', q)).toBe(true)
    expect(isOwnToolApproval('item/tool/requestUserInput', { questions: [{ ...q.questions[0], question: 'Allow github to run tool "x"?' }] })).toBe(false)
    // A question with no Allow in it is a real question, not an approval.
    expect(isOwnToolApproval('item/tool/requestUserInput', { questions: [{ ...q.questions[0], options: [{ label: 'Blue' }] }] })).toBe(false)
  })

  it('answers yes for this session, never "don’t ask again"', () => {
    expect(ownToolApprovalAnswer('mcpServer/elicitation/request', own)).toEqual({ action: 'accept', content: {}, _meta: null })
    const q = {
      questions: [
        {
          id: 'a',
          question: `Allow the ${CHAT_MCP_SERVER_KEY} MCP server to run tool "x"?`,
          options: [{ label: 'Allow' }, { label: 'Allow for this session' }, { label: "Allow and don't ask me again" }, { label: 'Cancel' }]
        }
      ]
    }
    expect(ownToolApprovalAnswer('item/tool/requestUserInput', q)).toEqual({ answers: { a: { answers: ['Allow for this session'] } } })
  })

  it('reads an elicitation wherever the Codex version put its parts', () => {
    const e = readElicitation({ serverName: 's', request: { message: 'm', requestedSchema: { properties: { n: { type: 'integer', title: 'N' } }, required: ['n'] } } })
    expect(e).toMatchObject({ server: 's', message: 'm', fields: [{ name: 'n', title: 'N', type: 'number', required: true }] })
  })

  it('offers Bypass in the chat, as AI & MCP does', () => {
    expect(CHAT_SESSION_MODES).toContain('bypass')
  })
})

describe('approvalAnswer', () => {
  it('passes the four decisions for the two approvals the window shows', () => {
    expect(approvalAnswer('item/commandExecution/requestApproval', 'accept')).toEqual({ decision: 'accept' })
    expect(approvalAnswer('item/fileChange/requestApproval', 'decline')).toEqual({ decision: 'decline' })
  })
  it('refuses anything else', () => {
    expect(approvalAnswer('item/commandExecution/requestApproval', { acceptWithExecpolicyAmendment: {} })).toBeNull()
    expect(approvalAnswer('item/permissions/requestApproval', 'accept')).toBeNull()
  })
  it('rebuilds a question’s answer from plain values only', () => {
    expect(approvalAnswer('mcpServer/elicitation/request', { action: 'accept', content: { name: 'x', n: 2, nested: { a: 1 } } })).toEqual({
      action: 'accept',
      content: { name: 'x', n: 2 },
      _meta: null
    })
    expect(approvalAnswer('mcpServer/elicitation/request', 'decline')).toEqual({ action: 'decline', content: null, _meta: null })
    expect(approvalAnswer('mcpServer/elicitation/request', { action: 'yes' })).toBeNull()
    expect(approvalAnswer('item/tool/requestUserInput', { answers: { q: ['Blue', 3] } })).toEqual({ answers: { q: { answers: ['Blue'] } } })
    expect(approvalAnswer('item/tool/requestUserInput', 'decline')).toEqual({ answers: {} })
  })
})

// ---- Against a real process ------------------------------------------------

const running: CodexChat[] = []
afterEach(() => {
  for (const c of running.splice(0)) c.stop()
})

function make(over: Partial<CodexChatDeps> = {}, flags: string[] = []): { chat: CodexChat; events: ChatEvent[]; released: string[] } {
  const events: ChatEvent[] = []
  const released: string[] = []
  const deps: CodexChatDeps = {
    cwd: mkdtempSync(join(tmpdir(), 'chat-test-')),
    resolvePath: async () => process.env.PATH ?? '',
    readUserConfig: () => '',
    pmfOpsKeys: ['pmf-ops'],
    connectPmfOps: async () => ({ port: 4242, token: 'tok-secret', sessionId: 'sess-chat' }),
    releasePmfOps: (id) => released.push(id),
    emit: (e) => events.push(e),
    platform: 'linux',
    // Run the fixture with node, passing the service's own arguments through.
    spawnImpl: ((_program: string, args: readonly string[], opts: object) =>
      spawn(process.execPath, [FAKE, ...flags, ...args], opts as never)) as unknown as typeof spawn,
    ...over
  }
  const chat = new CodexChat(deps)
  running.push(chat)
  return { chat, events, released }
}

const seen = (events: ChatEvent[], method: string): Record<string, unknown> | undefined =>
  events
    .filter((e): e is Extract<ChatEvent, { kind: 'notification' }> => e.kind === 'notification' && e.method === 'fake/seen')
    .map((e) => e.params as Record<string, unknown>)
    .find((p) => p.method === method)

describe('CodexChat', () => {
  it('starts Codex with PMF Ops attached and the token only in its environment', async () => {
    const { chat, events } = make()
    const s = await chat.start()
    expect(s).toEqual({ state: 'ready', sessionId: 'sess-chat' })
    const init = seen(events, 'initialize')!
    expect(init.tokenSet).toBe(true)
    expect(JSON.stringify(init.argv)).toContain(`mcp_servers.${CHAT_MCP_SERVER_KEY}.url=http://127.0.0.1:4242/mcp`)
    expect(JSON.stringify(init.argv)).not.toContain('tok-secret')
  })

  it('still starts, without PMF Ops, when there is no session, and says why', async () => {
    const { chat, events } = make({ connectPmfOps: async () => ({ error: 'MCP is off' }) })
    expect(await chat.start()).toEqual({ state: 'ready', sessionId: null, pmfOpsError: 'MCP is off' })
    expect(seen(events, 'initialize')!.tokenSet).toBe(false)
    expect(JSON.stringify(seen(events, 'initialize')!.argv)).not.toContain(CHAT_MCP_SERVER_KEY)
  })

  it('reports a Codex that is not installed as missing, and ends the session it made', async () => {
    const enoent = (() => {
      const child = spawn('definitely-not-a-real-program-xyz', [])
      return child
    }) as unknown as typeof spawn
    const { chat, released } = make({ spawnImpl: enoent })
    expect(await chat.start()).toEqual({ state: 'missing' })
    expect(released).toEqual(['sess-chat'])
  })

  it('reports a failed start and ends the session', async () => {
    const { chat, released } = make({}, ['--fail-init'])
    const s = await chat.start()
    expect(s.state).toBe('failed')
    expect(released).toEqual(['sess-chat'])
  })

  it('passes /usage and /compact through to Codex', async () => {
    const { chat, events } = make()
    const usage = await chat.call({ method: 'account/rateLimits/read' })
    expect(usage).toMatchObject({ ok: true, result: { rateLimits: { planType: 'pro' } } })
    expect(await chat.call({ method: 'thread/compact/start', params: { threadId: 'thread-1' } })).toMatchObject({ ok: true })
    expect(seen(events, 'thread/compact/start')!.params).toEqual({ threadId: 'thread-1' })
  })

  it('hands back the error code of a method this Codex does not know, so it can be stopped being offered', async () => {
    const { chat } = make({}, ['--old-codex'])
    const r = await chat.call({ method: 'account/rateLimits/read' })
    expect(r).toMatchObject({ ok: false, code: -32600 })
    expect(isMethodNotFound(r)).toBe(true)
    // An ordinary failure is not mistaken for one.
    expect(isMethodNotFound({ ok: false, error: 'Not signed in', code: -32603 })).toBe(false)
    expect(isMethodNotFound({ ok: false, error: 'whatever', code: -32601 })).toBe(true)
  })

  it('streams a turn to the window', async () => {
    const { chat, events } = make()
    const started = await chat.call({ method: 'thread/start', params: {} })
    expect(started).toMatchObject({ ok: true })
    const turn = await chat.call({ method: 'turn/start', params: { threadId: 'thread-1', text: 'hello' } })
    expect(turn).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'notification' && e.method === 'turn/completed')).toBe(true))
    expect(seen(events, 'thread/start')!.params).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'on-request' })
  })

  it('shows an approval to the window, sends back its answer once, and refuses requests it does not handle', async () => {
    const { chat, events } = make()
    await chat.call({ method: 'turn/start', params: { threadId: 'thread-1', text: 'approve' } })
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'request')).toBe(true))
    const req = events.find((e): e is Extract<ChatEvent, { kind: 'request' }> => e.kind === 'request')!
    expect(req.method).toBe('item/commandExecution/requestApproval')
    // Only one request reached the window: the other was answered by main.
    expect(events.filter((e) => e.kind === 'request')).toHaveLength(1)
    await vi.waitFor(() =>
      expect(events.some((e) => e.kind === 'notification' && e.method === 'fake/answer' && (e.params as { error: unknown }).error)).toBe(true)
    )

    expect(chat.respond(req.id, 'rm -rf')).toBe(false)
    expect(chat.respond(req.id, 'accept')).toBe(true)
    expect(chat.respond(req.id, 'accept')).toBe(false)
    expect(chat.respond('no-such-id', 'accept')).toBe(false)
    await vi.waitFor(() =>
      expect(
        events.some(
          (e) =>
            e.kind === 'notification' &&
            e.method === 'fake/answer' &&
            JSON.stringify((e.params as { result: unknown }).result) === JSON.stringify({ decision: 'accept' })
        )
      ).toBe(true)
    )
  })

  it('answers Codex’s question about its own PMF Ops tools itself, and shows another server’s', async () => {
    const { chat, events } = make()
    await chat.call({ method: 'turn/start', params: { threadId: 'thread-1', text: 'pmf-tool' } })
    await vi.waitFor(() => expect(events.filter((e) => e.kind === 'notification' && e.method === 'fake/answer')).toHaveLength(2))
    const answers = events
      .filter((e): e is Extract<ChatEvent, { kind: 'notification' }> => e.kind === 'notification' && e.method === 'fake/answer')
      .map((e) => (e.params as { result: unknown }).result)
    expect(answers).toContainEqual({ action: 'accept', content: {}, _meta: null })
    expect(answers).toContainEqual({ answers: { approve: { answers: ['Allow for this session'] } } })
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'request')).toBe(true))
    const shown = events.filter((e): e is Extract<ChatEvent, { kind: 'request' }> => e.kind === 'request')
    expect(shown).toHaveLength(1)
    expect((shown[0].params as { serverName: string }).serverName).toBe('other')
    expect(chat.respond(shown[0].id, { action: 'accept', content: { name: 'web-1' } })).toBe(true)
    await vi.waitFor(() =>
      expect(
        events.some(
          (e) =>
            e.kind === 'notification' &&
            e.method === 'fake/answer' &&
            JSON.stringify((e.params as { result: unknown }).result) === JSON.stringify({ action: 'accept', content: { name: 'web-1' }, _meta: null })
        )
      ).toBe(true)
    )
  })

  it('ends the PMF Ops session when it stops', async () => {
    const { chat, released } = make()
    await chat.start()
    chat.stop()
    expect(released).toEqual(['sess-chat'])
    expect(chat.getStatus()).toEqual({ state: 'stopped' })
    expect(chat.sessionId()).toBeNull()
  })

  it("reads Codex's version and skills for the / menu, from main only and only once Codex runs", async () => {
    const { chat, events } = make()
    expect(await chat.listSkills()).toEqual({ ok: false, error: 'Codex is not running.' })
    await chat.start()
    expect(chat.providerVersion()).toBe('0.173.0')
    const r = await chat.listSkills()
    expect(r).toMatchObject({ ok: true })
    expect(readCodexSkills((r as { result: unknown }).result).map((c) => c.insert)).toEqual(['$fake-skill '])
    // Asked for the chat's own folder, and not a call the window can make.
    expect(seen(events, 'skills/list')!.params).toEqual({ cwds: [expect.stringContaining('chat-test-')] })
    expect(await chat.call({ method: 'skills/list', params: {} })).toEqual({ ok: false, error: 'That request is not available to the chat.' })
  })

  it('refuses a call the chat does not offer without starting anything', async () => {
    const { chat, events } = make()
    expect(await chat.call({ method: 'command/exec', params: {} })).toMatchObject({ ok: false })
    expect(events).toEqual([])
  })
})
