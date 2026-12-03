import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Archive, Loader2, LogIn, MessageSquare, Pencil, Plus, RefreshCw, Send, Square, TriangleAlert } from 'lucide-react'
import { CHAT_SESSION_MODES, type ChatSessionMode, type ChatThread } from '../../../../shared/codexChat'
import { useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'
import { clsx } from '../../lib/format'
import { useCodexChat } from '../../store/codexChat'
import { activeTurn, threadTitle } from '../../lib/codexChatState'
import type { MessageKey } from '../../../../shared/i18n'
import { ChatApprovalCard, ChatTurnView } from './ChatItems'
import './chat.css'

// The Chat tab: a conversation with the user's own Codex, with PMF Ops
// attached. The list of earlier conversations on the left, the open one on the
// right. Codex keeps the conversations; see store/codexChat.ts.

/** How Codex is installed; the same on every platform. */
const INSTALL_COMMAND = 'npm install -g @openai/codex'

const MODE_LABEL: Record<ChatSessionMode, MessageKey> = {
  readOnly: 'shared.mcp.mode.readOnly.label',
  ask: 'shared.mcp.mode.ask.label',
  auto: 'shared.mcp.mode.auto.label'
}

function ThreadRow({ thread, active }: { thread: ChatThread; active: boolean }): React.JSX.Element {
  const t = useT()
  const openThread = useCodexChat((s) => s.openThread)
  const archive = useCodexChat((s) => s.archive)
  const rename = useCodexChat((s) => s.rename)
  const [editing, setEditing] = useState(false)
  const title = threadTitle(thread, t('chat.untitled'))
  const [draft, setDraft] = useState(title)
  if (editing) {
    return (
      <form
        className="chat-thread editing"
        onSubmit={(e) => {
          e.preventDefault()
          setEditing(false)
          if (draft.trim() && draft.trim() !== title) void rename(thread.id, draft)
        }}
      >
        <input
          className="input"
          autoFocus
          value={draft}
          aria-label={t('chat.renameLabel')}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
        />
      </form>
    )
  }
  return (
    <div className={clsx('chat-thread', active && 'active')}>
      <button type="button" className="chat-thread-open" onClick={() => void openThread(thread.id)} title={title}>
        <span className="chat-thread-title">{title}</span>
        <span className="chat-thread-time">{when(thread.updatedAt)}</span>
      </button>
      <span className="chat-thread-actions">
        <button
          type="button"
          className="chat-icon-btn"
          title={t('chat.rename')}
          aria-label={t('chat.rename')}
          onClick={() => {
            setDraft(title)
            setEditing(true)
          }}
        >
          <Pencil size={12} />
        </button>
        <button type="button" className="chat-icon-btn" title={t('chat.archive')} aria-label={t('chat.archive')} onClick={() => void archive(thread.id)}>
          <Archive size={12} />
        </button>
      </span>
    </div>
  )
}

/** Seconds since the epoch, as a short local date or time. */
function when(seconds: number): string {
  if (!seconds) return ''
  const d = new Date(seconds * 1000)
  const today = new Date()
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

function ThreadList(): React.JSX.Element {
  const t = useT()
  const threads = useCodexChat((s) => s.threads)
  const loading = useCodexChat((s) => s.threadsLoading)
  const search = useCodexChat((s) => s.search)
  const setSearch = useCodexChat((s) => s.setSearch)
  const newChat = useCodexChat((s) => s.newChat)
  const activeId = useCodexChat((s) => s.conversation.threadId)
  return (
    <aside className="chat-threads">
      <button type="button" className="btn primary chat-new" onClick={newChat}>
        <Plus size={14} /> {t('chat.newChat')}
      </button>
      <input
        className="input chat-search"
        value={search}
        placeholder={t('chat.searchPlaceholder')}
        aria-label={t('common.search')}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="chat-thread-list">
        {threads.map((th) => (
          <ThreadRow key={th.id} thread={th} active={th.id === activeId} />
        ))}
        {!threads.length && !loading && <div className="chat-thread-empty">{search ? t('chat.noMatches') : t('chat.noChats')}</div>}
      </div>
    </aside>
  )
}

function Composer(): React.JSX.Element {
  const t = useT()
  const send = useCodexChat((s) => s.send)
  const interrupt = useCodexChat((s) => s.interrupt)
  const running = useCodexChat((s) => activeTurn(s.conversation) !== null)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`
  }, [text])

  const submit = async (): Promise<void> => {
    if (!text.trim() || sending || running) return
    setSending(true)
    const ok = await send(text)
    setSending(false)
    if (ok) setText('')
  }

  return (
    <div className="chat-composer">
      <textarea
        ref={ref}
        className="chat-input"
        rows={1}
        value={text}
        placeholder={t('chat.placeholder')}
        aria-label={t('chat.placeholder')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      {running ? (
        <button type="button" className="btn chat-send" onClick={() => void interrupt()} title={t('chat.stop')} aria-label={t('chat.stop')}>
          <Square size={14} />
        </button>
      ) : (
        <button
          type="button"
          className="btn primary chat-send"
          disabled={!text.trim() || sending}
          onClick={() => void submit()}
          title={t('chat.send')}
          aria-label={t('chat.send')}
        >
          {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
        </button>
      )}
    </div>
  )
}

function Header(): React.JSX.Element {
  const t = useT()
  const mode = useCodexChat((s) => s.mode)
  const setMode = useCodexChat((s) => s.setMode)
  const models = useCodexChat((s) => s.models)
  const model = useCodexChat((s) => s.model)
  const setModel = useCodexChat((s) => s.setModel)
  const effort = useCodexChat((s) => s.effort)
  const setEffort = useCodexChat((s) => s.setEffort)
  const account = useCodexChat((s) => s.account)
  const current = models.find((m) => m.id === model) ?? models.find((m) => m.isDefault)
  return (
    <div className="chat-header">
      <label className="chat-header-field" title={t('chat.modeHint')}>
        <span>{t('chat.modeLabel')}</span>
        <select className="select" value={mode} onChange={(e) => void setMode(e.target.value as ChatSessionMode)}>
          {CHAT_SESSION_MODES.map((m) => (
            <option key={m} value={m}>
              {t(MODE_LABEL[m])}
            </option>
          ))}
        </select>
      </label>
      {models.length > 0 && (
        <label className="chat-header-field">
          <span>{t('chat.modelLabel')}</span>
          <select className="select" value={model ?? ''} onChange={(e) => setModel(e.target.value || null)}>
            <option value="">{t('chat.modelDefault')}</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {current && current.efforts.length > 0 && (
        <label className="chat-header-field">
          <span>{t('chat.effortLabel')}</span>
          <select className="select" value={effort ?? ''} onChange={(e) => setEffort(e.target.value || null)}>
            <option value="">{t('chat.modelDefault')}</option>
            {current.efforts.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        </label>
      )}
      <span className="chat-header-spacer" />
      {account?.signedIn && (
        <span className="chat-account" title={t('chat.signedInTip', { method: account.method ?? '' })}>
          {account.email ? t('chat.signedInAs', { who: account.email }) : t('chat.signedInWith', { method: account.method ?? '' })}
        </span>
      )}
    </div>
  )
}

function Conversation(): React.JSX.Element {
  const t = useT()
  const conversation = useCodexChat((s) => s.conversation)
  const loading = useCodexChat((s) => s.historyLoading)
  const approvals = useCodexChat((s) => s.approvals)
  const answer = useCodexChat((s) => s.answer)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  // Follow the answer as it streams, unless the reader has scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [conversation, approvals])

  const empty = !conversation.turns.length && !loading
  return (
    <div
      className="chat-scroll"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
    >
      <div className="chat-column">
        {loading && (
          <div className="chat-working">
            <Loader2 size={13} className="spin" /> {t('chat.loadingHistory')}
          </div>
        )}
        {empty && (
          <div className="chat-welcome">
            <MessageSquare size={28} />
            <h3>{t('chat.welcomeTitle')}</h3>
            <p>{t('chat.welcomeBody')}</p>
          </div>
        )}
        {conversation.turns.map((turn) => (
          <ChatTurnView key={turn.id} turn={turn} />
        ))}
        {conversation.notice && <div className="chat-notice">{conversation.notice}</div>}
        {approvals.map((a) => (
          <ChatApprovalCard key={String(a.id)} approval={a} onAnswer={(d) => void answer(a.id, d)} />
        ))}
      </div>
    </div>
  )
}

/** What stands between the user and a conversation: no Codex, no sign-in, a failed start. */
function useGate(): React.JSX.Element | null {
  const t = useT()
  const status = useCodexChat((s) => s.status)
  const account = useCodexChat((s) => s.account)
  const signingIn = useCodexChat((s) => s.signingIn)
  const signIn = useCodexChat((s) => s.signIn)
  const restart = useCodexChat((s) => s.restart)

  if (status.state === 'starting' || status.state === 'stopped') {
    return (
      <div className="empty">
        <Loader2 size={24} className="spin" />
        <p>{t('chat.starting')}</p>
      </div>
    )
  }
  if (status.state === 'missing') {
    return (
      <div className="empty">
        <div className="empty-icon">
          <TriangleAlert size={24} />
        </div>
        <h3>{t('chat.missingTitle')}</h3>
        <p>{t('chat.missingBody')}</p>
        <code className="chat-inline-code">{INSTALL_COMMAND}</code>
        <button type="button" className="btn" onClick={() => void restart()}>
          <RefreshCw size={14} /> {t('common.retry')}
        </button>
      </div>
    )
  }
  if (status.state === 'failed') {
    return (
      <div className="empty">
        <div className="empty-icon">
          <TriangleAlert size={24} />
        </div>
        <h3>{t('chat.failedTitle')}</h3>
        <p>{status.error}</p>
        <button type="button" className="btn" onClick={() => void restart()}>
          <RefreshCw size={14} /> {t('common.retry')}
        </button>
      </div>
    )
  }
  if (account && !account.signedIn) {
    return (
      <div className="empty">
        <div className="empty-icon">
          <LogIn size={24} />
        </div>
        <h3>{t('chat.signInTitle')}</h3>
        <p>
          <Trans i18nKey="chat.signInBody" components={{ code: <code className="chat-inline-code" /> }} />
        </p>
        <button type="button" className="btn primary" disabled={signingIn} onClick={() => void signIn()}>
          {signingIn ? <Loader2 size={14} className="spin" /> : <LogIn size={14} />} {t('chat.signIn')}
        </button>
        {signingIn && <p className="chat-muted">{t('chat.signInWaiting')}</p>}
      </div>
    )
  }
  return null
}

export function ChatPanel(): React.JSX.Element {
  const t = useT()
  const init = useCodexChat((s) => s.init)
  const status = useCodexChat((s) => s.status)
  const error = useCodexChat((s) => s.error)
  const clearError = useCodexChat((s) => s.clearError)
  const gate = useGate()

  useEffect(() => {
    void init()
  }, [init])

  const pmfOpsError = status.state === 'ready' ? status.pmfOpsError : undefined
  return (
    <div className="main chat">
      <ThreadList />
      <section className="chat-main">
        {gate ?? (
          <>
            <Header />
            {pmfOpsError && (
              <div className="chat-banner">
                <TriangleAlert size={14} /> {t('chat.noPmfOps', { error: pmfOpsError })}
              </div>
            )}
            <Conversation />
            {error && (
              <div className="chat-banner error" role="alert">
                <TriangleAlert size={14} /> {error}
                <button type="button" className="btn sm ghost" onClick={clearError}>
                  {t('common.dismiss')}
                </button>
              </div>
            )}
            <Composer />
            <div className="chat-footnote">{t('chat.footnote')}</div>
          </>
        )}
      </section>
    </div>
  )
}
