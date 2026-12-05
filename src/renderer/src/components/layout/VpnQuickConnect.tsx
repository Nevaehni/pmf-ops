import { useEffect, useState } from 'react'
import { Loader2, Shield, ShieldCheck } from 'lucide-react'
import { clsx } from '../../lib/format'
import { bridgeHas } from '../../lib/bridge'
import { useT, t as tr } from '../../lib/i18n'
import { withVaultUnlock } from '../../lib/withVaultUnlock'
import { useApp, useWorkspaceVpns } from '../../store/app'
import { toast } from '../../store/toast'
import { Popover } from '../common/Popover'
import { KIND_LABEL, isTransportKind } from '../vpn/VpnTransportSelect'
import { headline } from '../vpn/useVpnProfiles'
import { isVpnRunning, type VpnProfile, type VpnState, type VpnStatus } from '../../../../shared/vpn'
import type { MessageKey } from '../../../../shared/i18n'

const STATE_TEXT: Record<VpnState, MessageKey> = {
  stopped: 'layout.vpnQuick.state.stopped',
  error: 'layout.vpnQuick.state.error',
  connected: 'layout.status.vpnState.connected',
  degraded: 'layout.status.vpnState.degraded',
  reconnecting: 'layout.status.vpnState.reconnecting',
  starting: 'layout.status.vpnState.starting',
  authenticating: 'layout.status.vpnState.authenticating'
}

/** Up and passing traffic; up but not; on its way; off. */
type Tone = 'on' | 'trouble' | 'busy' | 'off'
const toneOf = (state: VpnState | undefined): Tone =>
  state === 'connected'
    ? 'on'
    : state === 'degraded' || state === 'reconnecting'
      ? 'trouble'
      : state === 'starting' || state === 'authenticating'
        ? 'busy'
        : 'off'

const vpnApi = (): Record<string, unknown> | undefined => window.pmfOps?.vpn as Record<string, unknown> | undefined

function openVpnPage(): void {
  const app = useApp.getState()
  app.setTunnelsTab('vpn')
  app.setActivity('tunnels')
}

/**
 * The VPN spot in the status bar: always there while the workspace has a VPN,
 * green and named when one is connected, plain "VPN off" when none is, amber
 * when one is up but not passing traffic. A click lists the workspace's VPNs
 * with Connect and Disconnect, so connecting does not mean a trip to Tunnels.
 *
 * Status is read from main's list every five seconds, every second while one
 * is on its way up or the list is open, and from the store when the VPN page
 * is streaming it.
 */
