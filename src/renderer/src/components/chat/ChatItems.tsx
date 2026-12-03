import { useState } from 'react'
import {
  Brain,
  Check,
  Copy,
  ImageIcon,
  Pencil,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleX,
  FileDiff,
  Gauge,
  Globe,
  ListChecks,
  Loader2,
  Server,
  ShieldQuestion,
  SquareTerminal
} from 'lucide-react'
import {
  CHAT_MCP_SERVER_KEY,
  readElicitation,
  readQuestions,
  type ChatElicitationAnswer,
  type ChatItem,
  type ChatTurn,
  type ChatUsage,
  type ChatUsageWindow,
  type ChatUserInputAnswer
} from '../../../../shared/codexChat'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import { useCodexChat, type ChatApproval } from '../../store/codexChat'
import { isBusy } from '../../lib/codexChatState'
import { ChatMarkdown } from './ChatMarkdown'

/** Copies text, and says so for a moment. */
export function CopyButton({ text, label }: { text: string; label?: string }): React.JSX.Element {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const name = label ?? t('common.copy')
  return (
    <button
      type="button"
      className="chat-icon-btn"
      title={copied ? t('common.copied') : name}
      aria-label={copied ? t('common.copied') : name}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  )
}

/** One of the person's messages: copy it, or rewrite it and send it again. */
function UserMessage({
  text,
  images,
  turnId,
  pending = false
}: {
  text: string
  images: number
  turnId: string | null
  /** Sent, and not yet taken up by Codex: shown as it is, without actions. */
  pending?: boolean
}): React.JSX.Element {
  const t = useT()
  const edit = useCodexChat((s) => s.edit)
  const busy = useCodexChat((s) => s.editing || isBusy(s.conversation))
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(text)
  if (editing) {
    const save = async (): Promise<void> => {
      if (!draft.trim()) return
      setEditing(false)
      if (turnId && draft.trim() !== text.trim()) await edit(turnId, draft)
    }
    return (
      <div className="chat-msg user">
        <div className="chat-bubble editing">
          <textarea
            className="chat-edit-input"
            autoFocus
            value={draft}
            rows={Math.min(12, Math.max(2, draft.split('\n').length))}
            aria-label={t('chat.editMessage')}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false)
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void save()
              }
            }}
          />
          <div className="chat-edit-note">{t('chat.editNote')}</div>
          <div className="chat-edit-actions">
            <button type="button" className="btn sm ghost" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn sm primary" disabled={!draft.trim()} onClick={() => void save()}>
              {t('chat.editSend')}
            </button>
          </div>
        </div>
      </div>
    )
  }
  if (pending) {
    return (
      <div className="chat-msg user pending">
        <div className="chat-bubble">
          {images > 0 && (
            <div className="chat-bubble-images">
              <ImageIcon size={13} /> {t('chat.imagesAttached', { count: images })}
            </div>
          )}
          {text}
        </div>
        <div className="chat-msg-status" role="status">
          <Loader2 size={11} className="spin" /> {t('chat.sending')}
        </div>
      </div>
    )
  }
  return (
    <div className="chat-msg user">
      <div className="chat-bubble">
        {images > 0 && (
          <div className="chat-bubble-images">
            <ImageIcon size={13} /> {t('chat.imagesAttached', { count: images })}
          </div>
        )}
        {text}
      </div>
      <div className="chat-msg-actions">
        {text && <CopyButton text={text} />}
        {turnId && (
          <button
            type="button"
            className="chat-icon-btn"
            disabled={busy}
            title={t('chat.editMessage')}
            aria-label={t('chat.editMessage')}
            onClick={() => {
              setDraft(text)
              setEditing(true)
            }}
          >
            <Pencil size={13} />
          </button>
        )}
      </div>
    </div>
  )
}

