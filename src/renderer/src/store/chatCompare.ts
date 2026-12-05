import { create } from 'zustand'
import { useApp } from './app'
import { useCodexChat } from './codexChat'
import { t } from '../lib/i18n'
import { improveModelOf } from '../../../shared/codexHelper'

/**
 * Compare, in the Chat tab: one message answered twice, as written (A) and
 * with improve-prompt (B), side by side, and the user keeps one.
 *
 * Both run on the read-only Codex (main/services/codexHelper.ts), each on a
 * copy of the open conversation (or a new one), so neither can change a
 * server whatever the Chat's profile is. Keeping one makes its copy the
 * conversation: the Chat opens it, the other copy is deleted, and the
 * original is archived, not deleted, since it holds everything up to here.
 * Keeping neither deletes both copies and goes back to the original.
 */

export type CompareSideId = 'plain' | 'improved'

export interface CompareSide {
  id: CompareSideId
  state: 'improving' | 'running' | 'done' | 'failed'
  threadId?: string
  text?: string
  error?: string
  /** B's prompt after improving, when it changed. */
  prompt?: string
  /** B was sent as written: improving took too long or failed. */
  note?: 'timeout' | 'failed'
  /** Names this side's run in the stream events. */
  streamId?: string
}

interface CompareState {
  /** The message being compared, while a comparison is open. */
  message: string | null
  /** The conversation it was asked in; null for a new one. */
  original: string | null
  sides: CompareSide[]
  error: string | null
  start: (message: string) => Promise<void>
  keep: (id: CompareSideId) => Promise<void>
  keepNeither: () => Promise<void>
}

const empty = { message: null, original: null, sides: [], error: null }

/** A copy not kept: deleted by the read-only Codex, which holds it. */
async function deleteThread(id: string | undefined): Promise<void> {
  if (id) await window.pmfOps?.codexHelper?.deleteThread(id)
}

let streamSeq = 0

export const useChatCompare = create<CompareState>((set, get) => {
  const patch = (id: CompareSideId, p: Partial<CompareSide>): void =>
    set((s) => ({ sides: s.sides.map((x) => (x.id === id ? { ...x, ...p } : x)) }))

  return {
    ...empty,

    start: async (message) => {
      const helper = window.pmfOps?.codexHelper
      if (!helper || get().message !== null) return
      const chat = useCodexChat.getState()
      const original = chat.conversation.threadId
      const model = chat.model ?? undefined
      const effort = chat.effort ?? undefined
      set({
        message,
        original,
        error: null,
        sides: [
          { id: 'plain', state: 'running', streamId: `cmp-${++streamSeq}` },
          { id: 'improved', state: 'improving', streamId: `cmp-${++streamSeq}` }
        ]
      })
      // The text of each side as Codex writes it, so an answer grows in place
      // instead of arriving all at once.
      const stop = helper.onStream?.((e) => {
        const side = get().sides.find((x) => x.streamId === e.streamId)
        if (!side || side.state === 'done' || side.state === 'failed') return
        patch(side.id, e.phase === 'improve' ? { prompt: e.text } : { text: e.text })
      })
      const streamOf = (id: CompareSideId): string | undefined => get().sides.find((x) => x.id === id)?.streamId
      const run = async (id: CompareSideId, text: string): Promise<void> => {
        const r = await helper.compareRun({ threadId: original, text, model, effort, streamId: streamOf(id) })
        // Closed meanwhile: what it made is not wanted.
        if (get().message !== message) {
          if (r.threadId) void deleteThread(r.threadId)
          return
        }
        if (r.ok) patch(id, { state: 'done', threadId: r.threadId, text: r.text })
        else patch(id, { state: 'failed', threadId: r.threadId, error: r.timedOut ? t('chat.compare.tooLong') : r.error })
      }
      const improved = async (): Promise<void> => {
        const model = improveModelOf(useApp.getState().settings.aiImproveModel, useCodexChat.getState().models)
        const r = await helper.improve({ prompt: message, context: {}, model, streamId: streamOf('improved') })
        if (get().message !== message) return
        const note = r.note === 'timeout' || r.note === 'failed' ? r.note : undefined
        patch('improved', { state: 'running', prompt: r.improved ? r.prompt : undefined, ...(note ? { note } : {}) })
        await run('improved', r.prompt)
      }
      try {
        await Promise.all([run('plain', message), improved()])
      } finally {
        stop?.()
      }
    },

    keep: async (id) => {
      const { sides, original } = get()
      const kept = sides.find((s) => s.id === id)
      if (!kept?.threadId || kept.state !== 'done') return
      for (const s of sides) if (s.id !== id) await deleteThread(s.threadId)
      // The copy was written by the read-only Codex; it lets go before the
      // Chat opens it (a conversation has one writer at a time).
      await window.pmfOps?.codexHelper?.release(kept.threadId)
      await useCodexChat.getState().openThread(kept.threadId)
      // Everything up to the comparison is in the kept copy; the original stays
      // in the Chat's archive rather than being deleted.
      if (original) await window.pmfOps?.codexChat?.call({ method: 'thread/archive', params: { threadId: original } })
      set(empty)
      await useCodexChat.getState().refreshThreads()
    },

    keepNeither: async () => {
      const { sides } = get()
      set(empty)
      for (const s of sides) await deleteThread(s.threadId)
      await useCodexChat.getState().refreshThreads()
    }
  }
})
