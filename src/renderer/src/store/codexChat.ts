import { create } from 'zustand'
import {
  readAccount,
  readModels,
  readThread,
  DEFAULT_CHAT_SESSION_MODE,
  type ChatAccount,
  type ChatApprovalDecision,
  type ChatCall,
  type ChatCallResult,
  type ChatEvent,
  type ChatModel,
  type ChatSessionMode,
  type ChatStatus,
  type ChatThread
} from '../../../shared/codexChat'
import { activeTurn, applyNotification, emptyConversation, withHistory, type Conversation } from '../lib/codexChatState'
import { t } from '../lib/i18n'

// The Chat tab's state. Codex holds the conversations; this holds what the
// window shows of them: the list, the open one, and any question Codex is
// waiting on. Everything goes through window.pmfOps.codexChat, and main decides
// what each call actually asks Codex for.

export interface ChatApproval {
  id: number | string
  method: string
  params: Record<string, unknown>
}

interface CodexChatState {
  status: ChatStatus
  mode: ChatSessionMode
  account: ChatAccount | null
  signingIn: boolean
  models: ChatModel[]
  model: string | null
  effort: string | null
  threads: ChatThread[]
  threadsLoading: boolean
  search: string
  conversation: Conversation
  historyLoading: boolean
  approvals: ChatApproval[]
  error: string | null

  init: () => Promise<void>
  restart: () => Promise<void>
  refreshAccount: () => Promise<void>
  signIn: () => Promise<void>
  refreshThreads: () => Promise<void>
  setSearch: (q: string) => void
  newChat: () => void
  openThread: (id: string) => Promise<void>
  send: (text: string) => Promise<boolean>
  interrupt: () => Promise<void>
  archive: (id: string) => Promise<void>
  rename: (id: string, name: string) => Promise<void>
  answer: (id: number | string, decision: ChatApprovalDecision) => Promise<void>
  setMode: (mode: ChatSessionMode) => Promise<void>
  setModel: (model: string | null) => void
  setEffort: (effort: string | null) => void
  clearError: () => void
}

const api = (): typeof window.pmfOps.codexChat | undefined => window.pmfOps?.codexChat

async function call(c: ChatCall): Promise<ChatCallResult> {
  const a = api()
  if (!a) return { ok: false, error: t('chat.notAvailable') }
  return a.call(c)
}

let unsubscribe: (() => void) | null = null
let searchTimer: ReturnType<typeof setTimeout> | null = null

