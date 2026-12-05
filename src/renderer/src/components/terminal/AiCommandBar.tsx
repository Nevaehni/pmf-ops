import { useEffect, useRef, useState } from 'react'
import {
  Copy,
  CornerDownLeft,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Paperclip,
  RefreshCw,
  Sparkles,
  SquareTerminal,
  X
} from 'lucide-react'
import { useApp } from '../../store/app'
import { useAiCommand, type HelperMode } from '../../store/aiCommand'
import { ENGINES, ENGINE_LABEL, useAiEngines, useEngine, type Engine } from '../../store/aiEngines'
import { useCodexChat } from '../../store/codexChat'
import { AiModelSelects, useAiModels } from '../settings/AiModelPicker'
import { toast } from '../../store/toast'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { focusPane } from '../panel/PaneLayer'
import type { Tab } from '../../types'
import { currentFocusTarget } from '../../lib/focusTarget'
import { isBusy, visibleTurns } from '../../lib/codexChatState'
import { readDroppedFiles, type PendingFile } from '../chat/chatFiles'
import { ChatTurnView } from '../chat/ChatItems'
import { ImprovedPrompt, ImproveToggle, useImproveOn } from '../chat/ImproveToggle'
import { UsageRing } from '../chat/UsageRing'
import '../chat/chat.css'
import { improveModelOf, type HelperContext, type ImproveOutcome, type StreamPhase } from '../../../../shared/codexHelper'
import { ChatMarkdown } from '../chat/ChatMarkdown'

let streamSeq = 0

interface CommandAnswer {
  command: string
  explanation: string
  /** The request it answered, to tell whether Enter inserts or asks again. */
  asked: string
}

/**
 * Describe a task, get one shell command back; or, in Chat mode, talk it
 * through with Codex.
 *
 * Centred over the terminal, so the question and the answer are where the
 * eyes already are. With Codex installed, Command mode asks the read-only
 * Codex (main/services/codexHelper.ts): it may look at the server to get the
 * command right, and can never run anything itself. Chat mode is a Chat-tab
 * conversation, under the Chat's own access profile, that "Open in Chat"
 * carries on full size. Without Codex, Command mode runs Claude Code one-shot
 * as before (services/aiCommand.ts).
 *
 * Insert types the command into the active pane without Enter, so running it
 * is still the user's keypress.
 */
