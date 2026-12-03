import { useState } from 'react'
import {
  Brain,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleX,
  FileDiff,
  Globe,
  ListChecks,
  Loader2,
  Server,
  ShieldQuestion,
  SquareTerminal
} from 'lucide-react'
import { CHAT_MCP_SERVER_KEY, type ChatItem, type ChatTurn } from '../../../../shared/codexChat'
import { useT } from '../../lib/i18n'
import type { ChatApproval } from '../../store/codexChat'
import { ChatMarkdown } from './ChatMarkdown'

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

export function ChatItemView({ item }: { item: ChatItem }): React.JSX.Element | null {
  const t = useT()
  switch (item.type) {
    case 'userMessage': {
      const text = item.content
        .map((c) => c.text ?? '')
        .filter(Boolean)
        .join('\n')
      return (
        <div className="chat-msg user">
          <div className="chat-bubble">{text}</div>
        </div>
      )
    }
    case 'agentMessage':
      return item.text ? (
        <div className="chat-msg assistant">
          <ChatMarkdown text={item.text} />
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
    default:
      return null
  }
}

export function ChatTurnView({ turn }: { turn: ChatTurn }): React.JSX.Element {
  const t = useT()
  return (
    <div className="chat-turn">
      {turn.items.map((i) => (
        <ChatItemView key={i.id} item={i} />
      ))}
      {turn.status === 'inProgress' && (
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

/** A question Codex is waiting on: run a command or change files on this computer. */
export function ChatApprovalCard({
  approval,
  onAnswer
}: {
  approval: ChatApproval
  onAnswer: (decision: 'accept' | 'acceptForSession' | 'decline') => void
}): React.JSX.Element {
  const t = useT()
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
