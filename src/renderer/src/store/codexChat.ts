import { create } from 'zustand'
import {
  isMethodNotFound,
  readAccount,
  readModels,
  readUsage,
  readThread,
  DEFAULT_CHAT_SESSION_MODE,
  type ChatAccount,
  type ChatApprovalDecision,
  type ChatElicitationAnswer,
  type ChatUserInputAnswer,
  type ChatCall,
  type ChatCallResult,
  type ChatEvent,
  type ChatModel,
  type ChatSessionMode,
  type ChatStatus,
  type ChatThread
} from '../../../shared/codexChat'
import {
  activeTurn,
  applyNotification,
  bindPending,
  codexTurns,
  dropPending,
  emptyConversation,
  isBusy,
  threadTitle,
  withHistory,
  withLocalItem,
  withPending,
  type Conversation
} from '../lib/codexChatState'
import { t } from '../lib/i18n'
import type { ChatBuiltin, ChatCommandsSnapshot } from '../../../shared/chatCommands'

// The Chat tab's state. Codex holds the conversations; this holds what the
// window shows of them: the list, the open one, and any question Codex is
// waiting on. Everything goes through window.pmfOps.codexChat, and main decides
// what each call actually asks Codex for.

export interface ChatApproval {
  id: number | string
  method: string
  params: Record<string, unknown>
}

/** How wide the conversation column is. */
export type ChatWidth = 'narrow' | 'normal' | 'wide' | 'full'
export const CHAT_WIDTHS: readonly ChatWidth[] = ['narrow', 'normal', 'wide', 'full']
const WIDTH_KEY = 'pmf-ops.chat.width'

function savedWidth(): ChatWidth {
  try {
    const v = localStorage.getItem(WIDTH_KEY)
    return (CHAT_WIDTHS as readonly string[]).includes(v ?? '') ? (v as ChatWidth) : 'normal'
  } catch {
    return 'normal'
  }
}

export type ChatAnswer = ChatApprovalDecision | ChatElicitationAnswer | ChatUserInputAnswer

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
  width: ChatWidth
  /** Set while an earlier message is being rewritten. */
  editing: boolean
  /** The "/" menu: the provider's commands, from main's cache. Null until read. */
  commands: ChatCommandsSnapshot | null

  init: () => Promise<void>
  restart: () => Promise<void>
  refreshAccount: () => Promise<void>
  signIn: () => Promise<void>
  refreshThreads: () => Promise<void>
  setSearch: (q: string) => void
  newChat: () => void
  openThread: (id: string) => Promise<void>
  send: (text: string, attachments?: string[]) => Promise<boolean>
  /** Rewrites an earlier message: the conversation up to it is kept, the rest is replaced. */
  edit: (turnId: string, text: string) => Promise<boolean>
  interrupt: () => Promise<void>
  archive: (id: string) => Promise<void>
  remove: (id: string) => Promise<boolean>
  removeAll: () => Promise<number>
  rename: (id: string, name: string) => Promise<void>
  answer: (id: number | string, decision: ChatAnswer) => Promise<void>
  setWidth: (w: ChatWidth) => void
  exportCurrent: () => Promise<{ ok: boolean; path?: string; error?: string }>
  setMode: (mode: ChatSessionMode) => Promise<void>
  setModel: (model: string | null) => void
  setEffort: (effort: string | null) => void
  clearError: () => void
  /** Reads the "/" menu's list; main refreshes a stale one in the background. */
  loadCommands: () => Promise<void>
  /** Runs one of PMF Ops's own "/" commands. False when it could not. */
  runBuiltin: (name: ChatBuiltin['name']) => Promise<boolean>
}

const api = (): typeof window.pmfOps.codexChat | undefined => window.pmfOps?.codexChat

async function call(c: ChatCall): Promise<ChatCallResult> {
  const a = api()
  if (!a) return { ok: false, error: t('chat.notAvailable') }
  return a.call(c)
}

let unsubscribe: (() => void) | null = null
let searchTimer: ReturnType<typeof setTimeout> | null = null
let pendingSeq = 0
let localSeq = 0

