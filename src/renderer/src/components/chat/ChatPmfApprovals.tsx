import { ShieldAlert } from 'lucide-react'
import type { ApprovalRequest } from '../../../../shared/mcp'
import { approvalTarget } from '../../../../shared/approvalRisk'
import { useT } from '../../lib/i18n'
import { useArming } from '../../hooks/useArming'
import { respondToApproval, useApprovalFuse, useApprovalQueue } from '../../store/approvalQueue'
import { useCodexChat } from '../../store/codexChat'
import { clsx } from '../../lib/format'

// PMF Ops's own questions for the chat's session, in the conversation.
//
// When the chat's access profile says to ask (Ask first, a sudo or risky action
// under Auto, a Protected target), PMF Ops holds the tool call and puts the
// question in the approval queue. The app-wide approval dialog shows it
// wherever the person is; while they are looking at the chat it is shown here
// instead, under the message that caused it, and the dialog leaves it alone
// (see chatApprovalSessionId in ApprovalWatcher). Same queue, same answer path,
// same audit: only where it is drawn differs.

/** The session whose requests the chat draws itself, or null when the chat is not on screen. */
export function useChatSessionId(): string | null {
  return useCodexChat((s) => (s.status.state === 'ready' ? s.status.sessionId : null))
}

export function chatApprovals(pending: ApprovalRequest[], sessionId: string | null): ApprovalRequest[] {
  return sessionId ? pending.filter((r) => r.sessionId === sessionId) : []
}

function PmfApprovalCard({ request }: { request: ApprovalRequest }): React.JSX.Element {
  const t = useT()
  const { armed, allow, noteKey } = useArming(request.id)
  const fuse = useApprovalFuse(request)
  const target = approvalTarget(request)
  return (
    <div className={clsx('chat-approval pmf', request.risk === 'high' && 'high')} role="alertdialog" aria-label={t('chat.pmfApproval.title')}>
      <div className="chat-approval-head">
        <ShieldAlert size={16} />
        <span>{t('chat.pmfApproval.title')}</span>
        {fuse.text && <span className="chat-approval-fuse">{fuse.text}</span>}
      </div>
      <div className="chat-approval-grid">
        <span>{t('chat.pmfApproval.action')}</span>
        <code className="chat-inline-code">{request.action}</code>
        <span>{t('chat.pmfApproval.where')}</span>
        <span>{target}</span>
        {request.intent && (
          <>
            <span>{t('chat.pmfApproval.why')}</span>
            <span>{request.intent}</span>
          </>
        )}
      </div>
      {(request.policyReason || request.riskReason) && (
        <div className="chat-approval-note">{[request.policyReason, request.riskReason].filter(Boolean).join(' · ')}</div>
      )}
      <div className="chat-approval-actions" onKeyDown={noteKey}>
        <button
          type="button"
          className="btn sm primary"
          aria-disabled={!armed}
          onClick={(e) => allow(e) && void respondToApproval(request.id, 'approved', 'once')}
        >
          {t('chat.pmfApproval.allowOnce')}
        </button>
        {request.sessionGrant && (
          <button
            type="button"
            className="btn sm"
            aria-disabled={!armed}
            onClick={(e) => allow(e) && void respondToApproval(request.id, 'approved', 'session')}
          >
            {t('chat.pmfApproval.allowChat')}
          </button>
        )}
        <button type="button" className="btn sm ghost" onClick={() => void respondToApproval(request.id, 'denied')}>
          {t('chat.pmfApproval.deny')}
        </button>
      </div>
    </div>
  )
}

export function ChatPmfApprovals(): React.JSX.Element | null {
  const sessionId = useChatSessionId()
  const pending = useApprovalQueue((s) => s.pending)
  const mine = chatApprovals(pending, sessionId)
  if (!mine.length) return null
  return (
    <>
      {mine.map((r) => (
        <PmfApprovalCard key={r.id} request={r} />
      ))}
    </>
  )
}
