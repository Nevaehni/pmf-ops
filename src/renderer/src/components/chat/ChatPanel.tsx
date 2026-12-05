import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { UsageRing } from './UsageRing'
import { ImproveToggle, useImproveOn } from './ImproveToggle'
import { ComparePanel } from './ComparePanel'
import { useChatCompare } from '../../store/chatCompare'
import { improveModelOf } from '../../../../shared/codexHelper'
import { dialogHoldsFocus } from '../../lib/dialogFocus'
import {
  Archive,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Download,
  FileText,
  ImageIcon,
  Loader2,
  LogIn,
  MessageSquare,
  MoveHorizontal,
  Paperclip,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Square,
  SquarePen,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  PictureInPicture2,
  X,
  Columns2
} from 'lucide-react'
import { CHAT_SESSION_MODES, type ChatSessionMode, type ChatThread } from '../../../../shared/codexChat'
import { t, useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'
import { clsx } from '../../lib/format'
import { useApp } from '../../store/app'
import { toast } from '../../store/toast'
import { copyText } from '../../lib/clipboard'
import { queueTerminalInput } from '../../lib/terminalInput'
import { CHAT_WIDTHS, useCodexChat, type ChatWidth } from '../../store/codexChat'
import { activeTurn, isBusy, threadTitle, visibleTurns } from '../../lib/codexChatState'
import type { MessageKey } from '../../../../shared/i18n'
import { ChatApprovalCard, ChatTurnView } from './ChatItems'
import { ChatPmfApprovals } from './ChatPmfApprovals'
import { readDroppedFiles, type PendingFile } from './chatFiles'
import { useCommandMenu } from './CommandMenu'
import './chat.css'
import { useChatPopout } from '../../store/chatPopout'

// The Chat tab: a conversation with the user's own Codex, with PMF Ops
// attached. The list of earlier conversations on the left (hidden with the
// sidebar toggle), the open one on the right. Codex keeps the conversations;
// see store/codexChat.ts.

/** How Codex is installed; the same on every platform. */
const INSTALL_COMMAND = 'npm install -g @openai/codex'

/**
 * Install Codex from the "not installed" screen: a terminal on this computer
 * opens with the command already typed and run, so the user sees npm's own
 * output and any question it asks. Without a local shell to open, the command
 * is copied instead and the user is told so.
 */
function installCodexInTerminal(): void {
  const st = useApp.getState()
  const shell = st.localShells.find((sh) => sh.isDefault) ?? st.localShells[0]
  if (!shell || st.settings.localTerminalEnabled === false) {
    copyText(INSTALL_COMMAND, { notify: t('chat.installNoTerminal') })
    return
  }
  st.openLocal(shell)
  const after = useApp.getState()
  const pane = after.activeTabId ? after.panes[after.activeTabId]?.panes[0] : undefined
  if (pane) queueTerminalInput(pane.id, INSTALL_COMMAND + '\r')
  after.setActivity('connections')
  toast(t('chat.installStarted'), 'ok')
}

const MODE_LABEL: Record<ChatSessionMode, MessageKey> = {
  readOnly: 'shared.mcp.mode.readOnly.label',
  ask: 'shared.mcp.mode.ask.label',
  auto: 'shared.mcp.mode.auto.label',
  bypass: 'shared.mcp.mode.bypass.label'
}

const MODE_DETAIL: Record<ChatSessionMode, MessageKey> = {
  readOnly: 'chat.access.readOnly',
  ask: 'chat.access.ask',
  auto: 'chat.access.auto',
  bypass: 'chat.access.bypass'
}

const WIDTH_LABEL: Record<ChatWidth, MessageKey> = {
  narrow: 'chat.width.narrow',
  normal: 'chat.width.normal',
  wide: 'chat.width.wide',
  full: 'chat.width.full'
}

/** A small menu that closes on outside click and Escape. */
function usePopover(): { open: boolean; setOpen: (o: boolean) => void; ref: React.RefObject<HTMLDivElement | null> } {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    // The document the menu is in: the Chat can be in a window of its own.
    const doc = ref.current?.ownerDocument ?? document
    doc.addEventListener('mousedown', down)
    doc.addEventListener('keydown', key)
    return () => {
      doc.removeEventListener('mousedown', down)
      doc.removeEventListener('keydown', key)
    }
  }, [open])
  return { open, setOpen, ref }
}