export function VpnQuickConnect(): React.JSX.Element | null {
  const t = useT()
  const here = useWorkspaceVpns()
  const all = useApp((s) => s.vpns)
  const streamed = useApp((s) => s.vpnStatuses)
  const [listed, setListed] = useState<Record<string, VpnStatus>>({})
  // This workspace's VPNs, and any VPN of another workspace that is up: it
  // still carries this machine's traffic, so it is still the user's to turn off.
  const runningElsewhere = (p: VpnProfile): boolean => {
    const st = listed[p.id]?.state
    return st !== undefined && isVpnRunning(st) && !here.some((h) => h.id === p.id)
  }
  const profiles = [...here, ...all.filter(runningElsewhere)].filter((p) => isTransportKind(p.spec.kind))
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  // Disconnecting would close these sessions: asked in the row first.
  const [confirm, setConfirm] = useState<{ id: string; count: number } | null>(null)

  const statusOf = (id: string): VpnStatus | undefined => listed[id] ?? streamed[id]
  const anyBusy = profiles.some((p) => toneOf(statusOf(p.id)?.state) === 'busy') || Object.values(busy).some(Boolean)
  const fast = anchor !== null || anyBusy

  useEffect(() => {
    if (!bridgeHas(vpnApi(), 'list')) return
    let live = true
    const read = (): void => {
      void window.pmfOps.vpn
        .list()
        .then((l) => {
          if (!live || !Array.isArray(l)) return
          setListed(Object.fromEntries(l.map((s) => [s.id, s])))
        })
        .catch(() => undefined)
    }
    read()
    const timer = setInterval(read, fast ? 1_000 : 5_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [fast])

  if (!bridgeHas(vpnApi(), 'list') || profiles.length === 0) return null

  const running = profiles.filter((p) => {
    const st = statusOf(p.id)?.state
    return st !== undefined && isVpnRunning(st)
  })
  const tone: Tone = running.some((p) => toneOf(statusOf(p.id)?.state) === 'trouble')
    ? 'trouble'
    : running.some((p) => toneOf(statusOf(p.id)?.state) === 'on')
      ? 'on'
      : running.length > 0
        ? 'busy'
        : 'off'
  const label =
    running.length === 0
      ? t('layout.vpnQuick.off')
      : running.length === 1
        ? running[0].name
        : t('layout.status.vpns', { count: running.length })

  const connect = async (p: VpnProfile): Promise<void> => {
    setBusy((b) => ({ ...b, [p.id]: true }))
    try {
      const r = await withVaultUnlock(tr('vpn.profiles.unlockReason', { name: p.name }), () =>
        Promise.resolve(window.pmfOps.vpn.start(p.id))
      )
      if (r?.ok) toast(tr('vpn.profiles.up', { name: p.name }), 'ok')
      else failed(p, r?.error ?? tr('vpn.profiles.startFailed'), r?.errorCode)
    } catch (err) {
      failed(p, err instanceof Error ? err.message : String(err))
    } finally {
      setBusy((b) => ({ ...b, [p.id]: false }))
    }
  }

  const disconnect = async (p: VpnProfile, sure = false): Promise<void> => {
    if (!sure && bridgeHas(vpnApi(), 'dependents')) {
      const live = ((await window.pmfOps.vpn.dependents(p.id)) ?? []).filter((d) => d.live)
      if (live.length > 0) {
        setConfirm({ id: p.id, count: live.length })
        return
      }
    }
    setConfirm(null)
    setBusy((b) => ({ ...b, [p.id]: true }))
    const st = statusOf(p.id)?.state
    try {
      // Anything short of up is still connecting, and an ordinary stop would
      // wait for that attempt to give up first.
      const r = await window.pmfOps.vpn.stop(p.id, st !== 'connected' && st !== 'degraded')
      if (r?.ok) toast(tr('vpn.profiles.stopped', { name: p.name }))
      else failed(p, r?.error ?? tr('vpn.profiles.stopFailed'), r?.errorCode)
    } catch (err) {
      failed(p, err instanceof Error ? err.message : String(err))
    } finally {
      setBusy((b) => ({ ...b, [p.id]: false }))
    }
  }

  return (
    <>
      <button
        type="button"
        className={clsx('item vpn-quick', `is-${tone}`)}
        title={t('layout.vpnQuick.title')}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())}
        onMouseDown={(e) => anchor && e.stopPropagation()}
      >
        {tone === 'busy' ? (
          <Loader2 size={12} className="spin" aria-hidden />
        ) : tone === 'on' ? (
          <ShieldCheck size={12} aria-hidden />
        ) : (
          <Shield size={12} aria-hidden />
        )}
        <span>{label}</span>
      </button>
      <Popover anchor={anchor} open={anchor !== null} onClose={() => setAnchor(null)} placement="above" ariaLabel={t('layout.vpnQuick.heading')}>
        <div className="vpn-quick-card">
          <div className="vpn-quick-head">{t('layout.vpnQuick.heading')}</div>
          {profiles.map((p) => {
            const st = statusOf(p.id)
            const rowTone = toneOf(st?.state)
            const on = st !== undefined && isVpnRunning(st.state)
            const working = busy[p.id]
            return (
              <div key={p.id} className="vpn-quick-row">
                <div className="vpn-quick-line">
                  <span className={clsx('vpn-quick-dot', `is-${st?.state === 'error' ? 'error' : rowTone}`)} aria-hidden />
                  <span className="vpn-quick-name">
                    <span>{p.name}</span>
                    <span className="vpn-quick-sub">
                      {t('layout.vpnQuick.sub', { kind: KIND_LABEL[p.spec.kind], state: t(STATE_TEXT[st?.state ?? 'stopped']) })}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={clsx('btn sm', !on && 'primary')}
                    disabled={working}
                    onClick={() => void (on ? disconnect(p) : connect(p))}
                  >
                    {working ? (
                      <Loader2 size={12} className="spin" aria-hidden />
                    ) : on ? (
                      rowTone === 'busy' ? t('layout.vpnQuick.cancel') : t('layout.vpnQuick.disconnect')
                    ) : (
                      t('layout.vpnQuick.connect')
                    )}
                  </button>
                </div>
                {st?.state === 'error' && st.error && <div className="vpn-quick-error">{headline(st.error, st.errorCode)}</div>}
                {confirm?.id === p.id && (
                  <div className="vpn-quick-confirm">
                    <span>{t('vpn.profiles.sessionsUsing', { count: confirm.count })}</span>
                    <span className="grow" />
                    <button type="button" className="btn sm" onClick={() => setConfirm(null)}>
                      {t('vpn.profiles.keepRunning')}
                    </button>
                    <button type="button" className="btn sm danger outline" onClick={() => void disconnect(p, true)}>
                      {t('vpn.profiles.stopAnyway')}
                    </button>
                  </div>
                )}
              </div>
            )
          })}
          <button
            type="button"
            className="btn sm ghost vpn-quick-foot"
            onClick={() => {
              setAnchor(null)
              openVpnPage()
            }}
          >
            {t('layout.vpnQuick.manage')}
          </button>
        </div>
      </Popover>
    </>
  )
}

function failed(p: VpnProfile, error: string, code?: VpnStatus['errorCode']): void {
  toast(tr('vpn.profiles.errorToast', { name: p.name, message: headline(error, code) }), 'error', {
    label: tr('layout.vpnQuick.open'),
    run: openVpnPage
  })
}