/** A usage window's length in words: "5-hour window", "1-week window". */
function windowLabel(t: ReturnType<typeof useT>, minutes: number | null): string {
  if (!minutes || minutes <= 0) return t('chat.usage.windowUnknown')
  if (minutes % 10080 === 0) return t('chat.usage.windowWeeks', { count: minutes / 10080 })
  if (minutes % 1440 === 0) return t('chat.usage.windowDays', { count: minutes / 1440 })
  if (minutes % 60 === 0) return t('chat.usage.windowHours', { count: minutes / 60 })
  return t('chat.usage.windowMinutes', { count: minutes })
}

/** The "/usage" card: Codex's rate limits as account/rateLimits/read gave them. */
export function UsageCard({ usage }: { usage: ChatUsage }): React.JSX.Element {
  const t = useT()
  const plan = usage.limits.find((l) => l.plan)?.plan ?? null
  const windowRow = (w: ChatUsageWindow, key: string): React.JSX.Element => (
    <div className="chat-usage-window" key={key}>
      <span>{windowLabel(t, w.windowMinutes)}</span>
      <span
        className={clsx('chat-usage-bar', w.usedPercent >= 90 ? 'bad' : w.usedPercent >= 70 && 'warn')}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={w.usedPercent}
        aria-label={windowLabel(t, w.windowMinutes)}
      >
        <span style={{ width: `${w.usedPercent}%` }} />
      </span>
      <span className="chat-usage-meta">
        {t('chat.usage.used', { percent: w.usedPercent })}
        {w.resetsAt ? ` · ${t('chat.usage.resets', { when: new Date(w.resetsAt * 1000).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) })}` : ''}
      </span>
    </div>
  )
  return (
    <div className="chat-usage" role="group" aria-label={t('chat.usage.title')}>
      <div className="chat-usage-head">
        <Gauge size={14} /> {t('chat.usage.title')}
        {plan && <span className="chat-usage-plan">{t('chat.usage.plan', { plan })}</span>}
      </div>
      {usage.allowed === false && <div className="chat-usage-note bad">{t('chat.usage.blocked')}</div>}
      {!usage.limits.length && <div className="chat-usage-note">{t('chat.usage.none')}</div>}
      {usage.limits.map((l, n) => (
        <div key={l.id ?? n} className="chat-usage-limit">
          {usage.limits.length > 1 && <div className="chat-usage-limit-name">{l.name ?? l.id ?? t('chat.usage.limit')}</div>}
          {l.primary && windowRow(l.primary, 'p')}
          {l.secondary && windowRow(l.secondary, 's')}
          {l.credits && (
            <div className="chat-usage-note">
              {l.credits.unlimited
                ? t('chat.usage.creditsUnlimited')
                : l.credits.balance
                  ? t('chat.usage.credits', { balance: l.credits.balance })
                  : !l.credits.hasCredits
                    ? t('chat.usage.noCredits')
                    : null}
            </div>
          )}
          {l.reached && <div className="chat-usage-note bad">{t('chat.usage.reached', { reason: l.reached.replace(/_/g, ' ') })}</div>}
        </div>
      ))}
    </div>
  )
}

const MAX_SHOWN = 6000

const clip = (s: string): string => (s.length > MAX_SHOWN ? `${s.slice(0, MAX_SHOWN)}\n…` : s)

function StatusIcon({ status }: { status: string }): React.JSX.Element {
  if (status === 'inProgress') return <Loader2 size={13} className="spin" />
  if (status === 'completed') return <CircleCheck size={13} className="chat-ok" />
  if (status === 'declined') return <CircleX size={13} className="chat-muted" />
  return <CircleAlert size={13} className="chat-bad" />
}

