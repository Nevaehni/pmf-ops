// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { ChatPanel } from '../src/renderer/src/components/chat/ChatPanel'
import { useCodexChat } from '../src/renderer/src/store/codexChat'
import { emptyConversation } from '../src/renderer/src/lib/codexChatState'
import { stubBridge } from './setup/renderer'
import type { ChatCall, ChatEvent, ChatStatus } from '../src/shared/codexChat'

// The Chat tab as the user sees it: what stands in front of a conversation
// (no Codex, no sign-in), sending, and answering Codex's questions.

let emit: (e: ChatEvent) => void = () => {}
const calls: ChatCall[] = []
const respond = vi.fn(async () => true)

function bridge(opts: { status?: ChatStatus; signedIn?: boolean; threads?: unknown[] } = {}): void {
  const status = opts.status ?? { state: 'ready', sessionId: 'sess-1' }
  stubBridge({
    codexChat: {
      status: async () => ({ status, mode: 'ask' }),
      start: async () => status,
      restart: async () => status,
      respond,
      setMode: async (mode: string) => ({ ok: true, mode }),
      onEvent: (fn: (e: ChatEvent) => void) => {
        emit = fn
        return () => {}
      },
      call: async (c: ChatCall) => {
        calls.push(c)
        switch (c.method) {
          case 'account/read':
            return { ok: true, result: { account: opts.signedIn === false ? null : { type: 'chatgpt', email: 'me@example.com' } } }
          case 'thread/list':
            return { ok: true, result: { data: opts.threads ?? [] } }
          case 'model/list':
            return { ok: true, result: { data: [] } }
          case 'thread/start':
            return { ok: true, result: { thread: { id: 'thread-new', preview: '', createdAt: 1, updatedAt: 1 } } }
          default:
            return { ok: true, result: {} }
        }
      }
    }
  } as never)
}

beforeEach(() => {
  calls.length = 0
  respond.mockClear()
  useCodexChat.setState({
    status: { state: 'stopped' },
    account: null,
    threads: [],
    approvals: [],
    conversation: emptyConversation(),
    error: null,
    search: ''
  })
})

describe('ChatPanel', () => {
  it('says how to install Codex when it is not there', async () => {
    bridge({ status: { state: 'missing' } })
    render(<ChatPanel />)
    expect(await screen.findByText('Codex is not installed')).toBeTruthy()
    expect(screen.getByText('npm install -g @openai/codex')).toBeTruthy()
  })

  it('offers sign-in when Codex has no account', async () => {
    bridge({ signedIn: false })
    render(<ChatPanel />)
    fireEvent.click(await screen.findByRole('button', { name: /Sign in with ChatGPT/ }))
    await waitFor(() => expect(calls.some((c) => c.method === 'account/login/start')).toBe(true))
  })

  it('lists earlier conversations and starts a new one on the first message', async () => {
    bridge({ threads: [{ id: 't-old', preview: 'Why is web-01 slow?', name: null, createdAt: 1, updatedAt: 1 }] })
    render(<ChatPanel />)
    expect(await screen.findByText('Why is web-01 slow?')).toBeTruthy()
    const box = screen.getByRole('textbox', { name: /Ask about your servers/ })
    fireEvent.change(box, { target: { value: 'How full is the disk on db-02?' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(calls.some((c) => c.method === 'turn/start')).toBe(true))
    const turn = calls.find((c) => c.method === 'turn/start') as Extract<ChatCall, { method: 'turn/start' }>
    expect(turn.params).toMatchObject({ threadId: 'thread-new', text: 'How full is the disk on db-02?' })
  })

  it('shows what streams in, and a question Codex asks, and sends the answer', async () => {
    bridge()
    render(<ChatPanel />)
    await screen.findByText('Chat with Codex')
    act(() => useCodexChat.setState({ conversation: emptyConversation('thread-new') }))
    act(() => {
      emit({ kind: 'notification', method: 'turn/started', params: { threadId: 'thread-new', turn: { id: 'turn-1', items: [], status: 'inProgress' } } })
      emit({ kind: 'notification', method: 'item/agentMessage/delta', params: { threadId: 'thread-new', turnId: 'turn-1', itemId: 'a1', delta: 'Checking **db-02**' } })
      emit({
        kind: 'request',
        id: 7,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'thread-new', turnId: 'turn-1', itemId: 'c1', command: 'df -h' }
      })
    })
    expect(await screen.findByText('db-02')).toBeTruthy()
    expect(screen.getByText('Codex wants to run a command on this computer')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    await waitFor(() => expect(respond).toHaveBeenCalledWith(7, 'decline'))
    expect(screen.queryByText('Codex wants to run a command on this computer')).toBeNull()
  })

  it('declines a question from a conversation that is not open', async () => {
    bridge()
    render(<ChatPanel />)
    await screen.findByText('Chat with Codex')
    act(() => useCodexChat.setState({ conversation: emptyConversation('thread-a') }))
    act(() => emit({ kind: 'request', id: 9, method: 'item/fileChange/requestApproval', params: { threadId: 'thread-b' } }))
    await waitFor(() => expect(respond).toHaveBeenCalledWith(9, 'decline'))
  })
})