export const useCodexChat = create<CodexChatState>((set, get) => {
  const onEvent = (e: ChatEvent): void => {
    if (e.kind === 'status') {
      set({ status: e.status })
      if (e.status.state !== 'ready') set({ approvals: [] })
      return
    }
    if (e.kind === 'request') {
      const params = (typeof e.params === 'object' && e.params !== null ? e.params : {}) as Record<string, unknown>
      const threadId = typeof params.threadId === 'string' ? params.threadId : null
      // Only the open conversation can show the question; anything else is
      // declined rather than left waiting where nobody sees it.
      if (threadId && threadId !== get().conversation.threadId) {
        void api()?.respond(e.id, 'decline')
        return
      }
      set((s) => ({ approvals: [...s.approvals, { id: e.id, method: e.method, params }] }))
      return
    }
    const { method, params } = e
    if (method === 'serverRequest/resolved') {
      const rid = (params as { requestId?: unknown } | null)?.requestId
      set((s) => ({ approvals: s.approvals.filter((a) => String(a.id) !== String(rid)) }))
      return
    }
    if (method === 'account/updated' || method === 'account/login/completed') {
      set({ signingIn: false })
      void get().refreshAccount()
      return
    }
    if (method === 'thread/name/updated') {
      const p = params as { threadId?: unknown; threadName?: unknown }
      set((s) => ({
        threads: s.threads.map((t) =>
          t.id === p.threadId ? { ...t, name: typeof p.threadName === 'string' ? p.threadName : t.name } : t
        )
      }))
      return
    }
    if (method === 'turn/completed') {
      // The first turn is what puts a new conversation in the list, and the
      // preview and time change with every turn.
      void get().refreshThreads()
    }
    set((s) => ({ conversation: applyNotification(s.conversation, method, params) }))
  }

  return {
    status: { state: 'stopped' },
    mode: DEFAULT_CHAT_SESSION_MODE,
    account: null,
    signingIn: false,
    models: [],
    model: null,
    effort: null,
    threads: [],
    threadsLoading: false,
    search: '',
    conversation: emptyConversation(),
    historyLoading: false,
    approvals: [],
    error: null,

    init: async () => {
      const a = api()
      if (!a) return
      if (!unsubscribe) unsubscribe = a.onEvent(onEvent)
      const { status, mode } = await a.status()
      set({ status, mode })
      const started = status.state === 'ready' ? status : await a.start()
      set({ status: started })
      if (started.state !== 'ready') return
      await Promise.all([get().refreshAccount(), get().refreshThreads(), loadModels()])
    },

    restart: async () => {
      const a = api()
      if (!a) return
      set({ status: { state: 'starting' }, approvals: [] })
      const s = await a.restart()
      set({ status: s })
      if (s.state === 'ready') await Promise.all([get().refreshAccount(), get().refreshThreads(), loadModels()])
    },

    refreshAccount: async () => {
      const r = await call({ method: 'account/read' })
      if (r.ok) set({ account: readAccount(r.result) })
    },

    signIn: async () => {
      set({ signingIn: true, error: null })
      const r = await call({ method: 'account/login/start' })
      if (!r.ok) set({ signingIn: false, error: r.error })
    },

    refreshThreads: async () => {
      set({ threadsLoading: true })
      const q = get().search.trim()
      const r = await call({ method: 'thread/list', params: q ? { searchTerm: q } : {} })
      if (r.ok) {
        const data = (r.result as { data?: unknown[] } | null)?.data ?? []
        set({ threads: data.map(readThread).filter((t): t is ChatThread => t !== null) })
      }
      set({ threadsLoading: false })
    },

    setSearch: (q) => {
      set({ search: q })
      if (searchTimer) clearTimeout(searchTimer)
      searchTimer = setTimeout(() => void get().refreshThreads(), 250)
    },

    newChat: () => {
      declineAll()
      set({ conversation: emptyConversation(), approvals: [], error: null })
    },

    openThread: async (id) => {
      if (get().conversation.threadId === id) return
      declineAll()
      set({ conversation: emptyConversation(id), approvals: [], historyLoading: true, error: null })
      const resumed = await call({ method: 'thread/resume', params: { threadId: id } })
      if (!resumed.ok) {
        set({ historyLoading: false, error: resumed.error })
        return
      }
      // Pages of turns, oldest first. A long conversation stops at ten pages.
      let cursor: string | null = null
      const turns: unknown[] = []
      for (let page = 0; page < 10; page++) {
        const r = await call({ method: 'thread/turns/list', params: { threadId: id, cursor } })
        if (!r.ok) {
          set({ error: r.error })
          break
        }
        const res = r.result as { data?: unknown[]; nextCursor?: unknown } | null
        turns.push(...(res?.data ?? []))
        cursor = typeof res?.nextCursor === 'string' ? res.nextCursor : null
        if (!cursor) break
      }
      if (get().conversation.threadId !== id) return
      set((s) => ({ conversation: withHistory(s.conversation, turns), historyLoading: false }))
    },

    send: async (text) => {
      const body = text.trim()
      if (!body) return false
      set({ error: null })
      let threadId = get().conversation.threadId
      const { model, effort } = get()
      if (!threadId) {
        const r = await call({ method: 'thread/start', params: { model } })
        if (!r.ok) {
          set({ error: r.error })
          return false
        }
        const started = readThread((r.result as { thread?: unknown } | null)?.thread)
        if (!started) {
          set({ error: t('chat.noThread') })
          return false
        }
        threadId = started.id
        set({ conversation: emptyConversation(threadId) })
      }
      const r = await call({ method: 'turn/start', params: { threadId, text: body, model, effort } })
      if (!r.ok) {
        set({ error: r.error })
        return false
      }
      return true
    },

    interrupt: async () => {
      const { conversation } = get()
      const turn = activeTurn(conversation)
      if (!conversation.threadId || !turn) return
      const r = await call({ method: 'turn/interrupt', params: { threadId: conversation.threadId, turnId: turn.id } })
      if (!r.ok) set({ error: r.error })
    },

    archive: async (id) => {
      const r = await call({ method: 'thread/archive', params: { threadId: id } })
      if (!r.ok) {
        set({ error: r.error })
        return
      }
      if (get().conversation.threadId === id) get().newChat()
      set((s) => ({ threads: s.threads.filter((t) => t.id !== id) }))
    },

    rename: async (id, name) => {
      const r = await call({ method: 'thread/name/set', params: { threadId: id, name } })
      if (!r.ok) set({ error: r.error })
      else set((s) => ({ threads: s.threads.map((t) => (t.id === id ? { ...t, name: name.trim() } : t)) }))
    },

    answer: async (id, decision) => {
      set((s) => ({ approvals: s.approvals.filter((a) => a.id !== id) }))
      await api()?.respond(id, decision)
    },

    setMode: async (mode) => {
      const r = await api()?.setMode(mode)
      if (r?.ok) set({ mode: r.mode })
    },

    setModel: (model) => {
      const m = get().models.find((x) => x.id === model)
      set({ model, effort: m && get().effort && !m.efforts.includes(get().effort!) ? null : get().effort })
    },
    setEffort: (effort) => set({ effort }),
    clearError: () => set({ error: null })
  }

  async function loadModels(): Promise<void> {
    const r = await call({ method: 'model/list' })
    if (r.ok) set({ models: readModels(r.result) })
  }

  /** Leaving a conversation answers its open questions with no. */
  function declineAll(): void {
    for (const a of get().approvals) void api()?.respond(a.id, 'decline')
  }
})