/** A step Codex took, folded to one line until opened. */
function Step({
  icon,
  title,
  status,
  children
}: {
  icon: React.ReactNode
  title: React.ReactNode
  status?: string
  children?: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const has = children !== undefined && children !== null && children !== false
  return (
    <div className="chat-step">
      <button type="button" className="chat-step-head" onClick={() => has && setOpen((o) => !o)} aria-expanded={has ? open : undefined}>
        <span className="chat-step-chevron">{has ? open ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}</span>
        <span className="chat-step-icon">{icon}</span>
        <span className="chat-step-title">{title}</span>
        {status && <StatusIcon status={status} />}
      </button>
      {open && has && <div className="chat-step-body">{children}</div>}
    </div>
  )
}

/** The text a tool returned: its text parts, or its structured answer as JSON. */
function toolText(result: { content?: unknown[]; structuredContent?: unknown } | null): string {
  if (!result) return ''
  const parts = (result.content ?? [])
    .map((c) => (typeof c === 'object' && c !== null && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : ''))
    .filter(Boolean)
  if (parts.length) return parts.join('\n\n')
  return result.structuredContent !== undefined ? JSON.stringify(result.structuredContent, null, 2) : ''
}

function json(v: unknown): string {
  if (v === null || v === undefined) return ''
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}

export function ChatItemView({ item, turnId = null }: { item: ChatItem; turnId?: string | null }): React.JSX.Element | null {
  const t = useT()
  switch (item.type) {
    case 'userMessage': {
      const text = item.content
        .map((c) => c.text ?? '')
        .filter(Boolean)
        .join('\n')
      const images = item.content.filter((c) => c.type === 'localImage' || c.type === 'image').length
      return <UserMessage text={text} images={images} turnId={item.pending ? null : turnId} pending={item.pending === true} />
    }
    case 'agentMessage':
      return item.text ? (
        <div className="chat-msg assistant">
          <ChatMarkdown text={item.text} />
          <div className="chat-msg-actions">
            <CopyButton text={item.text} />
          </div>
        </div>
      ) : null
    case 'reasoning': {
      const text = item.summary.filter(Boolean).join('\n\n')
      if (!text) return null
      return (
        <Step icon={<Brain size={13} />} title={t('chat.item.reasoning')}>
          <div className="chat-muted-md">
            <ChatMarkdown text={text} />
          </div>
        </Step>
      )
    }
    case 'plan':
      return item.text ? (
        <Step icon={<ListChecks size={13} />} title={t('chat.item.plan')}>
          <ChatMarkdown text={item.text} />
        </Step>
      ) : null
    case 'commandExecution':
      return (
        <Step
          icon={<SquareTerminal size={13} />}
          title={
            <>
              {t('chat.item.localCommand')} <code className="chat-inline-code">{item.command}</code>
            </>
          }
          status={item.status}
        >
          {item.aggregatedOutput ? <pre className="chat-output">{clip(item.aggregatedOutput)}</pre> : null}
          {item.exitCode !== null && <div className="chat-step-note">{t('chat.item.exitCode', { code: item.exitCode })}</div>}
        </Step>
      )
    case 'fileChange':
      return (
        <Step icon={<FileDiff size={13} />} title={t('chat.item.fileChange', { count: item.changes.length })} status={item.status}>
          {item.changes.map((c) => (
            <div key={c.path}>
              <div className="chat-step-note mono">{c.path}</div>
              {c.diff ? <pre className="chat-output">{clip(c.diff)}</pre> : null}
            </div>
          ))}
        </Step>
      )
    case 'mcpToolCall': {
      const pmf = item.server === CHAT_MCP_SERVER_KEY
      const out = item.error ? item.error.message : toolText(item.result)
      const args = json(item.arguments)
      return (
        <Step
          icon={<Server size={13} />}
          title={
            pmf ? t('chat.item.pmfTool', { tool: item.tool }) : t('chat.item.otherTool', { server: item.server, tool: item.tool })
          }
          status={item.status}
        >
          {args && args !== '{}' ? (
            <>
              <div className="chat-step-label">{t('chat.item.input')}</div>
              <pre className="chat-output">{clip(args)}</pre>
            </>
          ) : null}
          {out ? (
            <>
              <div className="chat-step-label">{item.error ? t('chat.item.error') : t('chat.item.output')}</div>
              <pre className="chat-output">{clip(out)}</pre>
            </>
          ) : null}
        </Step>
      )
    }
    case 'webSearch':
      return <Step icon={<Globe size={13} />} title={item.query ? t('chat.item.webSearchFor', { query: item.query }) : t('chat.item.webSearch')} />
    case 'contextCompaction':
      return <div className="chat-divider">{t('chat.item.compacted')}</div>
    case 'usage':
      return <UsageCard usage={item.usage} />
    default:
      return null
  }
}

export function ChatTurnView({ turn }: { turn: ChatTurn }): React.JSX.Element {
  const t = useT()
  const firstUser = turn.items.findIndex((i) => i.type === 'userMessage')
  // The pending message says "Sending…" itself; a second spinner says nothing more.
  const sending = turn.items.some((i) => i.type === 'userMessage' && i.pending)
  return (
    <div className="chat-turn">
      {turn.items.map((i, n) => (
        // Only the turn's opening message can be edited: that is what a fork before the turn replaces.
        <ChatItemView key={i.id} item={i} turnId={n === firstUser ? turn.id : null} />
      ))}
      {turn.status === 'inProgress' && !sending && (
        <div className="chat-working">
          <Loader2 size={13} className="spin" /> {t('chat.working')}
        </div>
      )}
      {turn.status === 'interrupted' && <div className="chat-divider">{t('chat.stopped')}</div>}
      {turn.error?.message && (
        <div className="chat-turn-error">
          <CircleAlert size={14} /> {turn.error.message}
        </div>
      )}
    </div>
  )
}

/** A question from an MCP server (elicitation): a message, maybe a small form. */
function ElicitationCard({ approval, onAnswer }: { approval: ChatApproval; onAnswer: (a: ChatElicitationAnswer) => void }): React.JSX.Element {
  const t = useT()
  const e = readElicitation(approval.params)
  const [values, setValues] = useState<Record<string, string | number | boolean>>({})
  const missing = e.fields.some((f) => f.required && (values[f.name] === undefined || values[f.name] === ''))
  return (
    <div className="chat-approval" role="alertdialog" aria-label={t('chat.approval.serverAsks', { server: e.server })}>
      <div className="chat-approval-head">
        <ShieldQuestion size={16} />
        <span>{t('chat.approval.serverAsks', { server: e.server })}</span>
      </div>
      {e.message && <div className="chat-step-note">{e.message}</div>}
      {e.url && <code className="chat-inline-code">{e.url}</code>}
      {e.fields.map((f) => (
        <label key={f.name} className="chat-form-field">
          <span>
            {f.title}
            {f.required ? ' *' : ''}
          </span>
          {f.type === 'boolean' ? (
            <input type="checkbox" checked={values[f.name] === true} onChange={(ev) => setValues({ ...values, [f.name]: ev.target.checked })} />
          ) : f.options.length ? (
            <select className="select" value={String(values[f.name] ?? '')} onChange={(ev) => setValues({ ...values, [f.name]: ev.target.value })}>
              <option value="" />
              {f.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="input"
              type={f.type === 'number' ? 'number' : 'text'}
              value={String(values[f.name] ?? '')}
              onChange={(ev) => setValues({ ...values, [f.name]: f.type === 'number' ? Number(ev.target.value) : ev.target.value })}
            />
          )}
        </label>
      ))}
      <div className="chat-approval-actions">
        <button type="button" className="btn sm primary" disabled={missing} onClick={() => onAnswer({ action: 'accept', content: values })}>
          {t('chat.approval.accept')}
        </button>
        <button type="button" className="btn sm ghost" onClick={() => onAnswer({ action: 'decline' })}>
          {t('chat.approval.decline')}
        </button>
      </div>
    </div>
  )
}

/** A tool asking the person to pick (or type) an answer. */
function QuestionsCard({ approval, onAnswer }: { approval: ChatApproval; onAnswer: (a: ChatUserInputAnswer | 'decline') => void }): React.JSX.Element {
  const t = useT()
  const questions = readQuestions(approval.params)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const done = questions.every((q) => (answers[q.id] ?? '').trim())
  return (
    <div className="chat-approval" role="alertdialog" aria-label={t('chat.approval.question')}>
      <div className="chat-approval-head">
        <ShieldQuestion size={16} />
        <span>{t('chat.approval.question')}</span>
      </div>
      {questions.map((q) => (
        <div key={q.id} className="chat-question">
          {q.header && <div className="chat-step-label">{q.header}</div>}
          <div>{q.question}</div>
          {q.options.length > 0 && (
            <div className="chat-approval-actions">
              {q.options.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  className={`btn sm${answers[q.id] === o.label ? ' primary' : ''}`}
                  title={o.description || undefined}
                  onClick={() => setAnswers({ ...answers, [q.id]: o.label })}
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}
          {(q.isOther || !q.options.length) && (
            <input
              className="input"
              type={q.isSecret ? 'password' : 'text'}
              aria-label={q.question}
              value={q.options.some((o) => o.label === answers[q.id]) ? '' : (answers[q.id] ?? '')}
              placeholder={t('chat.approval.typeAnswer')}
              onChange={(ev) => setAnswers({ ...answers, [q.id]: ev.target.value })}
            />
          )}
        </div>
      ))}
      <div className="chat-approval-actions">
        <button
          type="button"
          className="btn sm primary"
          disabled={!done}
          onClick={() => onAnswer({ answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, [v]])) })}
        >
          {t('chat.approval.answer')}
        </button>
        <button type="button" className="btn sm ghost" onClick={() => onAnswer('decline')}>
          {t('chat.approval.decline')}
        </button>
      </div>
    </div>
  )
}

/** A question Codex is waiting on: run a command or change files on this computer, or a server's question. */
export function ChatApprovalCard({
  approval,
  onAnswer
}: {
  approval: ChatApproval
  onAnswer: (decision: 'accept' | 'acceptForSession' | 'decline' | ChatElicitationAnswer | ChatUserInputAnswer) => void
}): React.JSX.Element {
  const t = useT()
  if (approval.method === 'mcpServer/elicitation/request') return <ElicitationCard approval={approval} onAnswer={onAnswer} />
  if (approval.method === 'item/tool/requestUserInput') return <QuestionsCard approval={approval} onAnswer={onAnswer} />
  const p = approval.params
  const command = typeof p.command === 'string' ? p.command : null
  const reason = typeof p.reason === 'string' ? p.reason : null
  const isCommand = approval.method === 'item/commandExecution/requestApproval'
  return (
    <div className="chat-approval" role="alertdialog" aria-label={isCommand ? t('chat.approval.commandTitle') : t('chat.approval.filesTitle')}>
      <div className="chat-approval-head">
        <ShieldQuestion size={16} />
        <span>{isCommand ? t('chat.approval.commandTitle') : t('chat.approval.filesTitle')}</span>
      </div>
      {command && <pre className="chat-output">{command}</pre>}
      {reason && <div className="chat-step-note">{reason}</div>}
      <div className="chat-approval-note">{t('chat.approval.local')}</div>
      <div className="chat-approval-actions">
        <button type="button" className="btn sm primary" onClick={() => onAnswer('accept')}>
          {t('chat.approval.allowOnce')}
        </button>
        <button type="button" className="btn sm" onClick={() => onAnswer('acceptForSession')}>
          {t('chat.approval.allowChat')}
        </button>
        <button type="button" className="btn sm ghost" onClick={() => onAnswer('decline')}>
          {t('chat.approval.decline')}
        </button>
      </div>
    </div>
  )
}