export function AiCommandBar({ tab }: { tab: Tab }): React.JSX.Element | null {
  const t = useT()
  const open = useAiCommand((s) => s.open)
  const close = useAiCommand((s) => s.close)
  const mode = useAiCommand((s) => s.mode)
  const setMode = useAiCommand((s) => s.setMode)
  const engine = useEngine()
  const installed = useAiEngines((s) => s.installed)
  const checking = useAiEngines((s) => s.checking)
  const loadEngines = useAiEngines((s) => s.load)
  const setSettings = useApp((s) => s.setSettings)
  const improveOn = useImproveOn('helper')
  const conversation = useCodexChat((s) => s.conversation)
  const chatApprovals = useCodexChat((s) => s.approvals)
  const chatError = useCodexChat((s) => s.error)
  const [request, setRequest] = useState('')
  const [files, setFiles] = useState<PendingFile[]>([])
  const [busy, setBusy] = useState<false | 'improving' | 'asking'>(false)
  const [answer, setAnswer] = useState<CommandAnswer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [improved, setImproved] = useState<ImproveOutcome | null>(null)
  const [chatThread, setChatThread] = useState<string | null>(null)
  const [chatStarted, setChatStarted] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [live, setLive] = useState<{ phase: StreamPhase; text: string } | null>(null)
  const streamId = useRef<string | undefined>(undefined)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const codex = installed?.codex === true
  // Chat mode is Codex's: without it the helper is Command mode only.
  const effectiveMode: HelperMode = codex ? mode : 'command'

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    // Which CLIs are here, each time it opens: one may have been installed
    // since. Cached in main, so this is a PATH walk at most.
    void loadEngines()
  }, [open, loadEngines])

  useEffect(() => {
    // The read-only Codex, so the first question does not wait for it.
    if (open && codex) void window.pmfOps?.codexHelper?.start()
  }, [open, codex])

  // The textarea grows with what is typed, up to six lines.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [request, open])

  const chatTurns = chatStarted && (chatThread === null || conversation.threadId === chatThread) ? visibleTurns(conversation) : []
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [chatTurns.length, conversation])

  if (!open || tab.kind === 'rdp') return null
  const engineName = codex ? 'Codex' : ENGINE_LABEL[engine]
  const none = installed !== null && !installed.claude && !installed.codex
  // Installed ones, plus the one in use when main has not answered yet.
  const offered = ENGINES.filter((e) => (installed ? installed[e] : e === engine))
  const paneId = (): string => useApp.getState().panes[tab.id]?.activePaneId ?? tab.id
  const focus = currentFocusTarget(tab.id)
  // The focused pane decides; a tab not yet split has only its own kind.
  const local = focus ? focus.kind === 'local' : tab.kind === 'local'
  const improveReason = !codex ? t('chat.improve.needsCodex') : local ? t('chat.improve.local') : null
  const improve = improveOn && !improveReason
  const chatBusy = chatStarted && isBusy(conversation)

  const dismiss = (): void => {
    close()
    focusPane(paneId())
  }

  const context = (): HelperContext => {
    // The FOCUSED pane's shell and OS: a tab opened on a Linux server can
    // hold a PowerShell pane beside it, and the command has to fit the pane
    // it will be typed into.
    const f = currentFocusTarget(tab.id)
    const isLocal = f ? f.kind === 'local' : tab.kind === 'local'
    return {
      ...(isLocal ? { local: true } : { serverName: f?.server?.name }),
      os: isLocal ? navigatorOs() : f?.server?.os || 'Linux',
      shell: isLocal && f?.kind === 'local' ? f.shell?.label : undefined,
      cwd: useApp.getState().tabCwd[paneId()]
    }
  }

  const bodyWithFiles = (text: string): string =>
    text + files.filter((f) => f.kind === 'text').map((f) => `\n\n<file name="${f.name}">\n${f.text ?? ''}\n</file>`).join('')
  const imageIds = (): string[] => files.filter((f) => f.kind === 'image' && f.id).map((f) => f.id!)
  const improveModel = (): string | undefined =>
    improveModelOf(useApp.getState().settings.aiImproveModel, useCodexChat.getState().models)

  /**
   * Follows what Codex writes for this request, so the answer grows on screen
   * instead of arriving all at once. Returns its own stop.
   */
  const follow = (): (() => void) => {
    streamId.current = `hlp-${++streamSeq}`
    setLive(null)
    const off = window.pmfOps?.codexHelper?.onStream?.((e) => {
      if (e.streamId !== streamId.current) return
      setLive({ phase: e.phase, text: e.text })
      setBusy(e.phase === 'improve' ? 'improving' : 'asking')
    })
    return () => {
      off?.()
      setLive(null)
    }
  }

  const askCommand = async (): Promise<void> => {
    const asked = request.trim()
    if (!asked || busy || none) return
    setBusy(improve ? 'improving' : 'asking')
    setError(null)
    setAnswer(null)
    setImproved(null)
    if (!codex) {
      const ctx = context()
      const r = await window.pmfOps?.aiCommand?.suggest({
        engine,
        ...(useApp.getState().settings.aiCommandChoice?.[engine] ?? {}),
        request: bodyWithFiles(asked),
        os: ctx.os,
        shell: ctx.shell,
        cwd: ctx.cwd
      })
      setBusy(false)
      if (!r) return
      if (r.ok) setAnswer({ command: r.command, explanation: '', asked })
      else setError(r.error)
      return
    }
    const chat = useCodexChat.getState()
    const stop = follow()
    const r = await window.pmfOps?.codexHelper?.command({
      streamId: streamId.current,
      request: bodyWithFiles(asked),
      context: context(),
      model: useApp.getState().settings.aiHelperModel ?? chat.model ?? undefined,
      effort: chat.effort ?? undefined,
      attachments: imageIds(),
      improve,
      improveModel: improveModel()
    })
    stop()
    setBusy(false)
    if (!r) return
    setImproved(r.improved ?? null)
    if (r.ok) {
      setAnswer({ command: r.command, explanation: r.explanation, asked })
      setFiles([])
    } else setError(r.error)
  }

  const sendChat = async (): Promise<void> => {
    const text = request.trim()
    if (!text || busy || chatBusy) return
    setError(null)
    const chat = useCodexChat.getState()
    if (chat.status.state !== 'ready') await chat.init()
    let body = bodyWithFiles(text)
    setImproved(null)
    if (improve) {
      setBusy('improving')
      const stop = follow()
      const r = await window.pmfOps?.codexHelper?.improve({
        prompt: body,
        context: context(),
        model: improveModel(),
        streamId: streamId.current
      })
      stop()
      if (r) {
        setImproved(r)
        if (r.improved) body = r.prompt
      }
    }
    setBusy('asking')
    const sent = files
    setRequest('')
    setFiles([])
    const fresh = !chatStarted || chatThread === null || useCodexChat.getState().conversation.threadId !== chatThread
    if (fresh) {
      useCodexChat.getState().newChat()
      // After the question, so the Chat's list shows the question, not where it came from.
      body = `${body}\n\n${chatPreamble(context())}`
      setChatThread(null)
    }
    setChatStarted(true)
    const ok = await useCodexChat.getState().send(body, sent.filter((f) => f.kind === 'image' && f.id).map((f) => f.id!))
    setBusy(false)
    if (!ok) {
      setRequest((now) => now || text)
      setFiles(sent)
      return
    }
    const started = useCodexChat.getState().conversation.threadId
    setChatThread(started)
    // Named after the question, as the Chat names one started there.
    if (fresh && started) void useCodexChat.getState().rename(started, text.split('\n')[0].slice(0, 80))
  }

  const submit = (): void => void (effectiveMode === 'chat' ? sendChat() : askCommand())

  const insert = (): void => {
    if (!answer?.command) return
    const session = useApp.getState().tabSession[paneId()]
    if (!session) {
      toast(t('panel.history.noSession'), 'error')
      return
    }
    if (currentFocusTarget(tab.id)?.kind === 'local') window.pmfOps?.local?.write(session, answer.command)
    else window.pmfOps?.ssh?.write(session, answer.command)
    setAnswer(null)
    setRequest('')
    dismiss()
  }

  const switchMode = (m: HelperMode): void => {
    if (m === effectiveMode) return
    setMode(m)
    // Images are kept where the mode that took them can read them.
    setFiles([])
    setAnswer(null)
    setError(null)
    setImproved(null)
    if (m === 'command') {
      // A fresh command question; the conversation stays in the Chat.
      setChatStarted(false)
      setChatThread(null)
    } else void useCodexChat.getState().init()
    inputRef.current?.focus()
  }

  const addFiles = (list: File[]): void => {
    if (!codex || !list.length) return
    const attach = effectiveMode === 'chat' ? window.pmfOps?.codexChat?.attach : window.pmfOps?.codexHelper?.attach
    void readDroppedFiles(list, () => files, (change) => setFiles((cur) => change(cur)), (m) => setError(m), t, attach)
  }

  const openInChat = (): void => {
    useApp.getState().setActivity('chat')
    close()
  }

  const improveNote = improved?.note === 'timeout' ? t('chat.improve.timeout') : improved?.note === 'failed' ? t('chat.improve.failed') : null

  return (
    <div className="ai-command-scrim" onMouseDown={(e) => e.target === e.currentTarget && dismiss()}>
      <div
        className={clsx('ai-command', dragging && 'dragging')}
        role="dialog"
        aria-label={t('terminal.aiCommand.label')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            dismiss()
          }
        }}
        onDragOver={(e) => {
          if (!codex || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(e) => {
          if (!codex) return
          e.preventDefault()
          setDragging(false)
          addFiles([...e.dataTransfer.files])
        }}
      >
        <div className="ai-command-head">
          <Sparkles size={15} aria-hidden className="ai-command-mark" />
          <div className="seg" role="radiogroup" aria-label={t('terminal.aiCommand.modeLabel')}>
            <button
              type="button"
              role="radio"
              aria-checked={effectiveMode === 'command'}
              className={clsx('seg-btn', effectiveMode === 'command' && 'active')}
              onClick={() => switchMode('command')}
            >
              <SquareTerminal size={12} /> {t('terminal.aiCommand.modeCommand')}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={effectiveMode === 'chat'}
              className={clsx('seg-btn', effectiveMode === 'chat' && 'active')}
              disabled={!codex}
              title={codex ? undefined : t('terminal.aiCommand.chatNeedsCodex')}
              onClick={() => switchMode('chat')}
            >
              <MessageSquare size={12} /> {t('terminal.aiCommand.modeChat')}
            </button>
          </div>
          <ImproveToggle surface="helper" disabledReason={improveReason} />
          <span className="spacer" />
          {codex && <UsageRing />}
          {effectiveMode === 'chat' && chatStarted && (
            <button type="button" className="btn sm" onClick={openInChat}>
              <ExternalLink size={12} /> {t('terminal.aiCommand.openInChat')}
            </button>
          )}
          <button className="icon-btn" title={t('common.close')} aria-label={t('common.close')} onClick={dismiss}>
            <X size={14} />
          </button>
        </div>

        {effectiveMode === 'chat' && chatTurns.length > 0 && (
          <div className="ai-command-chat" ref={listRef}>
            {chatTurns.map((turn) => (
              <ChatTurnView key={turn.id} turn={turn} />
            ))}
          </div>
        )}

        {files.length > 0 && (
          <div className="chat-files">
            {files.map((f) => (
              <span key={f.key} className={clsx('chat-file', f.state === 'error' && 'error')} title={f.error ?? f.name}>
                {f.state === 'loading' ? (
                  <Loader2 size={12} className="spin" />
                ) : f.kind === 'image' ? (
                  <ImageIcon size={12} />
                ) : (
                  <FileText size={12} />
                )}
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

        <div className="ai-command-row">
          <textarea
            ref={inputRef}
            rows={1}
            className="ai-command-input"
            placeholder={dragging ? t('terminal.aiCommand.dropHere') : effectiveMode === 'chat' ? t('terminal.aiCommand.chatPlaceholder') : t('terminal.aiCommand.placeholder')}
            aria-label={t('terminal.aiCommand.label')}
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            onPaste={(e) => {
              const pasted = [...e.clipboardData.files]
              if (codex && pasted.length) {
                e.preventDefault()
                addFiles(pasted)
              }
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              // The command shown answers what is in the box: Enter types it.
              // Change the question and Enter asks again.
              if (effectiveMode === 'command' && answer?.command && request.trim() === answer.asked) insert()
              else submit()
            }}
          />
          {codex && (
            <>
              <input
                ref={fileRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])])
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                className="icon-btn"
                title={t('terminal.aiCommand.attach')}
                aria-label={t('terminal.aiCommand.attach')}
                onClick={() => fileRef.current?.click()}
              >
                <Paperclip size={14} />
              </button>
            </>
          )}
        </div>

        {none ? (
          <div className="ai-command-controls">
            <span className="ai-command-note">{t('terminal.aiCommand.noEngine')}</span>
            <button type="button" className="btn sm" disabled={checking} onClick={() => void loadEngines(true)}>
              {checking ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />} {t('terminal.aiCommand.checkAgain')}
            </button>
          </div>
        ) : codex ? (
          <div className="ai-command-note faint">
            {effectiveMode === 'chat' ? t('terminal.aiCommand.chatNote') : t('terminal.aiCommand.commandNote')}
          </div>
        ) : (
          <div className="ai-command-controls">
            <select
              className="select ai-command-select"
              aria-label={t('terminal.aiCommand.engineTitle')}
              title={t('terminal.aiCommand.engineTitle')}
              value={engine}
              disabled={Boolean(busy)}
              onChange={(e) => setSettings({ aiCommandEngine: e.target.value as Engine })}
            >
              {offered.map((e) => (
                <option key={e} value={e}>
                  {ENGINE_LABEL[e]}
                </option>
              ))}
            </select>
            <EngineModels key={engine} engine={engine} />
          </div>
        )}

        {busy && (
          <div className="ai-command-note">
            <Loader2 size={12} className="spin" />{' '}
            {busy === 'improving' ? t('chat.improve.improving') : t('terminal.aiCommand.asking', { engine: engineName })}
          </div>
        )}
        {busy && live && (
          <div className={clsx('ai-command-live', live.phase === 'improve' && 'improve-live')}>
            {live.phase === 'improve' ? live.text : <ChatMarkdown text={live.text} />}
          </div>
        )}
        <ImprovedPrompt text={improved?.improved ? improved.prompt : null} note={improveNote} />
        {error && <div className="ai-command-note danger">{error}</div>}
        {effectiveMode === 'chat' && chatError && <div className="ai-command-note danger">{chatError}</div>}
        {effectiveMode === 'chat' && chatStarted && chatApprovals.length > 0 && (
          <div className="ai-command-note warn">
            {t('terminal.aiCommand.waiting')}{' '}
            <button type="button" className="btn sm" onClick={openInChat}>
              {t('terminal.aiCommand.openInChat')}
            </button>
          </div>
        )}

        {effectiveMode === 'command' && answer && (
          <div className="ai-command-answer">
            {answer.command ? (
              <div className="ai-command-result">
                <code className="ai-command-cmd">{answer.command}</code>
                <button className="btn sm primary" onClick={insert} title={t('terminal.aiCommand.insertTitle')}>
                  <CornerDownLeft size={13} /> {t('terminal.aiCommand.insert')}
                </button>
                <button
                  className="btn sm"
                  onClick={() => void navigator.clipboard.writeText(answer.command).then(() => toast(t('panel.history.copied'), 'ok'))}
                >
                  <Copy size={13} /> {t('panel.history.copy')}
                </button>
                <button className="btn sm" onClick={() => void askCommand()} title={t('terminal.aiCommand.askAgain')}>
                  <RefreshCw size={13} /> {t('terminal.aiCommand.askAgain')}
                </button>
              </div>
            ) : (
              <div className="ai-command-note">{t('terminal.aiCommand.noCommand')}</div>
            )}
            {answer.explanation && <div className="ai-command-explain">{answer.explanation}</div>}
          </div>
        )}
      </div>
    </div>
  )
}

/** What the Chat is told about the terminal a conversation started from. */
export function chatPreamble(c: HelperContext): string {
  const where = c.local ? "a terminal on the user's own computer" : c.serverName ? `a terminal on the server "${c.serverName}"` : 'a terminal'
  const bits = [c.os, c.shell, c.cwd ? `in ${c.cwd}` : null].filter(Boolean).join(', ')
  return `(Asked from ${where}${bits ? `: ${bits}` : ''}.)`
}

/** The model and effort for the engine in use; keyed by engine so each loads its own list. */
function EngineModels({ engine }: { engine: Engine }): React.JSX.Element {
  const state = useAiModels(engine)
  return <AiModelSelects state={state} compact showRefresh={false} />
}

/** This computer's OS, named the way a command needs it. */
function navigatorOs(): string {
  const p = navigator.userAgent
  if (/Windows/i.test(p)) return 'Windows'
  if (/Mac OS X|Macintosh/i.test(p)) return 'macOS'
  return 'Linux'
}
