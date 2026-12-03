import { useEffect } from 'react'
import { nextUndeferred, startApprovalQueue, useApprovalQueue } from '../../store/approvalQueue'
import { useApp } from '../../store/app'
import { useChatSessionId } from '../chat/ChatPmfApprovals'
import { ApprovalDialog } from './ApprovalDialog'

// Mounted once at the app root so an approval request surfaces no matter
// which tab the user is on — an AI agent waiting on a sudo command should not
// require the user to already be looking at AI & MCP > Approvals.
//
// The queue itself moved to store/approvalQueue.ts. This component is now only
// the mount point: it starts the one subscription and renders whichever request
// is at the front and has not been deferred. The status-bar chip reads the same
// store, which is what makes a deferred request findable again instead of
// invisible until it times out.
export function ApprovalWatcher(): React.JSX.Element | null {
  const pending = useApprovalQueue((s) => s.pending)
  const deferred = useApprovalQueue((s) => s.deferred)
  // The chat's own requests are drawn in the conversation while it is on
  // screen (components/chat/ChatPmfApprovals.tsx). Anywhere else, here.
  const chatOnScreen = useApp((s) => s.activity === 'chat')
  const chatSession = useChatSessionId()

  useEffect(() => startApprovalQueue(), [])

  const shown = chatOnScreen && chatSession ? pending.filter((r) => r.sessionId !== chatSession) : pending
  const current = nextUndeferred(shown, deferred)
  if (!current) return null

  // Keyed on the request, so what one dialog learned (a kill switch that
  // failed) is not shown on the next queued request as though it were news.
  return <ApprovalDialog key={current.id} request={current} waiting={shown.length} />
}