function ThreadRow({ thread, active }: { thread: ChatThread; active: boolean }): React.JSX.Element {
  const t = useT()
  const openThread = useCodexChat((s) => s.openThread)
  const archive = useCodexChat((s) => s.archive)
  const remove = useCodexChat((s) => s.remove)
  const rename = useCodexChat((s) => s.rename)
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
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
  if (confirming) {
    return (
      <div className="chat-thread confirming" role="group" aria-label={t('chat.deleteConfirm', { title })}>
        <span className="chat-thread-title">{t('chat.deleteConfirmShort')}</span>
        <button type="button" className="btn sm danger" autoFocus onClick={() => void remove(thread.id).then(() => setConfirming(false))}>
          {t('common.delete')}
        </button>
        <button type="button" className="btn sm ghost" onClick={() => setConfirming(false)}>
          {t('common.cancel')}
        </button>
      </div>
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
        <button type="button" className="chat-icon-btn danger" title={t('common.delete')} aria-label={t('common.delete')} onClick={() => setConfirming(true)}>
          <Trash2 size={12} />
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
  const removeAll = useCodexChat((s) => s.removeAll)
  const activeId = useCodexChat((s) => s.conversation.threadId)
  const [confirmAll, setConfirmAll] = useState(false)
  const [deleting, setDeleting] = useState(false)
  return (
    <aside className="chat-threads">
      {/* No hide button and no New chat here: the sidebar toggle in the
          title bar hides this list as it hides every page's sidebar, and New
          chat is in the conversation's header, where it stays when the list
          is hidden. */}
      <div className="chat-threads-head">
        <span className="chat-threads-title">{t('chat.chats')}</span>
      </div>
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
      {threads.length > 0 &&
        (confirmAll ? (
          <div className="chat-delete-all confirming" role="group">
            <span>{t('chat.deleteAllConfirm')}</span>
            <div className="chat-approval-actions">
              <button
                type="button"
                className="btn sm danger"
                disabled={deleting}
                onClick={() => {
                  setDeleting(true)
                  void removeAll().then((n) => {
                    setDeleting(false)
                    setConfirmAll(false)
                    toast(t('chat.deletedAll', { count: n }), 'ok')
                  })
                }}
              >
                {deleting ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />} {t('chat.deleteAll')}
              </button>
              <button type="button" className="btn sm ghost" disabled={deleting} onClick={() => setConfirmAll(false)}>
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="chat-delete-all linklike" onClick={() => setConfirmAll(true)}>
            <Trash2 size={12} /> {t('chat.deleteAll')}
          </button>
        ))}
    </aside>
  )
}

/** What PMF Ops lets the chat do on servers: the same profiles as AI & MCP, explained where they are picked. */
function AccessPicker(): React.JSX.Element {
  const t = useT()
  const mode = useCodexChat((s) => s.mode)
  const setMode = useCodexChat((s) => s.setMode)
  const { open, setOpen, ref } = usePopover()
  const [confirmBypass, setConfirmBypass] = useState(false)
  const pick = (m: ChatSessionMode): void => {
    if (m === 'bypass' && mode !== 'bypass' && !confirmBypass) {
      setConfirmBypass(true)
      return
    }
    setConfirmBypass(false)
    setOpen(false)
    void setMode(m)
  }
  return (
    <div className="chat-pop" ref={ref}>
      <button
        type="button"
        className={clsx('chat-chip', mode === 'bypass' && 'warn')}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('chat.access.title')}
        onClick={() => {
          setConfirmBypass(false)
          setOpen(!open)
        }}
      >
        <ShieldCheck size={13} /> {t(MODE_LABEL[mode])} <ChevronDown size={12} />
      </button>
      {open && (
        <div className="chat-pop-menu access" role="menu">
          <div className="chat-pop-title">{t('chat.access.title')}</div>
          <div className="chat-pop-intro">{t('chat.access.intro')}</div>
          {CHAT_SESSION_MODES.map((m) => (
            <button key={m} type="button" role="menuitemradio" aria-checked={m === mode} className={clsx('chat-pop-item', m === mode && 'active')} onClick={() => pick(m)}>
              <span className="chat-pop-check">{m === mode && <Check size={13} />}</span>
              <span>
                <span className="chat-pop-item-title">{t(MODE_LABEL[m])}</span>
                <span className="chat-pop-item-detail">{t(MODE_DETAIL[m])}</span>
              </span>
            </button>
          ))}
          {confirmBypass && (
            <div className="chat-pop-warn" role="alert">
              <TriangleAlert size={14} />
              <span>{t('chat.access.bypassConfirm')}</span>
              <button type="button" className="btn sm danger" onClick={() => pick('bypass')}>
                {t('chat.access.bypassYes')}
              </button>
            </div>
          )}
          <div className="chat-pop-foot">{t('chat.access.foot')}</div>
        </div>
      )}
    </div>
  )
}

function ModelPicker(): React.JSX.Element | null {
  const t = useT()
  const models = useCodexChat((s) => s.models)
  const model = useCodexChat((s) => s.model)
  const setModel = useCodexChat((s) => s.setModel)
  const effort = useCodexChat((s) => s.effort)
  const setEffort = useCodexChat((s) => s.setEffort)
  const { open, setOpen, ref } = usePopover()
  if (!models.length) return null
  const current = models.find((m) => m.id === model) ?? models.find((m) => m.isDefault)
  const name = model ? (models.find((m) => m.id === model)?.name ?? model) : t('chat.modelDefault')
  return (
    <div className="chat-pop" ref={ref}>
      <button type="button" className="chat-chip" aria-haspopup="menu" aria-expanded={open} title={t('chat.modelLabel')} onClick={() => setOpen(!open)}>
        {name}
        {effort ? <span className="chat-chip-sub">· {effort}</span> : null} <ChevronDown size={12} />
      </button>
      {open && (
        <div className="chat-pop-menu" role="menu">
          <div className="chat-pop-title">{t('chat.modelLabel')}</div>
          {[{ id: '', name: t('chat.modelDefault') }, ...models].map((m) => (
            <button
              key={m.id || 'default'}
              type="button"
              role="menuitemradio"
              aria-checked={(model ?? '') === m.id}
              className={clsx('chat-pop-item', (model ?? '') === m.id && 'active')}
              onClick={() => setModel(m.id || null)}
            >
              <span className="chat-pop-check">{(model ?? '') === m.id && <Check size={13} />}</span>
              <span className="chat-pop-item-title">{m.name}</span>
            </button>
          ))}
          {current && current.efforts.length > 0 && (
            <>
              <div className="chat-pop-title">{t('chat.effortLabel')}</div>
              <div className="chat-pop-segments">
                {['', ...current.efforts].map((e) => (
                  <button
                    key={e || 'default'}
                    type="button"
                    className={clsx('chat-seg', (effort ?? '') === e && 'active')}
                    aria-pressed={(effort ?? '') === e}
                    onClick={() => setEffort(e || null)}
                  >
                    {e || t('chat.effortDefault')}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function Composer({ files, setFiles, onPick }: { files: PendingFile[]; setFiles: (f: PendingFile[]) => void; onPick: () => void }): React.JSX.Element {
  const t = useT()
  const send = useCodexChat((s) => s.send)
  const interrupt = useCodexChat((s) => s.interrupt)
  // Stoppable once Codex has a turn for it, even before the turn has started.
  const running = useCodexChat((s) => activeTurn(s.conversation) !== null || Boolean(s.conversation.pending?.turnId))
  const busy = useCodexChat((s) => isBusy(s.conversation))
  const editing = useCodexChat((s) => s.editing)
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const threadId = useCodexChat((s) => s.conversation.threadId)

  // Ready to type on opening the Chat and on switching to a conversation, the
  // way a chat app is. Not from under a dialog, and not mid-typing elsewhere.
  useEffect(() => {
    const el = ref.current
    if (!el || dialogHoldsFocus()) return
    const at = el.ownerDocument.activeElement
    if (at && at !== el.ownerDocument.body && at !== el && at.matches('input, textarea, select, [contenteditable="true"]')) return
    el.focus()
  }, [threadId])

  // Grows with the text up to a limit, and only then scrolls. The border is
  // added back: scrollHeight leaves it out, and without it the box was always
  // two pixels short, which is what showed a scrollbar on one line of text.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    const border = el.offsetHeight - el.clientHeight
    const want = el.scrollHeight + border
    el.style.height = `${Math.min(want, 240)}px`
    el.style.overflowY = want > 240 ? 'auto' : 'hidden'
  }, [text])

  const commands = useCommandMenu(text, setText, ref)

  const improveOn = useImproveOn('chat')
  const [improving, setImproving] = useState(false)
  const comparing = useChatCompare((s) => s.message !== null)
  const startCompare = useChatCompare((s) => s.start)
  const ready = files.every((f) => f.state === 'ready')
  const canSend = (text.trim() || files.length > 0) && ready && !busy && !editing && !improving && !comparing
  // Compare runs on the read-only Codex, which cannot read images kept for the
  // Chat; text files go in the message and are fine.
  const hasImages = files.some((f) => f.kind === 'image')
  const canCompare = text.trim().length > 0 && ready && !busy && !editing && !improving && !comparing && !hasImages
  const compare = (): void => {
    if (!canCompare) return
    const body = `${text}${files.filter((f) => f.kind === 'text').map((f) => `\n\n<file name="${f.name}">\n${f.text ?? ''}\n</file>`).join('')}`
    setText('')
    setFiles([])
    void startCompare(body)
  }

  const submit = async (): Promise<void> => {
    if (!canSend) return
    const sentText = text
    const sentFiles = files
    const textParts = files.filter((f) => f.kind === 'text').map((f) => `\n\n<file name="${f.name}">\n${f.text ?? ''}\n</file>`)
    const ids = files.filter((f) => f.kind === 'image' && f.id).map((f) => f.id!)
    // The message moves into the conversation now, as it is sent, and comes
    // back to the box only if sending fails.
    setText('')
    setFiles([])
    let body = `${sentText}${textParts.join('')}`
    if (improveOn && sentText.trim()) {
      // A quick read-only look first; the message is sent as written when it
      // cannot (main/services/codexHelper.ts).
      setImproving(true)
      const r = await window.pmfOps?.codexHelper?.improve({
        prompt: body,
        context: {},
        model: improveModelOf(useApp.getState().settings.aiImproveModel, useCodexChat.getState().models)
      })
      setImproving(false)
      if (r?.improved) body = r.prompt
      else if (r?.note === 'timeout' || r?.note === 'failed') toast(t(r.note === 'timeout' ? 'chat.improve.timeout' : 'chat.improve.failed'), 'info')
    }
    const ok = await send(body, ids)
    if (!ok) {
      setText((now) => (now ? now : sentText))
      setFiles(sentFiles)
    }
  }

  return (
    <div className="chat-composer">
      {commands.menu}
      {files.length > 0 && (
        <div className="chat-files">
          {files.map((f) => (
            <span key={f.key} className={clsx('chat-file', f.state === 'error' && 'error')} title={f.error ?? f.name}>
              {f.state === 'loading' ? <Loader2 size={12} className="spin" /> : f.kind === 'image' ? <ImageIcon size={12} /> : <FileText size={12} />}
              <span className="chat-file-name">{f.name}</span>
              <button
                type="button"
                className="chat-icon-btn"
                aria-label={t('chat.removeFile', { name: f.name })}
                onClick={() => setFiles(files.filter((x) => x.key !== f.key))}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={ref}
        className="chat-input"
        rows={1}
        value={text}
        placeholder={t('chat.placeholder')}
        aria-label={t('chat.placeholder')}
        {...commands.inputProps}
        onChange={(e) => {
          setText(e.target.value)
          commands.onCaret()
        }}
        onSelect={commands.onCaret}
        onKeyDown={(e) => {
          if (commands.onKeyDown(e)) return
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      <div className="chat-composer-bar">
        <button type="button" className="chat-icon-btn round" title={t('chat.addFiles')} aria-label={t('chat.addFiles')} onClick={onPick}>
          <Paperclip size={15} />
        </button>
        <AccessPicker />
        <ModelPicker />
        <ImproveToggle surface="chat" />
        <UsageRing size="md" className="chat-usage-ring" />
        <span className="chat-header-spacer" />
        {improving && (
          <span className="chat-improving">
            <Loader2 size={12} className="spin" /> {t('chat.improve.improving')}
          </span>
        )}
        {!running && (
          <button
            type="button"
            className="btn sm chat-compare-btn"
            disabled={!canCompare}
            onClick={compare}
            title={hasImages ? t('chat.compare.noImages') : t('chat.compare.title')}
          >
            <Columns2 size={13} /> {t('chat.compare.button')}
          </button>
        )}
        {running ? (
          <button type="button" className="chat-send stop" onClick={() => void interrupt()} title={t('chat.stop')} aria-label={t('chat.stop')}>
            <Square size={12} />
          </button>
        ) : (
          <button type="button" className="chat-send" disabled={!canSend} onClick={() => void submit()} title={t('chat.send')} aria-label={t('chat.send')}>
            {busy || editing ? <Loader2 size={15} className="spin" /> : <ArrowUp size={16} />}
          </button>
        )}
      </div>
    </div>
  )
}

function WidthPicker(): React.JSX.Element {
  const t = useT()
  const width = useCodexChat((s) => s.width)
  const setWidth = useCodexChat((s) => s.setWidth)
  const { open, setOpen, ref } = usePopover()
  return (
    <div className="chat-pop" ref={ref}>
      <button type="button" className="chat-icon-btn" title={t('chat.width.title')} aria-label={t('chat.width.title')} aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoveHorizontal size={15} />
      </button>
      {open && (
        <div className="chat-pop-menu right" role="menu">
          <div className="chat-pop-title">{t('chat.width.title')}</div>
          {CHAT_WIDTHS.map((w) => (
            <button
              key={w}
              type="button"
              role="menuitemradio"
              aria-checked={w === width}
              className={clsx('chat-pop-item', w === width && 'active')}
              onClick={() => {
                setWidth(w)
                setOpen(false)
              }}
            >
              <span className="chat-pop-check">{w === width && <Check size={13} />}</span>
              <span className="chat-pop-item-title">{t(WIDTH_LABEL[w])}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Header({ inWindow }: { inWindow: boolean }): React.JSX.Element {
  const t = useT()
  const popOut = useChatPopout((s) => s.popOut)
  const account = useCodexChat((s) => s.account)
  const threads = useCodexChat((s) => s.threads)
  const conversation = useCodexChat((s) => s.conversation)
  const exportCurrent = useCodexChat((s) => s.exportCurrent)
  const newChat = useCodexChat((s) => s.newChat)
  const thread = threads.find((x) => x.id === conversation.threadId)
  const title = thread ? threadTitle(thread, t('chat.untitled')) : t('chat.untitled')
  const canExport = conversation.turns.length > 0
  // Nothing to leave on a conversation that has not started.
  const fresh = !conversation.threadId && !conversation.pending
  return (
    <div className="chat-header">
      <button
        type="button"
        className="chat-icon-btn"
        disabled={fresh}
        title={t('chat.newChat')}
        aria-label={t('chat.newChat')}
        onClick={newChat}
      >
        <SquarePen size={15} />
      </button>
      <span className="chat-title">{title}</span>
      <span className="chat-header-spacer" />
      {account?.signedIn && (
        <span className="chat-account" title={t('chat.signedInTip', { method: account.method ?? '' })}>
          {account.email ? t('chat.signedInAs', { who: account.email }) : t('chat.signedInWith', { method: account.method ?? '' })}
        </span>
      )}
      <WidthPicker />
      <button
        type="button"
        className="chat-icon-btn"
        disabled={!canExport}
        title={t('chat.export')}
        aria-label={t('chat.export')}
        onClick={() =>
          void exportCurrent().then((r) => {
            if (r.ok) toast(t('chat.exported', { path: r.path ?? '' }), 'ok')
            else if (r.error) toast(r.error, 'error')
          })
        }
      >
        <Download size={15} />
      </button>
      {/* In the main window only: the popped-out one has Put back in its bar. */}
      {!inWindow && (
        <button type="button" className="chat-icon-btn" title={t('chat.popout.popOutTitle')} aria-label={t('chat.popout.popOutTitle')} onClick={popOut}>
          <PictureInPicture2 size={15} />
        </button>
      )}
    </div>
  )
}

function Conversation(): React.JSX.Element {
  const t = useT()
  const conversation = useCodexChat((s) => s.conversation)
  const loading = useCodexChat((s) => s.historyLoading)
  const width = useCodexChat((s) => s.width)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  // Follow the answer as it streams, unless the reader has scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [conversation])

  const turns = visibleTurns(conversation)
  const empty = !turns.length && !loading
  return (
    <div
      className="chat-scroll"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
    >
      <div className={clsx('chat-column', `w-${width}`)}>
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
        {turns.map((turn) => (
          <ChatTurnView key={turn.id} turn={turn} />
        ))}
        {conversation.notice && <div className="chat-notice">{conversation.notice}</div>}
      </div>
    </div>
  )
}

/** Questions waiting on the person, kept in view above the composer rather than scrolled away. */
function Questions(): React.JSX.Element {
  const approvals = useCodexChat((s) => s.approvals)
  const answer = useCodexChat((s) => s.answer)
  return (
    <div className="chat-questions">
      {approvals.map((a) => (
        <ChatApprovalCard key={String(a.id)} approval={a} onAnswer={(d) => void answer(a.id, d)} />
      ))}
      <ChatPmfApprovals />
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
        <div className="chat-install-cmd">
          <code>{INSTALL_COMMAND}</code>
          <button
            type="button"
            className="btn ghost sm"
            title={t('chat.installCopy')}
            aria-label={t('chat.installCopy')}
            onClick={() => copyText(INSTALL_COMMAND, { notify: t('chat.installCopied') })}
          >
            <Copy size={14} />
          </button>
        </div>
        <div className="row" style={{ gap: 'var(--sp-2)', justifyContent: 'center' }}>
          <button type="button" className="btn primary" onClick={installCodexInTerminal}>
            <SquareTerminal size={14} /> {t('chat.installRun')}
          </button>
          <button type="button" className="btn" onClick={() => void restart()}>
            <RefreshCw size={14} /> {t('chat.installCheck')}
          </button>
        </div>
        <p className="chat-install-note">{t('chat.installNote')}</p>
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

/**
 * `inWindow` when it is rendered into the popped-out Chat window (ChatWindow).
 * There the thread list follows that window's width rather than the main
 * window's sidebar, and the header has no Pop out.
 */
export function ChatPanel({ inWindow = false }: { inWindow?: boolean } = {}): React.JSX.Element {
  const t = useT()
  const init = useCodexChat((s) => s.init)
  const status = useCodexChat((s) => s.status)
  const error = useCodexChat((s) => s.error)
  const clearError = useCodexChat((s) => s.clearError)
  const width = useCodexChat((s) => s.width)
  const sidebarCollapsed = useApp((s) => s.sidebarCollapsed)
  const collapsed = !inWindow && sidebarCollapsed
  const gate = useGate()
  const [files, setFiles] = useState<PendingFile[]>([])
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const filesRef = useRef(files)
  filesRef.current = files

  useEffect(() => {
    void init()
  }, [init])

  const add = (list: FileList | File[] | null): void => {
    if (!list || !list.length) return
    void readDroppedFiles(Array.from(list), () => filesRef.current, (change) => setFiles((prev) => change(prev)), (msg) => toast(msg, 'error'), t)
  }

  const pmfOpsError = status.state === 'ready' ? status.pmfOpsError : undefined
  return (
    <div className={clsx('main chat', collapsed && 'threads-hidden')}>
      {!collapsed && <ThreadList />}
      <section
        className={clsx('chat-main', dragging && 'dragging')}
        onDragOver={(e) => {
          if (gate || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(e) => {
          if (gate) return
          e.preventDefault()
          setDragging(false)
          add(e.dataTransfer.files)
        }}
        onPaste={(e) => {
          if (gate) return
          const pasted = Array.from(e.clipboardData.files)
          if (pasted.length) {
            e.preventDefault()
            add(pasted)
          }
        }}
      >
        {gate ?? (
          <>
            <Header inWindow={inWindow} />
            {pmfOpsError && (
              <div className="chat-banner">
                <TriangleAlert size={14} /> {t('chat.noPmfOps', { error: pmfOpsError })}
              </div>
            )}
            <Conversation />
            <div className={clsx('chat-bottom', `w-${width}`)}>
              <Questions />
              <ComparePanel />
              {error && (
                <div className="chat-banner error" role="alert">
                  <TriangleAlert size={14} /> {error}
                  <button type="button" className="btn sm ghost" onClick={clearError}>
                    {t('common.dismiss')}
                  </button>
                </div>
              )}
              <Composer files={files} setFiles={setFiles} onPick={() => picker.current?.click()} />
              <div className="chat-footnote">{t('chat.footnote')}</div>
            </div>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                add(e.target.files)
                e.target.value = ''
              }}
            />
            {dragging && (
              <div className="chat-drop" aria-hidden>
                <Paperclip size={22} /> {t('chat.dropFiles')}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}
