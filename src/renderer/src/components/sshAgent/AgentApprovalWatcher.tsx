import { useEffect, useState } from 'react'
import { KeyRound, ShieldAlert, Network } from 'lucide-react'
import type { AgentApprovalRequest, AgentVia, ApprovalScope } from '../../../../shared/sshAgentHost'
import { ToastSlot } from '../common/Toasts'
import { useArming } from '../../hooks/useArming'
import { useT } from '../../lib/i18n'
import { useApp } from '../../store/app'

/** The saved server a forwarded request came through, by the host-key
 *  identity main reports, else main's own `user@host` label. */
export function viaName(via: AgentVia, servers: { name: string; host: string; port: number }[]): string {
  const hit = servers.find((s) => `${s.host}:${s.port || 22}` === via.id)
  return hit?.name ?? via.label
}

/**
 * The prompt that appears when something asks the agent to sign.
 *
 * MOUNTED AT APP LEVEL, like the AI approval watcher and the SSH prompt, and
 * for a stronger reason than either: the thing asking is almost never PMF Ops.
 * It is `git push` in a terminal, or ansible, or a script. The user is looking
 * at something else entirely, so a prompt that only appeared on a settings page
 * would be a prompt nobody answers and a command that hangs for two minutes.
 *
 * The prompt NAMES THE KEY. "An application wants to use an SSH key" is a
 * question nobody can answer; "git is asking to authenticate with Production
 * key" is one they can. Where the agent knows the destination it shows that
 * too, and where it does not it says so -- a signature going somewhere the
 * agent cannot see is worth knowing about, not worth hiding.
 */
export function AgentApprovalWatcher(): React.JSX.Element | null {
  const t = useT()
  const servers = useApp((s) => s.servers)
  const [queue, setQueue] = useState<AgentApprovalRequest[]>([])

  useEffect(() => {
    const bridge = window.pmfOps?.sshAgent
    if (!bridge) return
    // Read once on mount as well as subscribing: a prompt raised while no
    // window was open would otherwise never be seen, and the caller would wait
    // out the full timeout for a dialog that was never drawn.
    void bridge.pending().then(setQueue)
    return bridge.onApprovalEvent((e) => {
      setQueue((held) =>
        e.type === 'created'
          ? [...held.filter((r) => r.id !== e.request.id), e.request]
          : held.filter((r) => r.id !== e.request.id)
      )
    })
  }, [])

  const request = queue[0]
  // Re-arms whenever the prompt at the front changes: answering one brings the
  // next up under the pointer that just pressed.
  const { armed, allow, noteKey } = useArming(request?.id ?? '')
  if (!request) return null

  const answer = (allow: boolean, scope: ApprovalScope = 'once', always = false): void => {
    // `always` only when chosen, so a plain answer stays the shape it was.
    const remember = always ? { always: true } : {}
    void window.pmfOps?.sshAgent.resolve(
      request.id,
      allow ? { allow: true, scope, ...remember } : { allow: false, ...remember }
    )
    setQueue((held) => held.filter((r) => r.id !== request.id))
  }
  /** Props for a yes: inert until armed. Refuse is never held back. */
  const yes = (scope: ApprovalScope, always = false): React.ButtonHTMLAttributes<HTMLButtonElement> => ({
    'aria-disabled': !armed,
    onKeyDown: noteKey,
    onClick: (e) => {
      if (allow(e)) answer(true, scope, always)
    }
  })

  const forwarded = !!request.destination?.forwarded
  const via = request.via ? viaName(request.via, servers) : undefined
  // A rule needs a destination; an "allow" rule for a forwarded request also
  // needs the server it came through. Main decides, and says so.
  const canAlwaysRefuse = !!request.destination?.hostKeyFingerprint
  const alwaysHint = via ? t('sshAgent.approval.alwaysHintVia', { via }) : t('sshAgent.approval.alwaysHint')

  return (
    <div className="agent-approval-scrim" role="dialog" aria-modal="true">
      {/* Toasts move here while this is up, so they cannot cover it. */}
      <ToastSlot />
      <div className="agent-approval">
        <KeyRound size={28} className="agent-approval-icon" aria-hidden />
        <h2>{t('sshAgent.approval.title')}</h2>

        <dl className="agent-approval-facts">
          <dt>{t('sshAgent.approval.key')}</dt>
          <dd>
            {request.identity.name}
            <span className="agent-approval-fp">{request.identity.fingerprint}</span>
          </dd>

          <dt>{t('sshAgent.approval.goingTo')}</dt>
          <dd>
            {request.destination ? (
              <>
                {request.destination.hostKeyFingerprint ? (
                  <>
                    {request.destinationName && <span>{request.destinationName}</span>}
                    <span className="agent-approval-fp">{request.destination.hostKeyFingerprint}</span>
                  </>
                ) : (
                  <span className="agent-approval-warn">
                    <ShieldAlert size={13} aria-hidden /> {t('sshAgent.approval.unknownDestination')}
                  </span>
                )}
                {request.destination.forwarded && (
                  <span className="agent-approval-warn">
                    <Network size={13} aria-hidden /> {t('sshAgent.approval.forwarded')}
                  </span>
                )}
              </>
            ) : (
              <span className="agent-approval-warn">
                <ShieldAlert size={13} aria-hidden /> {t('sshAgent.approval.unknownDestination')}
              </span>
            )}
          </dd>
          {forwarded && (
            <>
              <dt>{t('sshAgent.approval.from')}</dt>
              <dd>{via ?? <span className="agent-approval-warn">{t('sshAgent.approval.fromUnknown')}</span>}</dd>
            </>
          )}
        </dl>

        {/* Refuse first, and focused. The safe answer should be the one a
            reflexive Return produces -- the expensive mistake here is allowing
            something you did not mean to, and it is not reversible. */}
        <div className="agent-approval-actions">
          <button className="btn" autoFocus onClick={() => answer(false)}>
            {t('sshAgent.approval.refuse')}
          </button>
          <button className="btn" {...yes('once')} title={forwarded ? t('sshAgent.approval.forwardedOnce') : undefined}>
            {t('sshAgent.approval.allowOnce')}
          </button>
          {/* A forwarded request is asked about every time (policy.ts), so a
              grant for a while would only ever cover this one signature.
              Offering it would be offering something that does not happen. */}
          {!forwarded && (
            <>
              <button className="btn" {...yes('window')}>
                {t('sshAgent.approval.allowWindow')}
              </button>
              <button className="btn" {...yes('session')}>
                {t('sshAgent.approval.allowSession')}
              </button>
            </>
          )}
        </div>

        {/* Always: a rule for this key, this host and where the request came
            from. Kept apart from the answers above, and listed in Settings,
            SSH, where it can be removed. */}
        {canAlwaysRefuse && (
          <div className="agent-approval-actions agent-approval-always">
            <button className="btn" onClick={() => answer(false, 'once', true)} title={alwaysHint}>
              {t('sshAgent.approval.alwaysRefuse')}
            </button>
            {request.canAlwaysAllow ? (
              <button className="btn" {...yes('once', true)} title={alwaysHint}>
                {t('sshAgent.approval.alwaysAllow')}
              </button>
            ) : (
              <button className="btn" disabled title={t('sshAgent.approval.alwaysUnavailable')}>
                {t('sshAgent.approval.alwaysAllow')}
              </button>
            )}
          </div>
        )}

        {queue.length > 1 && (
          <p className="fine">{t('sshAgent.approval.moreWaiting', { count: queue.length - 1 })}</p>
        )}
      </div>
    </div>
  )
}
