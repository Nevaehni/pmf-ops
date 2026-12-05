import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  CodexHelper,
  COMMAND_INSTRUCTIONS,
  COMPARE_INSTRUCTIONS,
  IMPROVE_INSTRUCTIONS,
  IMPROVE_TIMEOUT_MS,
  HELPER_THREAD_TTL_MS,
  TurnWaiter,
  contextLines,
  parseCommandReply,
  sanitizeContext
} from '../src/main/services/codexHelper'
import { buildRequest } from '../src/main/services/codexChat'
import { improveModelOf } from '../src/shared/codexHelper'
import type { ChatCallResult } from '../src/shared/codexChat'

// The read-only Codex behind the command helper, improve-prompt and compare.
// Its process and PMF Ops session are main's (index.ts); what is tested here is
// what it asks Codex and how it reads the answers.

describe('reading a command reply', () => {
  it('takes the command from its code block and the sentence around it', () => {
    expect(parseCommandReply('```sh\nsudo systemctl restart nginx\n```\nRestarts nginx.')).toEqual({
      command: 'sudo systemctl restart nginx',
      explanation: 'Restarts nginx.'
    })
  })

  it('takes a bare one-liner as the command, and prose as no command', () => {
    expect(parseCommandReply('df -h /var')).toEqual({ command: 'df -h /var', explanation: '' })
    expect(parseCommandReply('That cannot be done with one command.')).toEqual({
      command: '',
      explanation: 'That cannot be done with one command.'
    })
  })
})

describe('the context sent with a request', () => {
  it('keeps only short strings, and says when the terminal is local', () => {
    expect(sanitizeContext({ serverName: ' web-1 ', os: 3, local: 'yes' })).toEqual({
      serverName: 'web-1',
      os: undefined,
      shell: undefined,
      cwd: undefined
    })
    expect(contextLines({ local: true, os: 'macOS' })).toBe("Terminal: on the user's own computer, not on a server\nTarget system: macOS")
    expect(contextLines({ serverName: 'web-1', cwd: '/srv' })).toBe('Server (as named in PMF Ops): web-1\nCurrent directory: /srv')
  })
})

describe('the instructions', () => {
  it('never let the helper act, and say compare is read-only', () => {
    expect(COMMAND_INSTRUCTIONS).toMatch(/run themselves/)
    expect(COMMAND_INSTRUCTIONS).toMatch(/never try to change anything/)
    expect(IMPROVE_INSTRUCTIONS).toMatch(/Do not answer it yourself/)
    expect(COMPARE_INSTRUCTIONS).toMatch(/read-only mode/)
  })
})

describe('forking a whole conversation', () => {
  it('leaves out the fork point when none is given, and checks one that is', () => {
    const whole = buildRequest({ method: 'thread/fork', params: { threadId: 't-1' } }, '/c')
    expect(whole.params).not.toHaveProperty('beforeTurnId')
    expect(whole.params.sandbox).toBe('read-only')
    expect(() => buildRequest({ method: 'thread/fork', params: { threadId: 't-1', beforeTurnId: '../x' } }, '/c')).toThrow()
  })
})

describe('the improve model', () => {
  it('is the one picked, else Luna, else Codex default', () => {
    expect(improveModelOf('gpt-x', [{ id: 'luna-1' }])).toBe('gpt-x')
    expect(improveModelOf(undefined, [{ id: 'big' }, { id: 'gpt-luna-mini' }])).toBe('gpt-luna-mini')
    expect(improveModelOf(undefined, [{ id: 'big' }])).toBeUndefined()
  })
})

/** A Codex that answers each turn with `reply`, after `delay` ms. */
function fakeCodex(reply: (text: string) => string | null, delay = 0) {
  const waiter = new TurnWaiter()
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const threads: { instructions: string; cwd?: string; forkOf?: string; model?: string }[] = []
  let n = 0
  const codex = {
    startOwnThread: vi.fn(async (o: { instructions: string; cwd?: string; forkOf?: string; model?: string }) => {
      threads.push(o)
      return { ok: true, result: { thread: { id: `th-${++n}` } } } as ChatCallResult
    }),
    call: vi.fn(async (c: unknown) => {
      const { method, params = {} } = c as { method: string; params?: Record<string, unknown> }
      calls.push({ method, params })
      if (method === 'turn/start') {
        const threadId = params.threadId as string
        const answer = reply(params.text as string)
        if (answer !== null) {
          setTimeout(() => {
            waiter.onEvent({
              kind: 'notification',
              method: 'item/completed',
              params: { threadId, turnId: 'tu', item: { id: 'm1', type: 'agentMessage', text: answer } }
            })
            waiter.onEvent({
              kind: 'notification',
              method: 'turn/completed',
              params: { threadId, turn: { id: 'tu', status: 'completed', items: [] } }
            })
          }, delay)
        }
        return { ok: true, result: { turn: { id: 'tu' } } } as ChatCallResult
      }
      if (method === 'thread/list') {
        return {
          ok: true,
          result: {
            data: [
              { id: 'old', updatedAt: Math.floor((Date.now() - HELPER_THREAD_TTL_MS - 60_000) / 1000) },
              { id: 'new', updatedAt: Math.floor(Date.now() / 1000) }
            ]
          }
        } as ChatCallResult
      }
      return { ok: true, result: null } as ChatCallResult
    })
  }
  return { helper: new CodexHelper(codex, waiter, '/data/chat'), calls, threads }
}

