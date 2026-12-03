// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { ChatPanel } from '../src/renderer/src/components/chat/ChatPanel'
import { useCodexChat } from '../src/renderer/src/store/codexChat'
import { emptyConversation } from '../src/renderer/src/lib/codexChatState'
import { stubBridge } from './setup/renderer'
import type { ChatCall, ChatCallResult, ChatEvent, ChatStatus } from '../src/shared/codexChat'
import type { ChatCommandsSnapshot } from '../src/shared/chatCommands'
import { useApp } from '../src/renderer/src/store/app'

// The Chat tab as the user sees it: what stands in front of a conversation
// (no Codex, no sign-in), sending, and answering Codex's questions.

let emit: (e: ChatEvent) => void = () => {}
const calls: ChatCall[] = []
const respond = vi.fn(async () => true)

function bridge(
  opts: {
    status?: ChatStatus
    signedIn?: boolean
    threads?: unknown[]
    commands?: ChatCommandsSnapshot
    /** Answers turn/start: hold it to see what is on screen before Codex answers. */
    turnStart?: () => Promise<ChatCallResult>
  } = {}
): void {
  const status = opts.status ?? { state: 'ready', sessionId: 'sess-1' }
  stubBridge({
    codexChat: {
      status: async () => ({ status, mode: 'ask' }),
      commands: async () => opts.commands ?? { provider: 'codex', commands: [], fetchedAt: null, refreshing: false, error: null },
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
          case 'turn/start':
            return opts.turnStart ? opts.turnStart() : { ok: true, result: { turn: { id: 'turn-1', items: [], status: 'inProgress' } } }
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
    search: '',
    commands: null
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

  // Reported as "in a new chat my message is gone for 1-2 seconds, and comes
  // back when the agent is active".
  it('shows the message the moment it is sent in a new chat, and once when Codex echoes it', async () => {
    let answer: (r: ChatCallResult) => void = () => {}
    bridge({ turnStart: () => new Promise((r) => (answer = r)) })
    render(<ChatPanel />)
    await screen.findByText('Chat with Codex')
    const box = screen.getByRole('textbox', { name: /Ask about your servers/ }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'How full is the disk on db-02?' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    // On screen, marked as sending, before Codex has answered anything.
    expect(await screen.findByText('How full is the disk on db-02?')).toBeTruthy()
    expect(screen.getByText('Sending…')).toBeTruthy()
    expect(box.value).toBe('')
    expect(screen.queryByText('Chat with Codex')).toBeNull()
    await waitFor(() => expect(calls.some((c) => c.method === 'turn/start')).toBe(true))
    await act(async () => answer({ ok: true, result: { turn: { id: 'turn-1', items: [], status: 'inProgress' } } }))
    expect(screen.getByText('How full is the disk on db-02?')).toBeTruthy()
    act(() => emit({ kind: 'notification', method: 'turn/started', params: { threadId: 'thread-new', turn: { id: 'turn-1', items: [], status: 'inProgress' } } }))
    expect(screen.getAllByText('How full is the disk on db-02?')).toHaveLength(1)
    act(() =>
      emit({
        kind: 'notification',
        method: 'item/started',
        params: { threadId: 'thread-new', turnId: 'turn-1', item: { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'How full is the disk on db-02?' }] } }
      })
    )
    expect(screen.getAllByText('How full is the disk on db-02?')).toHaveLength(1)
    expect(screen.queryByText('Sending…')).toBeNull()
  })

  it('puts the message back in the box when sending fails', async () => {
    bridge({ turnStart: async () => ({ ok: false, error: 'Codex is busy.' }) })
    render(<ChatPanel />)
    await screen.findByText('Chat with Codex')
    const box = screen.getByRole('textbox', { name: /Ask about your servers/ }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'check db-02' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(await screen.findByText('Codex is busy.')).toBeTruthy()
    await waitFor(() => expect(box.value).toBe('check db-02'))
    expect(screen.queryByText('Sending…')).toBeNull()
  })

  it('starts a new chat from the header, and leaves hiding the list to the one sidebar toggle', async () => {
    bridge({ threads: [{ id: 't-old', preview: 'Why is web-01 slow?', name: null, createdAt: 1, updatedAt: 1 }] })
    useApp.setState({ sidebarCollapsed: false })
    render(<ChatPanel />)
    await screen.findByText('Why is web-01 slow?')
    const newChat = screen.getByRole('button', { name: 'New chat' })
    // Nothing to leave yet.
    expect((newChat as HTMLButtonElement).disabled).toBe(true)
    act(() => useCodexChat.setState({ conversation: emptyConversation('t-old') }))
    fireEvent.click(newChat)
    expect(useCodexChat.getState().conversation.threadId).toBeNull()
    expect(screen.queryByRole('button', { name: /Hide chats|Show chats/ })).toBeNull()
    // Hidden with the sidebar, New chat stays in the header.
    act(() => useApp.setState({ sidebarCollapsed: true }))
    expect(screen.queryByText('Why is web-01 slow?')).toBeNull()
    expect(screen.getByRole('button', { name: 'New chat' })).toBeTruthy()
  })

  it("lists Codex's skills on /, filters them as you type, and inserts the chosen one with the keyboard", async () => {
    const skill = (name: string, description: string) => ({ name, title: name, description, insert: `$${name} `, scope: 'user' })
    bridge({
      commands: {
        provider: 'codex',
        commands: [skill('incident-report', 'Write an incident report'), skill('skill-creator', 'Create or update a skill')],
        fetchedAt: 1,
        refreshing: false,
        error: null
      }
    })
    render(<ChatPanel />)
    await screen.findByText('Chat with Codex')
    const box = screen.getByRole('textbox', { name: /Ask about your servers/ }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '/', selectionStart: 1, selectionEnd: 1 } })
    const menu = await screen.findByRole('listbox', { name: 'Codex skills' })
    expect(within(menu).getAllByRole('option').map((o) => o.textContent)).toEqual([
      expect.stringContaining('$incident-report'),
      expect.stringContaining('$skill-creator')
    ])
    fireEvent.change(box, { target: { value: '/sk', selectionStart: 3, selectionEnd: 3 } })
    expect(within(menu).getAllByRole('option')).toHaveLength(1)
    fireEvent.change(box, { target: { value: '/', selectionStart: 1, selectionEnd: 1 } })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(within(menu).getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('$skill-creator ')
    expect(screen.queryByRole('listbox')).toBeNull()
    // Choosing inserts; it does not send.
    expect(calls.some((c) => c.method === 'turn/start')).toBe(false)
  })

  it('closes the menu on Escape, and offers no commands it was not given', async () => {
    bridge()
    render(<ChatPanel />)
    await screen.findByText('Chat with Codex')
    const box = screen.getByRole('textbox', { name: /Ask about your servers/ }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '/', selectionStart: 1, selectionEnd: 1 } })
    const menu = await screen.findByRole('listbox', { name: 'Codex skills' })
    expect(within(menu).queryAllByRole('option')).toHaveLength(0)
    expect(within(menu).getByText(/has not listed its skills yet/)).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})
