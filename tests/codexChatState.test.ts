import { describe, it, expect } from 'vitest'
import { activeTurn, applyNotification, emptyConversation, threadTitle, withHistory } from '../src/renderer/src/lib/codexChatState'
import { readAccount, readItem, readModels } from '../src/shared/codexChat'

// What the chat shows, built from what Codex streams. The completed item is
// the authoritative one; deltas only fill in until it arrives.

const T = 'thread-1'
const turn = (status = 'inProgress') => ({ id: 'turn-1', items: [], status, error: null })

describe('applyNotification', () => {
  it('builds an answer from its deltas, then takes the completed item over them', () => {
    let c = emptyConversation(T)
    c = applyNotification(c, 'turn/started', { threadId: T, turn: turn() })
    c = applyNotification(c, 'item/agentMessage/delta', { threadId: T, turnId: 'turn-1', itemId: 'a1', delta: 'Hel' })
    c = applyNotification(c, 'item/agentMessage/delta', { threadId: T, turnId: 'turn-1', itemId: 'a1', delta: 'lo' })
    expect(c.turns[0].items).toEqual([{ type: 'agentMessage', id: 'a1', text: 'Hello' }])
    c = applyNotification(c, 'item/completed', { threadId: T, turnId: 'turn-1', item: { type: 'agentMessage', id: 'a1', text: 'Hello!' } })
    expect(c.turns[0].items).toEqual([{ type: 'agentMessage', id: 'a1', text: 'Hello!' }])
    expect(activeTurn(c)?.id).toBe('turn-1')
    c = applyNotification(c, 'turn/completed', { threadId: T, turn: turn('completed') })
    expect(activeTurn(c)).toBeNull()
    expect(c.turns[0].items).toHaveLength(1)
  })

  it('ignores another conversation', () => {
    const c = emptyConversation(T)
    expect(applyNotification(c, 'turn/started', { threadId: 'other', turn: turn() })).toBe(c)
  })

  it('keeps items in the order they started', () => {
    let c = emptyConversation(T)
    c = applyNotification(c, 'item/started', { threadId: T, turnId: 'turn-1', item: { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'hi' }] } })
    c = applyNotification(c, 'item/started', {
      threadId: T,
      turnId: 'turn-1',
      item: { type: 'mcpToolCall', id: 'm1', server: 'pmf-ops-chat', tool: 'list_servers', status: 'inProgress', arguments: {}, result: null, error: null }
    })
    c = applyNotification(c, 'item/started', { threadId: T, turnId: 'turn-1', item: { type: 'agentMessage', id: 'a1', text: '' } })
    expect(c.turns[0].items.map((i) => i.id)).toEqual(['u1', 'm1', 'a1'])
  })

  it('shows a retry as a passing note and a final error on its turn', () => {
    let c = applyNotification(emptyConversation(T), 'turn/started', { threadId: T, turn: turn() })
    c = applyNotification(c, 'error', { threadId: T, turnId: 'turn-1', willRetry: true, error: { message: 'Reconnecting... 2/5' } })
    expect(c.notice).toBe('Reconnecting... 2/5')
    c = applyNotification(c, 'error', { threadId: T, turnId: 'turn-1', willRetry: false, error: { message: 'Unauthorized' } })
    expect(c.notice).toBeNull()
    expect(c.turns[0].error).toEqual({ message: 'Unauthorized' })
  })

  it('collects command output and reasoning summaries', () => {
    let c = emptyConversation(T)
    c = applyNotification(c, 'item/commandExecution/outputDelta', { threadId: T, turnId: 'turn-1', itemId: 'c1', delta: 'a\n' })
    c = applyNotification(c, 'item/commandExecution/outputDelta', { threadId: T, turnId: 'turn-1', itemId: 'c1', delta: 'b\n' })
    c = applyNotification(c, 'item/reasoning/summaryTextDelta', { threadId: T, turnId: 'turn-1', itemId: 'r1', delta: 'Checking', summaryIndex: 1 })
    const [cmd, reasoning] = c.turns[0].items
    expect(cmd).toMatchObject({ type: 'commandExecution', aggregatedOutput: 'a\nb\n' })
    expect(reasoning).toMatchObject({ type: 'reasoning', summary: ['', 'Checking'] })
  })

  it('keeps turns that streamed in while the history loaded', () => {
    let c = applyNotification(emptyConversation(T), 'turn/started', { threadId: T, turn: { ...turn(), id: 'turn-9' } })
    c = withHistory(c, [{ id: 'turn-1', status: 'completed', items: [{ type: 'agentMessage', id: 'a', text: 'old' }] }])
    expect(c.turns.map((t) => t.id)).toEqual(['turn-1', 'turn-9'])
  })
})

describe('reading the protocol', () => {
  it('shows an item type it does not know as other, rather than dropping the conversation', () => {
    expect(readItem({ type: 'somethingNew', id: 'x' })).toEqual({ type: 'other', id: 'x', original: 'somethingNew' })
    expect(readItem({ type: 'agentMessage' })).toBeNull()
  })

  it('reads the account', () => {
    expect(readAccount({ account: null, requiresOpenaiAuth: true })).toEqual({ signedIn: false, method: null, email: null, plan: null })
    expect(readAccount({ account: { type: 'chatgpt', email: 'a@b.c', planType: 'plus' } })).toEqual({
      signedIn: true,
      method: 'ChatGPT',
      email: 'a@b.c',
      plan: 'plus'
    })
  })

  it('reads models, leaving out hidden ones', () => {
    expect(
      readModels({
        data: [
          { id: 'm1', model: 'gpt-x', displayName: 'GPT X', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'low', isDefault: true, hidden: false },
          { id: 'm2', model: 'secret', displayName: 'S', hidden: true }
        ]
      })
    ).toEqual([{ id: 'gpt-x', name: 'GPT X', efforts: ['low', 'high'], defaultEffort: 'low', isDefault: true }])
  })

  it('titles a conversation by its name, else its first line', () => {
    expect(threadTitle({ name: null, preview: 'check disk\nmore' }, 'New chat')).toBe('check disk')
    expect(threadTitle({ name: 'Disk', preview: 'x' }, 'New chat')).toBe('Disk')
    expect(threadTitle({ name: '', preview: '' }, 'New chat')).toBe('New chat')
  })
})
