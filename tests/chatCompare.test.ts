// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { stubBridge } from './setup/renderer'
import { useChatCompare } from '../src/renderer/src/store/chatCompare'
import { useCodexChat } from '../src/renderer/src/store/codexChat'
import { emptyConversation } from '../src/renderer/src/lib/codexChatState'
import type { ChatCall } from '../src/shared/codexChat'

// Compare in the Chat tab: the message answered as written and with
// improve-prompt, both on the read-only Codex, and the user keeps one.

const chatCalls: ChatCall[] = []
const compareRun = vi.fn()
const improve = vi.fn()
const openThread = vi.fn(async () => {})
const refreshThreads = vi.fn(async () => {})

beforeEach(() => {
  chatCalls.length = 0
  compareRun.mockReset()
  improve.mockReset()
  openThread.mockClear()
  useChatCompare.setState({ message: null, original: null, sides: [], error: null })
  useCodexChat.setState({ conversation: emptyConversation('orig-1'), model: 'gpt-x', effort: null, models: [], openThread, refreshThreads } as never)
  compareRun.mockImplementation(async (req: { text: string }) => ({
    ok: true,
    threadId: req.text.includes('nginx 1.24') ? 'fork-b' : 'fork-a',
    text: `answer to ${req.text}`,
    turnId: 't'
  }))
  improve.mockResolvedValue({ prompt: 'why is nginx 1.24 slow', improved: true })
  stubBridge({
    codexHelper: { compareRun, improve },
    codexChat: {
      call: async (c: ChatCall) => {
        chatCalls.push(c)
        return { ok: true, result: null }
      }
    }
  } as never)
})

describe('comparing two answers', () => {
  it('answers on copies of the open conversation, as written and improved', async () => {
    await useChatCompare.getState().start('why is it slow')
    expect(compareRun.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ threadId: 'orig-1', text: 'why is it slow', model: 'gpt-x' }),
        expect.objectContaining({ threadId: 'orig-1', text: 'why is nginx 1.24 slow' })
      ])
    )
    const sides = useChatCompare.getState().sides
    expect(sides.find((s) => s.id === 'plain')).toMatchObject({ state: 'done', threadId: 'fork-a' })
    expect(sides.find((s) => s.id === 'improved')).toMatchObject({ state: 'done', threadId: 'fork-b', prompt: 'why is nginx 1.24 slow' })
  })

  it('keeping one opens it, deletes the other copy and archives the original', async () => {
    await useChatCompare.getState().start('why is it slow')
    await useChatCompare.getState().keep('improved')
    expect(openThread).toHaveBeenCalledWith('fork-b')
    expect(chatCalls).toEqual([
      { method: 'thread/delete', params: { threadId: 'fork-a' } },
      { method: 'thread/archive', params: { threadId: 'orig-1' } }
    ])
    expect(useChatCompare.getState().message).toBeNull()
  })

  it('keeping neither deletes both copies and leaves the original alone', async () => {
    await useChatCompare.getState().start('why is it slow')
    await useChatCompare.getState().keepNeither()
    expect(chatCalls.map((c) => c.method)).toEqual(['thread/delete', 'thread/delete'])
    expect(chatCalls.some((c) => c.method === 'thread/archive')).toBe(false)
    expect(openThread).not.toHaveBeenCalled()
  })

  it('says when improving did not work, and still answers as written on that side', async () => {
    improve.mockResolvedValue({ prompt: 'why is it slow', improved: false, note: 'timeout' })
    await useChatCompare.getState().start('why is it slow')
    expect(useChatCompare.getState().sides.find((s) => s.id === 'improved')).toMatchObject({ state: 'done', note: 'timeout' })
  })
})