describe('the command helper', () => {
  it('asks on a read-only thread of its own and gives back the command', async () => {
    const { helper, threads, calls } = fakeCodex(() => '```bash\nls -la /etc/nginx\n```\nLists the nginx config.')
    const r = await helper.command({ request: 'show nginx config', ctx: { serverName: 'web-1' } })
    expect(r).toEqual({ ok: true, command: 'ls -la /etc/nginx', explanation: 'Lists the nginx config.', improved: undefined })
    expect(threads[0].instructions).toBe(COMMAND_INSTRUCTIONS)
    expect(threads[0].cwd).toBeUndefined()
    expect(calls.find((c) => c.method === 'turn/start')?.params.text).toBe(
      'Request: show nginx config\nServer (as named in PMF Ops): web-1'
    )
  })

  it('improves the request first when asked, and deletes the improve thread', async () => {
    const { helper, threads, calls } = fakeCodex((text) =>
      text.startsWith('Request: why is it slow') && !text.includes('nginx 1.24')
        ? 'why is nginx 1.24 slow, with 900 open connections'
        : '```sh\nss -s\n```\nCounts sockets.'
    )
    const r = await helper.command({ request: 'why is it slow', ctx: { serverName: 'web-1' }, improve: { model: 'luna' } })
    expect(r.ok && r.improved).toEqual({ prompt: 'why is nginx 1.24 slow, with 900 open connections', improved: true })
    expect(threads.map((t) => t.instructions)).toEqual([IMPROVE_INSTRUCTIONS, COMMAND_INSTRUCTIONS])
    expect(threads[0].model).toBe('luna')
    expect(calls.filter((c) => c.method === 'thread/delete').map((c) => c.params.threadId)).toEqual(['th-1'])
  })
})

describe('improve-prompt', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('gives up after its time limit, interrupts, and sends the prompt as written', async () => {
    const { helper, calls } = fakeCodex(() => null)
    const p = helper.improve('restart it', { serverName: 'web-1' })
    await vi.advanceTimersByTimeAsync(IMPROVE_TIMEOUT_MS)
    expect(await p).toEqual({ prompt: 'restart it', improved: false, note: 'timeout' })
    expect(calls.some((c) => c.method === 'turn/interrupt')).toBe(true)
  })

  it('does nothing in a local terminal: there is no server to look at', async () => {
    const { helper, threads } = fakeCodex(() => 'x')
    expect(await helper.improve('list files', { local: true })).toEqual({ prompt: 'list files', improved: false, note: 'local' })
    expect(threads).toHaveLength(0)
  })
})

describe('compare', () => {
  it('answers on a read-only copy of the conversation, filed with the Chat', async () => {
    const { helper, threads } = fakeCodex(() => 'Disk is 81% full.')
    const r = await helper.compareRun({ threadId: 'chat-1', text: 'how full is the disk?' })
    expect(r).toMatchObject({ ok: true, text: 'Disk is 81% full.' })
    expect(threads[0]).toMatchObject({ instructions: COMPARE_INSTRUCTIONS, cwd: '/data/chat', forkOf: 'chat-1' })
  })
})

describe('tidying the helper folder', () => {
  it('deletes threads older than a week and keeps the rest', async () => {
    const { helper, calls } = fakeCodex(() => null)
    expect(await helper.prune()).toBe(1)
    expect(calls.filter((c) => c.method === 'thread/delete').map((c) => c.params.threadId)).toEqual(['old'])
  })
})

describe('the answer as it is written', () => {
  it('passes on the message so far with each delta, then finishes with the whole of it', async () => {
    const waiter = new TurnWaiter()
    const seen: string[] = []
    const w = waiter.wait('th-1', 5000, (t) => seen.push(t))
    const delta = (d: string): void =>
      waiter.onEvent({ kind: 'notification', method: 'item/agentMessage/delta', params: { threadId: 'th-1', turnId: 'tu', itemId: 'm1', delta: d } })
    delta('Disk ')
    delta('is ')
    delta('81% full.')
    // Another conversation's text is not this one's.
    waiter.onEvent({ kind: 'notification', method: 'item/agentMessage/delta', params: { threadId: 'th-2', itemId: 'x', delta: 'no' } })
    waiter.onEvent({ kind: 'notification', method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 'tu', status: 'completed', items: [] } } })
    expect(seen).toEqual(['Disk ', 'Disk is ', 'Disk is 81% full.'])
    expect(await w.promise).toMatchObject({ ok: true, text: 'Disk is 81% full.' })
  })
})