export const useCodexChat = create<CodexChatState>((set, get) => {
  const onEvent = (e: ChatEvent): void => {
    if (e.kind === 'status') {
      set({ status: e.status })
      if (e.status.state !== 'ready') set({ approvals: [] })
      return
    }
    if (e.kind === 'commands') {
      set({ commands: e.commands })
      return
    }
    // The rings have their own store (codexUsage.ts).
    if (e.kind === 'usage') return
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
    width: savedWidth(),
    editing: false,
    commands: null,

    init: async () => {
      const a = api()
      if (!a) return
      if (!unsubscribe) unsubscribe = a.onEvent(onEvent)
      // The cached list first: the menu works before Codex has started.
      void get().loadCommands()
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

    send: async (text, attachments = []) => {
      const body = text.trim()
      if (!body && !attachments.length) return false
      if (isBusy(get().conversation)) return false
      // On screen at once, marked as sending, until Codex echoes it back.
      const pendingId = `pending-${++pendingSeq}`
      set((s) => ({ error: null, conversation: withPending(s.conversation, { id: pendingId, text: body, images: attachments.length }) }))
      const ours = (): boolean => get().conversation.pending?.id === pendingId
      const fail = (error: string): false => {
        set((s) => ({ error, conversation: dropPending(s.conversation, pendingId) }))
        return false
      }
      let threadId = get().conversation.threadId
      const { model, effort } = get()
      if (!threadId) {
        const r = await call({ method: 'thread/start', params: { model } })
        if (!r.ok) return fail(r.error)
        const started = readThread((r.result as { thread?: unknown } | null)?.thread)
        if (!started) return fail(t('chat.noThread'))
        threadId = started.id
        // The person may have moved to another conversation meanwhile; this
        // one is theirs only while its message is still the pending one.
        // Kept, not replaced: replacing it here is what took the message away.
        if (ours()) set((s) => ({ conversation: { ...s.conversation, threadId } }))
      }
      const r = await call({ method: 'turn/start', params: { threadId, text: body, model, effort, attachments } })
      if (!r.ok) return fail(r.error)
      const turnId = (r.result as { turn?: { id?: unknown } } | null)?.turn?.id
      if (ours() && typeof turnId === 'string') set((s) => ({ conversation: bindPending(s.conversation, turnId) }))
      return true
    },

    edit: async (turnId, text) => {
      const body = text.trim()
      const { conversation, model } = get()
      const from = conversation.threadId
      if (!body || !from || isBusy(conversation) || get().editing) return false
      set({ editing: true, error: null })
      try {
        // The first message has nothing before it to keep: a fresh conversation.
        const first = codexTurns(conversation)[0]?.id === turnId
        let next: string
        if (first) {
          const r = await call({ method: 'thread/start', params: { model } })
          const started = r.ok ? readThread((r.result as { thread?: unknown } | null)?.thread) : null
          if (!started) {
            set({ error: t('chat.editFailed', { error: r.ok ? t('chat.noThread') : r.error }) })
            return false
          }
          next = started.id
        } else {
          const r = await call({ method: 'thread/fork', params: { threadId: from, beforeTurnId: turnId, model } })
          const forked = r.ok ? readThread((r.result as { thread?: unknown } | null)?.thread) : null
          if (!forked) {
            set({ error: t('chat.editFailed', { error: r.ok ? t('chat.noThread') : r.error }) })
            return false
          }
          next = forked.id
        }
        const keep = conversation.turns.slice(0, conversation.turns.findIndex((x) => x.id === turnId))
        declineAll()
        set({ conversation: { threadId: next, turns: keep, notice: null, pending: null }, approvals: [] })
        const old = get().threads.find((x) => x.id === from)
        if (old?.name) await call({ method: 'thread/name/set', params: { threadId: next, name: old.name } })
        const sent = await get().send(body)
        // The original goes to the archive rather than away: Codex can still list it.
        if (sent) await call({ method: 'thread/archive', params: { threadId: from } })
        void get().refreshThreads()
        return sent
      } finally {
        set({ editing: false })
      }
    },

    interrupt: async () => {
      const { conversation } = get()
      // A turn Codex has accepted but not yet started can be stopped too.
      const turnId = activeTurn(conversation)?.id ?? conversation.pending?.turnId
      if (!conversation.threadId || !turnId) return
      const r = await call({ method: 'turn/interrupt', params: { threadId: conversation.threadId, turnId } })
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

    remove: async (id) => {
      const r = await call({ method: 'thread/delete', params: { threadId: id } })
      if (!r.ok) {
        set({ error: t('chat.deleteFailed', { error: r.error }) })
        return false
      }
      if (get().conversation.threadId === id) get().newChat()
      set((s) => ({ threads: s.threads.filter((t) => t.id !== id) }))
      return true
    },

    removeAll: async () => {
      // Every page, not only the loaded one, and not filtered by the search box.
      const ids: string[] = []
      let cursor: string | null = null
      for (let page = 0; page < 40; page++) {
        const r = await call({ method: 'thread/list', params: { cursor } })
        if (!r.ok) break
        const res = r.result as { data?: unknown[]; nextCursor?: unknown } | null
        for (const th of (res?.data ?? []).map(readThread)) if (th) ids.push(th.id)
        cursor = typeof res?.nextCursor === 'string' ? res.nextCursor : null
        if (!cursor) break
      }
      let removed = 0
      for (const id of ids) {
        const r = await call({ method: 'thread/delete', params: { threadId: id } })
        if (r.ok) removed++
        else set({ error: t('chat.deleteFailed', { error: r.error }) })
      }
      get().newChat()
      await get().refreshThreads()
      return removed
    },

    setWidth: (width) => {
      set({ width })
      try {
        localStorage.setItem(WIDTH_KEY, width)
      } catch {
        /* the choice lasts this run */
      }
    },

    exportCurrent: async () => {
      const { conversation, threads } = get()
      if (!conversation.threadId || !conversation.turns.length) return { ok: false, error: t('chat.exportEmpty') }
      const thread = threads.find((x) => x.id === conversation.threadId)
      const title = thread ? threadTitle(thread, t('chat.untitled')) : t('chat.untitled')
      const r = await api()?.exportMarkdown(title, conversationMarkdown(title, conversation))
      if (!r) return { ok: false, error: t('chat.notAvailable') }
      if (r.ok) return { ok: true, path: r.path }
      return { ok: false, ...(r.error ? { error: r.error } : {}) }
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
    clearError: () => set({ error: null }),

    runBuiltin: async (name) => {
      set({ error: null })
      const refused = (r: Extract<ChatCallResult, { ok: false }>): false => {
        // Main has already taken the command out of the menu for this Codex.
        set({ error: isMethodNotFound(r) ? t('chat.builtin.unsupported', { command: `/${name}` }) : r.error })
        if (isMethodNotFound(r)) void get().loadCommands()
        return false
      }
      if (name === 'usage') {
        const r = await call({ method: 'account/rateLimits/read' })
        if (!r.ok) return refused(r)
        const item = { type: 'usage' as const, id: `usage-${++localSeq}`, usage: readUsage(r.result) }
        set((s) => ({ conversation: withLocalItem(s.conversation, item) }))
        return true
      }
      const { conversation } = get()
      if (!conversation.threadId || !codexTurns(conversation).length) {
        set({ error: t('chat.builtin.compactNothing') })
        return false
      }
      if (isBusy(conversation)) {
        set({ error: t('chat.builtin.compactBusy') })
        return false
      }
      const threadId = conversation.threadId
      const r = await call({ method: 'thread/compact/start', params: { threadId } })
      if (!r.ok) return refused(r)
      // Until Codex starts the compaction: its contextCompaction item, shown as
      // "Compacted", replaces this note.
      set((s) => (s.conversation.threadId === threadId ? { conversation: { ...s.conversation, notice: t('chat.builtin.compacting') } } : {}))
      return true
    },

    loadCommands: async () => {
      const a = api()
      if (!a?.commands) return
      try {
        set({ commands: await a.commands() })
      } catch {
        /* the menu stays as it was */
      }
    }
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

/** A conversation as Markdown: the messages and what was run, without the thinking. */
export function conversationMarkdown(title: string, c: Conversation, now = new Date()): string {
  const out = [`# ${title}`, '', `_Exported from PMF Ops on ${now.toISOString().slice(0, 16).replace('T', ' ')}_`, '']
  for (const turn of c.turns) {
    for (const item of turn.items) {
      if (item.type === 'userMessage') {
        const text = item.content.map((x) => x.text ?? (x.type === 'localImage' || x.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n')
        out.push('## You', '', text, '')
      } else if (item.type === 'agentMessage' && item.text) {
        out.push('## Codex', '', item.text, '')
      } else if (item.type === 'mcpToolCall') {
        out.push(`> PMF Ops tool \`${item.tool}\`: ${item.status}${item.error ? `, ${item.error.message}` : ''}`, '')
      } else if (item.type === 'commandExecution') {
        out.push(`> Ran on this computer: \`${item.command}\`${item.exitCode !== null ? ` (exit ${item.exitCode})` : ''}`, '')
      }
    }
    if (turn.error?.message) out.push(`> Error: ${turn.error.message}`, '')
  }
  return `${out.join('\n').trimEnd()}\n`
}
