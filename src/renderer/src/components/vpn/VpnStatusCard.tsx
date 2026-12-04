import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, Check, Copy, ExternalLink, Info } from 'lucide-react'
import { WG_HANDSHAKE_STALE_SEC, tailscaleHostname } from '../../../../shared/vpn'
import { engineForKindIsBundled, engineForKindIsUserSupplied } from '../../../../shared/vpnEngines'
import type {
  FrpProxyStatus,
  NgrokEndpoint,
  OpenVpnAuthMode,
  TailnetPeer,
  FrpSpec,
  VpnBoundListener,
  VpnKind,
  VpnProfile,
  VpnStatus
} from '../../types'
import { bytes, clsx, duration } from '../../lib/format'
import { bridgeHas } from '../../lib/bridge'
import { VpnDiagnose } from './VpnDiagnose'
import { t as tr, useT } from '../../lib/i18n'
import type { MessageKey } from '../../../../shared/i18n'
import '../../styles/vpnForms.css'

// How healthy a profile is, as the UI cares about it. Deliberately coarser than
// VpnState in one place and finer in another: `reconnecting` and `degraded`
// both mean "up, not carrying traffic", and `connected` splits in two because a
// WireGuard peer can be connected with a handshake that stopped happening.
export type VpnHealth = 'off' | 'connecting' | 'ok' | 'degraded' | 'error'

// E63: the sidecar reports an age, but a system clock jump (sleep/wake, an NTP
// step) can still produce a negative one. An age is never negative, and
// "handshake -4s ago" reads as a bug in the client rather than a clock event.
function clampAge(sec: number): number {
  return Math.max(0, Math.round(sec))
}

/** True while the handshake is fresh enough that traffic is actually moving. */
export function isHandshakeFresh(lastHandshakeSec: number | undefined): boolean {
  if (lastHandshakeSec === undefined) return false
  return clampAge(lastHandshakeSec) < WG_HANDSHAKE_STALE_SEC
}

/** "handshake 12s ago" — relative, never a wall-clock timestamp. A timestamp
 *  makes the reader do the subtraction, and the subtraction is the whole
 *  question being asked. */
export function handshakeLabel(lastHandshakeSec: number | undefined): string {
  if (lastHandshakeSec === undefined) return tr('vpn.status.noHandshake')
  const age = clampAge(lastHandshakeSec)
  if (age < 60) return tr('vpn.status.handshakeSeconds', { s: age })
  if (age < 3600) return tr('vpn.status.handshakeMinutes', { m: Math.floor(age / 60), s: age % 60 })
  return tr('vpn.status.handshakeHours', {
    h: Math.floor(age / 3600),
    m: Math.floor((age % 3600) / 60)
  })
}

/** "1 proxy", "3 proxies". Lives here because the pane and the sidebar both
 *  say it, and the sidebar used to say "1 proxies". */
export function proxyCount(n: number): string {
  return tr('vpn.status.proxyCount', { count: n })
}

/** The one-line description of an frp client: where it dials and how much it
 *  carries. A profile with no server address yet says so — ":7000 · 0 proxies"
 *  reads as a field the app failed to load rather than one nobody has filled
 *  in. */
export function frpSummary(spec: FrpSpec): string {
  const server = spec.serverAddr ? `${spec.serverAddr}:${spec.serverPort}` : tr('vpn.status.noServer')
  return `${server} · ${proxyCount(spec.proxies.length)}`
}

/** Why a profile is amber, in a sentence. Every degraded state had one except
 *  the two frp ones, which showed a chip and left the user to guess. */
export function degradedReason(kind: VpnKind, status: VpnStatus | undefined): string {
  if (status?.state === 'reconnecting') return tr('vpn.status.reconnecting')
  if (status?.state === 'degraded') {
    if (kind === 'frp') {
      return tr('vpn.status.frpDegraded')
    }
    return tr('vpn.status.noTraffic')
  }
  if (status?.fullTunnelIgnored?.otherRoutes === 0) return tr('vpn.status.fullTunnelIgnored')
  // Connected, with a WireGuard handshake old enough that nothing is crossing.
  return tr('vpn.status.staleHandshake', { seconds: WG_HANDSHAKE_STALE_SEC })
}

export function vpnHealth(status: VpnStatus | undefined): VpnHealth {
  if (!status || status.state === 'stopped') return 'off'
  if (status.state === 'error') return 'error'
  if (status.state === 'degraded' || status.state === 'reconnecting') return 'degraded'
  if (status.state === 'starting' || status.state === 'authenticating') return 'connecting'
  // Connected, which for WireGuard is not the same as working: the interface is
  // up and the peer is configured, but if the handshake has gone stale nothing
  // is crossing it. Amber, not red — down and up-but-silent call for different
  // reactions, and almost no WireGuard UI tells them apart.
  if (status.kind === 'wireguard' && !isHandshakeFresh(status.stats?.lastHandshakeSec)) {
    return 'degraded'
  }
  // Connected, to a server whose only route was the default one, which this
  // profile ignored: up, and carrying nothing. It used to be green.
  if (status.fullTunnelIgnored?.otherRoutes === 0) return 'degraded'
  return 'ok'
}

const HEALTH_LABEL: Record<VpnHealth, MessageKey> = {
  off: 'vpn.status.healthOff',
  connecting: 'vpn.status.healthConnecting',
  ok: 'vpn.status.healthOk',
  degraded: 'vpn.status.healthDegraded',
  error: 'vpn.status.healthError'
}

const HEALTH_CHIP: Record<VpnHealth, string> = {
  off: '',
  connecting: 'info',
  ok: 'ok',
  degraded: 'warn',
  error: 'danger'
}

// `.status-dot`'s states, each with its own shape as well as its colour. Amber
// is `idle`, which is exactly the shade `degraded` wants; `error` is the red
// square. It used to be `offline` repainted red inline, which covered the
// offline ring with a filled disc — the same shape as `ok`, told apart by
// colour alone.
const HEALTH_DOT: Record<VpnHealth, string> = {
  off: 'offline',
  connecting: 'connecting',
  ok: 'online',
  degraded: 'idle',
  error: 'error'
}

export function HealthDot({ health }: { health: VpnHealth }): React.JSX.Element {
  return <span className={clsx('status-dot', HEALTH_DOT[health])} />
}

export function HealthChip({ health }: { health: VpnHealth }): React.JSX.Element {
  const t = useT()
  return <span className={clsx('chip', HEALTH_CHIP[health])}>{t(HEALTH_LABEL[health])}</span>
}

/** E25. A listener on anything but the loopback is reachable by every other
 *  machine on the network, which is a different product than the one the user
 *  thinks they configured. */
export function isLoopbackBind(host: string): boolean {
  const h = host.trim().toLowerCase()
  return h === '' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h === 'localhost'
}

const BIND_WARNING: Record<'listener' | 'visitor' | 'proxy', MessageKey> = {
  listener: 'vpn.status.bindWarningListener',
  visitor: 'vpn.status.bindWarningVisitor',
  proxy: 'vpn.status.bindWarningProxy'
}

/** `what` names the thing bound, and picks the whole sentence rather than a
 *  phrase dropped into one, so a translation can put it where it belongs. */
export function BindWarning({
  host,
  what
}: {
  host: string
  what: keyof typeof BIND_WARNING
}): React.JSX.Element | null {
  const t = useT()
  if (isLoopbackBind(host)) return null
  return (
    <div className="row" style={{ gap: 6, color: 'var(--warn)', fontSize: 11 }}>
      <AlertTriangle size={12} />
      <span>{t(BIND_WARNING[what], { host })}</span>
    </div>
  )
}

function listenerLabel(l: VpnBoundListener): string {
  if (l.kind === 'forward' && l.targetHost) {
    return `${l.bindHost}:${l.bindPort} → ${l.targetHost}:${l.targetPort}`
  }
  return `${l.bindHost}:${l.bindPort}`
}

// --------------------------------------------------------------- the details

const AUTH_LABEL: Record<OpenVpnAuthMode, MessageKey> = {
  none: 'vpn.profileForm.authNone',
  userpass: 'vpn.profileForm.authUserpass',
  'userpass-otp': 'vpn.profileForm.authUserpassOtp'
}

/** WireGuard's own default when a profile sets none (sidecar/netd/tunnel.go). */
const WG_DEFAULT_MTU = 1420

const isDefaultPrefix = (cidr: string): boolean => {
  const c = cidr.trim()
  return c === '0.0.0.0/0' || c === '::/0'
}

/** Re-renders every `ms` while `on`, for the "connected for" clock. */
function useTick(on: boolean, ms = 1000): void {
  const [, bump] = useState(0)
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => bump((n) => n + 1), ms)
    return () => clearInterval(timer)
  }, [on, ms])
}

/** The host platform, or null until the round trip lands — never guessed. */
function usePlatform(): NodeJS.Platform | null {
  const [platform, setPlatform] = useState<NodeJS.Platform | null>(null)
  useEffect(() => {
    let live = true
    void window.pmfOps?.platform?.().then((p) => {
      if (live) setPlatform(p)
    })
    return () => {
      live = false
    }
  }, [])
  return platform
}

/** This machine's own Tailscale name, which lives beside the node key rather
 *  than on the profile. Read once; undefined until it lands or if unset. */
function useDeviceHostname(id: string, on: boolean): string | undefined {
  const [name, setName] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!on || !bridgeHas(window.pmfOps?.vpn as Record<string, unknown> | undefined, 'deviceHostname')) return
    let live = true
    void window.pmfOps?.vpn.deviceHostname(id).then((n) => {
      if (live) setName(n)
    })
    return () => {
      live = false
    }
  }, [id, on])
  return name
}

/** Copies one value, and says so on the button for a moment. */
function CopyValue({ value, what }: { value: string; what: string }): React.JSX.Element {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const label = copied ? t('common.copied') : t('vpn.status.copyValue', { what })
  return (
    <button
      type="button"
      className="icon-btn sm vpnc-copy"
      title={label}
      aria-label={label}
      onClick={() => {
        window.pmfOps?.clipboard?.write(value)
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  )
}

/**
 * One key and its value.
 *
 * Long values are cut with an ellipsis and carried in full on hover; the ones
 * worth pasting somewhere (addresses, paths, error codes) get a copy button so
 * the cut never costs the user the value itself.
 */
function Row({
  k,
  v,
  mono,
  copy,
  tone,
  title
}: {
  k: string
  v: ReactNode
  mono?: boolean
  /** The text to copy. Absent for a value nobody pastes. */
  copy?: string
  tone?: 'warn' | 'danger' | 'muted'
  title?: string
}): React.JSX.Element {
  return (
    <div className="vpnc-row">
      <dt>{k}</dt>
      <dd className={clsx(tone && `vpnc-${tone}`)}>
        <span className={clsx('vpnc-v', mono && 'mono')} title={title ?? (typeof v === 'string' ? v : copy)}>
          {v}
        </span>
        {copy && <CopyValue value={copy} what={k} />}
      </dd>
    </div>
  )
}

/** A group of rows under a small heading. Renders nothing when every row in it
 *  was left out, so a kind with nothing to say about routing has no empty
 *  "Routing" heading. */
function Group({ title, children }: { title: string; children: ReactNode }): React.JSX.Element | null {
  const rows = (Array.isArray(children) ? children : [children]).flat().filter(Boolean)
  if (rows.length === 0) return null
  return (
    <div className="vpnc-group">
      <h4 className="vpnc-group-title">{title}</h4>
      <dl className="vpnc-kv">{rows}</dl>
    </div>
  )
}

/** A list value, one item per line, for the handful of rows that hold several
 *  addresses. Joined for the copy button. */
function Lines({ items }: { items: string[] }): React.JSX.Element {
  return (
    <span className="vpnc-lines">
      {items.map((s, i) => (
        <span key={`${s}-${i}`} className="vpnc-line" title={s}>
          {s}
        </span>
      ))}
    </span>
  )
}

const day = 86_400_000

function certRow(notAfter: number, k: string): React.JSX.Element {
  const date = new Date(notAfter).toLocaleDateString()
  const left = Math.ceil((notAfter - Date.now()) / day)
  if (left <= 0) return <Row k={k} v={tr('vpn.status.certExpired', { date })} tone="danger" />
  if (left <= 30) return <Row k={k} v={tr('vpn.status.certExpiresSoon', { date, count: left })} tone="warn" />
  return <Row k={k} v={tr('vpn.status.certExpires', { date })} />
}

/**
 * What this profile is and what it is doing, grouped.
 *
 * Every row comes from the profile spec or from the status and stats main
 * already sends; nothing here asks the engine for more. Secrets are never on
 * the spec — only vault refs — and a ref is only ever described ("saved in
 * the vault"), never shown.
 */
function ProfileDetails({ profile, status }: { profile: VpnProfile; status: VpnStatus | undefined }): React.JSX.Element {
  const t = useT()
  const spec = profile.spec
  const stats = status?.stats
  const health = vpnHealth(status)
  const platform = usePlatform()
  const up = status !== undefined && status.state !== 'stopped' && status.state !== 'error'
  useTick(up && status?.since !== undefined)
  const deviceOverride = useDeviceHostname(profile.id, spec.kind === 'tailscale')

  // ----- status
  const statusRows = [
    <Row key="state" k={t('vpn.status.state')} v={t(HEALTH_LABEL[health])} />,
    status?.since !== undefined && status.state !== 'stopped' && (
      <Row
        key="since"
        k={health === 'ok' || health === 'degraded' ? t('vpn.status.connectedFor') : t('vpn.status.inStateFor')}
        v={duration(status.since)}
        title={new Date(status.since).toLocaleString()}
      />
    ),
    spec.kind === 'wireguard' && (
      <Row key="hs" k={t('vpn.status.handshake')} v={handshakeLabel(stats?.lastHandshakeSec)} />
    ),
    stats?.latencyMs !== undefined && (
      <Row key="lat" k={t('vpn.status.latency')} v={t('vpn.status.latencyValue', { ms: Math.round(stats.latencyMs) })} />
    ),
    // Not for ngrok: it reports per-endpoint counters that cannot honestly be
    // collapsed into one pair, so the driver sends zeroes and two rows reading
    // "0 B" would be a claim about traffic rather than an absence of one.
    // frp sends no counters at all, and `bytes(undefined)` printed "NaN".
    stats && spec.kind !== 'ngrok' && typeof stats.rxBytes === 'number' && (
      <Row key="rx" k={t('vpn.status.received')} v={bytes(stats.rxBytes)} />
    ),
    stats && spec.kind !== 'ngrok' && typeof stats.txBytes === 'number' && (
      <Row key="tx" k={t('vpn.status.sent')} v={bytes(stats.txBytes)} />
    ),
    status && status.restarts > 0 && (
      <Row key="restarts" k={t('vpn.status.restarts')} v={String(status.restarts)} tone="warn" />
    ),
    status?.errorCode && (
      <Row key="code" k={t('vpn.status.errorCodeLabel')} v={status.errorCode} mono copy={status.errorCode} />
    )
  ]

  // ----- connection and routing, per kind
  const connection: (React.JSX.Element | false | undefined | '')[] = []
  const routing: (React.JSX.Element | false | undefined | '')[] = []

  if (stats?.assignedIp) {
    connection.push(
      <Row key="ip" k={t('vpn.status.assignedIp')} v={stats.assignedIp} mono copy={stats.assignedIp} />
    )
  }

  if (spec.kind === 'wireguard') {
    const allowed = [...new Set(spec.peers.flatMap((p) => p.allowedIps ?? []))]
    const endpoints = [...new Set(spec.peers.map((p) => p.endpoint).filter(Boolean))]
    connection.push(
      <Row
        key="mode"
        k={t('vpn.status.mode')}
        v={spec.mode === 'system' ? t('vpn.status.modeSystem') : t('vpn.status.modeUserspace')}
      />,
      stats?.remoteEndpoint ? (
        <Row key="ep" k={t('vpn.status.endpoint')} v={stats.remoteEndpoint} mono copy={stats.remoteEndpoint} />
      ) : (
        endpoints.length > 0 && (
          <Row
            key="ep"
            k={t('vpn.status.endpoint')}
            v={<Lines items={endpoints} />}
            mono
            copy={endpoints.join('\n')}
          />
        )
      ),
      spec.addresses.length > 0 && (
        <Row
          key="addr"
          k={t('vpn.status.interfaceAddresses')}
          v={<Lines items={spec.addresses} />}
          mono
          copy={spec.addresses.join(', ')}
        />
      ),
      <Row
        key="mtu"
        k={t('vpn.status.mtu')}
        v={spec.mtu ? String(spec.mtu) : t('vpn.status.mtuDefault', { mtu: WG_DEFAULT_MTU })}
      />
    )
    routing.push(
      <Row
        key="traffic"
        k={t('vpn.status.traffic')}
        v={spec.mode === 'userspace' ? t('vpn.status.trafficListeners') : t('vpn.status.trafficRouted')}
      />,
      allowed.length > 0 && (
        <Row
          key="allowed"
          k={spec.mode === 'userspace' ? t('vpn.status.peerNetworks') : t('vpn.status.routedNetworks')}
          v={<Lines items={allowed} />}
          mono
          copy={allowed.join(', ')}
          tone={spec.mode === 'userspace' && allowed.some(isDefaultPrefix) ? 'muted' : undefined}
        />
      ),
      <Row
        key="dns"
        k={t('vpn.status.dns')}
        v={spec.dns.length > 0 ? <Lines items={spec.dns} /> : t('vpn.status.dnsNotSet')}
        mono={spec.dns.length > 0}
        copy={spec.dns.length > 0 ? spec.dns.join(', ') : undefined}
      />
    )
  }

  if (spec.kind === 'openvpn') {
    const remotes = (spec.remotes ?? []).map((r) => `${r.host}:${r.port} ${r.proto}`.trim())
    const stored = !!(spec.usernameRef || spec.passwordRef)
    const method = t(AUTH_LABEL[spec.authMode])
    connection.push(
      stats?.remoteEndpoint && (
        <Row key="to" k={t('vpn.status.connectedTo')} v={stats.remoteEndpoint} mono copy={stats.remoteEndpoint} />
      ),
      remotes.length > 0 && (
        <Row key="remotes" k={t('vpn.status.servers')} v={<Lines items={remotes} />} mono copy={remotes.join('\n')} />
      ),
      <Row
        key="signin"
        k={t('vpn.status.signIn')}
        v={
          spec.authMode === 'none'
            ? method
            : stored
              ? t('vpn.status.signInStored', { method })
              : t('vpn.status.signInAsked', { method })
        }
      />,
      spec.clientCertNotAfter !== undefined && certRow(spec.clientCertNotAfter, t('vpn.status.certificate')),
      spec.httpProxy && (
        <Row
          key="proxy"
          k={t('vpn.status.httpProxy')}
          v={`${spec.httpProxy.host}:${spec.httpProxy.port}`}
          mono
          copy={`${spec.httpProxy.host}:${spec.httpProxy.port}`}
        />
      )
    )
    routing.push(
      <Row
        key="traffic"
        k={t('vpn.status.traffic')}
        v={spec.redirectGateway ? t('vpn.status.trafficAll') : t('vpn.status.trafficServerNetworks')}
        tone={spec.redirectGateway ? 'warn' : undefined}
      />
    )
  }

  if (spec.kind === 'frp') {
    const server = spec.serverAddr ? `${spec.serverAddr}:${spec.serverPort}` : ''
    const p = spec.transport.protocol
    connection.push(
      <Row
        key="server"
        k={t('vpn.status.server')}
        v={server || t('vpn.status.noServer')}
        mono={!!server}
        copy={server || undefined}
      />,
      <Row
        key="transport"
        k={t('vpn.status.transport')}
        v={
          spec.transport.tlsEnable
            ? t('vpn.status.transportTls', { protocol: p })
            : t('vpn.status.transportPlain', { protocol: p })
        }
        tone={spec.transport.tlsEnable ? undefined : 'warn'}
      />,
      spec.transport.proxyUrl && (
        <Row
          key="cproxy"
          k={t('vpn.status.corporateProxy')}
          v={spec.transport.proxyUrl}
          mono
          copy={spec.transport.proxyUrl}
        />
      ),
      <Row
        key="auth"
        k={t('vpn.status.auth')}
        v={
          spec.auth.method === 'oidc'
            ? t('vpn.status.authOidc', { client: spec.auth.oidc?.clientId ?? '-' })
            : spec.auth.tokenRef
              ? t('vpn.status.authToken')
              : t('vpn.status.authNoToken')
        }
      />,
      spec.publicHost && (
        <Row
          key="domain"
          k={t('vpn.status.publicDomain')}
          v={`*.${spec.publicHost.baseDomain}`}
          mono
          copy={spec.publicHost.baseDomain}
        />
      ),
      <Row key="proxies" k={t('vpn.status.proxies')} v={proxyCount(spec.proxies.length)} />,
      spec.visitors.length > 0 && (
        <Row key="visitors" k={t('vpn.status.visitors')} v={String(spec.visitors.length)} />
      )
    )
  }

  if (spec.kind === 'tailscale') {
    const name = tailscaleHostname(spec, deviceOverride)
    const tailnet = stats?.tailnetPeers ?? []
    connection.push(
      <Row
        key="name"
        k={t('vpn.status.deviceName')}
        v={name ?? t('vpn.status.deviceNameAuto')}
        mono={!!name}
        copy={name}
      />,
      <Row
        key="devices"
        k={t('vpn.status.devices')}
        v={
          !spec.showPeers
            ? t('vpn.status.devicesHidden')
            : tailnet.length > 0
              ? t('vpn.status.devicesOnline', {
                  online: tailnet.filter((d) => d.online).length,
                  total: tailnet.length
                })
              : t('vpn.status.devicesNone')
        }
      />
    )
  }

  if (spec.kind === 'ngrok') {
    const tunnels = spec.tunnels.map((tn) =>
      tn.domain
        ? t('vpn.status.tunnelReserved', { name: tn.name, proto: tn.proto, port: tn.localPort, domain: tn.domain })
        : t('vpn.status.tunnelRandom', { name: tn.name, proto: tn.proto, port: tn.localPort })
    )
    connection.push(
      <Row
        key="authtoken"
        k={t('vpn.status.authtoken')}
        v={spec.authtokenRef ? t('vpn.status.savedInVault') : t('vpn.status.notSet')}
        tone={spec.authtokenRef ? undefined : 'warn'}
      />,
      tunnels.length > 0 && <Row key="tunnels" k={t('vpn.status.tunnels')} v={<Lines items={tunnels} />} />
    )
  }

  // ----- profile
  const binaryPath = spec.kind === 'openvpn' || spec.kind === 'frp' ? spec.binaryPath : undefined
  const sourcePath = spec.kind === 'openvpn' || spec.kind === 'wireguard' ? spec.sourcePath : undefined
  const stripped = spec.strippedDirectives?.length ?? 0
  const engine = binaryPath ? (
    <Row key="engine" k={t('vpn.status.engine')} v={binaryPath} mono copy={binaryPath} />
  ) : spec.kind === 'tailscale' || spec.kind === 'ngrok' || engineForKindIsBundled(spec.kind, platform) ? (
    <Row key="engine" k={t('vpn.status.engine')} v={t('vpn.status.engineBuiltIn')} />
  ) : engineForKindIsUserSupplied(spec.kind, platform) ? (
    <Row key="engine" k={t('vpn.status.engine')} v={t('vpn.status.engineSystem')} />
  ) : null

  const profileRows = [
    <Row
      key="auto"
      k={t('vpn.status.autoConnect')}
      v={profile.autoStart ? t('vpn.status.autoConnectOn') : t('common.off')}
    />,
    engine,
    sourcePath && <Row key="src" k={t('vpn.status.importedFrom')} v={sourcePath} mono copy={sourcePath} />,
    stripped > 0 && (
      <Row key="stripped" k={t('vpn.status.removedOnImport')} v={t('vpn.status.removedLines', { count: stripped })} />
    )
  ]

  return (
    <div className="vpnc-groups">
      <Group title={t('vpn.status.sectionStatus')}>{statusRows}</Group>
      <Group title={t('vpn.status.sectionConnection')}>{connection}</Group>
      <Group title={t('vpn.status.sectionRouting')}>{routing}</Group>
      <Group title={t('vpn.status.sectionProfile')}>{profileRows}</Group>
    </div>
  )
}

/**
 * One row per WireGuard peer: what the profile says about it beside what the
 * sidecar measured.
 *
 * The aggregate above is the SUM: a site-to-site link with one dead peer and
 * one busy one shows the busy peer's traffic and handshake, and looks healthy.
 * The configured peers are always listed; the measured columns read "-" until
 * the sidecar has sent a row for that peer, which is not the same as zero.
 */
function WireGuardPeers({ profile, status }: { profile: VpnProfile; status: VpnStatus | undefined }): React.JSX.Element | null {
  const t = useT()
  if (profile.spec.kind !== 'wireguard') return null
  const live = new Map((status?.stats?.peers ?? []).map((p) => [p.publicKey, p]))
  const configured = profile.spec.peers
  const keys = [...new Set([...configured.map((p) => p.publicKey), ...live.keys()])].filter(Boolean)
  if (keys.length === 0) return null
  return (
    <div className="vpnc-block">
      <h4 className="vpnc-group-title">{t('vpn.status.peers')}</h4>
      <div className="vpnc-table-wrap">
        <table className="mini-table vpnc-table">
          <thead>
            <tr>
              <th>{t('vpn.status.peer')}</th>
              <th>{t('vpn.status.endpoint')}</th>
              <th>{t('vpn.status.allowedIps')}</th>
              <th>{t('vpn.status.keepalive')}</th>
              <th>{t('vpn.status.handshake')}</th>
              <th>{t('vpn.status.received')}</th>
              <th>{t('vpn.status.sent')}</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((key) => {
              const conf = configured.find((p) => p.publicKey === key)
              const row = live.get(key)
              const endpoint = row?.endpoint || conf?.endpoint || '-'
              const allowed = conf?.allowedIps?.join(', ') || '-'
              return (
                <tr key={key}>
                  {/* Truncated because a base64 key is 44 characters of noise
                      and the first few identify it among a handful of peers.
                      A public key is not a secret, so the whole of it is on
                      hover and on the copy button. */}
                  <td>
                    <span className="vpnc-peer-key">
                      <span className="mono" title={key}>
                        {key.slice(0, 10)}…
                      </span>
                      <CopyValue value={key} what={t('vpn.status.peer')} />
                    </span>
                  </td>
                  <td className="mono vpnc-cell" title={endpoint}>
                    {endpoint}
                  </td>
                  <td className="mono vpnc-cell" title={allowed}>
                    {allowed}
                  </td>
                  <td>
                    {conf?.persistentKeepalive
                      ? t('vpn.status.keepaliveValue', { s: conf.persistentKeepalive })
                      : t('common.off')}
                  </td>
                  <td>{row ? handshakeLabel(row.lastHandshakeSec) : '-'}</td>
                  <td>{row ? bytes(row.rxBytes) : '-'}</td>
                  <td>{row ? bytes(row.txBytes) : '-'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

interface VpnStatusCardProps {
  profile: VpnProfile
  status: VpnStatus | undefined
  /** Asks before letting this server have the default route. Absent where
   *  the card is shown without a way to act on it. */
  onAllowFullTunnel?: () => void
}

export function VpnStatusCard({ profile, status, onAllowFullTunnel }: VpnStatusCardProps): React.JSX.Element {
  const t = useT()
  const health = vpnHealth(status)
  const stats = status?.stats
  const listeners = status?.listeners ?? []
  const proxies: FrpProxyStatus[] = stats?.proxies ?? []
  const endpoints: NgrokEndpoint[] = stats?.endpoints ?? []
  const peers: TailnetPeer[] = stats?.tailnetPeers ?? []

  return (
    <div className="card vpnc">
      {/**
       * The authorisation link, as controls.
       *
       * A tsnet node is PMF Ops's OWN device on the tailnet — not a view of a
       * Tailscale client the user may also be running — so it has to be
       * authorised once, in a browser, the first time it starts. That link
       * reached the user only as engine log output: wrapped across two lines
       * by the log viewer, in text that could not be selected, inside a
       * message the engine reprints every five seconds. So the one action the
       * screen was asking for could not actually be taken from it.
       */}
      {status?.authUrl && <AuthoriseNode url={status.authUrl} />}

      {status?.error && (
        // The code is for a bug report, not for reading: it is in the Status
        // group below, with a copy button, and on hover here.
        <div
          className="conn-error"
          style={{ borderRadius: 'var(--r-sm)', border: 'none' }}
          title={status.errorCode ? t('vpn.status.errorCode', { code: status.errorCode }) : undefined}
        >
          <AlertTriangle size={13} />
          <span>{status.error}</span>
        </div>
      )}

      {health === 'degraded' && (
        // Every kind, not just WireGuard: an frp client whose proxies failed
        // used to get the amber chip and no sentence at all.
        <div className="row" style={{ gap: 6, color: 'var(--warn)', fontSize: 12 }}>
          <AlertTriangle size={13} />
          <span className="grow">{degradedReason(profile.spec.kind, status)}</span>
          {status?.fullTunnelIgnored && onAllowFullTunnel && (
            <button className="btn sm" onClick={onAllowFullTunnel}>
              {t('vpn.status.allowFullTunnel')}
            </button>
          )}
        </div>
      )}

      {/* The same ignored default route, on a server that lists networks of
          its own as well: the tunnel works, for those networks only. Said
          once, plainly, because it is not what the server meant. */}
      {health === 'ok' && status?.fullTunnelIgnored && status.fullTunnelIgnored.otherRoutes !== 0 && (
        <div className="row" style={{ gap: 6, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
          <Info size={13} />
          <span className="grow">{t('vpn.status.fullTunnelIgnoredPartial')}</span>
          {onAllowFullTunnel && (
            <button className="btn sm" onClick={onAllowFullTunnel}>
              {t('vpn.status.allowFullTunnel')}
            </button>
          )}
        </div>
      )}

      <ProfileDetails profile={profile} status={status} />

      {/* The public URLs. This is the entire point of an ngrok tunnel: the
          address is assigned by the server, it changes on every run unless a
          domain is reserved, and it exists nowhere else in the app — so a card
          that showed state and not the URL would be showing everything except
          the thing the user came for. Selectable and copyable, because it gets
          pasted. */}
      {endpoints.length > 0 && (
        <div className="vpnc-block">
          <h4 className="vpnc-group-title">{t('vpn.status.publicUrls')}</h4>
          {endpoints.map((e) => (
            <div key={e.name} className="vpnc-url">
              <span className="faint vpnc-url-name">{e.name}</span>
              <span className="mono selectable vpnc-v" title={e.publicUrl}>
                {e.publicUrl}
              </span>
              <CopyValue value={e.publicUrl} what={e.name} />
              {e.localAddr && <span className="faint vpnc-url-local">→ {e.localAddr}</span>}
            </div>
          ))}
        </div>
      )}

      {/* The tailnet's other devices, which are what a user joins a tailnet to
          reach — and the answer to "is the machine I want actually up". Shown
          only when the profile asked for them, so a profile that just wants a
          connection is not handed a device inventory it did not request. */}
      {peers.length > 0 && (
        <div className="vpnc-block">
          <h4 className="vpnc-group-title">{t('vpn.status.devices')}</h4>
          {peers.map((p) => (
            <div key={p.host} className="vpnc-device">
              <span aria-hidden className={clsx('vpnc-device-dot', p.online && 'on')} />
              {/* Colour is not the only carrier: the title says it in words. */}
              <span className="vpnc-device-name" title={p.online ? t('vpn.status.online') : t('vpn.status.offline')}>
                {p.name}
              </span>
              <span className="mono selectable faint vpnc-device-host">{p.host}</span>
              <CopyValue value={p.host} what={p.name} />
              {p.os && <span className="faint vpnc-device-os">{p.os}</span>}
            </div>
          ))}
        </div>
      )}

      <WireGuardPeers profile={profile} status={status} />

      {listeners.length > 0 && (
        <div className="vpnc-block">
          <h4 className="vpnc-group-title">{t('vpn.status.localListeners')}</h4>
          {listeners.map((l, i) => (
            <div key={`${l.bindHost}:${l.bindPort}-${i}`} className="col" style={{ gap: 4 }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="chip">{l.kind}</span>
                <span className="mono selectable" style={{ fontSize: 12 }}>
                  {listenerLabel(l)}
                </span>
                <CopyValue value={`${l.bindHost}:${l.bindPort}`} what={l.kind} />
              </div>
              <BindWarning host={l.bindHost} what="listener" />
            </div>
          ))}
        </div>
      )}

      {profile.spec.kind === 'frp' && (
        <div className="vpnc-block">
          <h4 className="vpnc-group-title">{t('vpn.status.proxies')}</h4>
          {proxies.length === 0 ? (
            // frp publishes no client-side byte counters, so this table is the
            // telemetry. Saying so beats showing invented rx/tx numbers.
            <span className="faint" style={{ fontSize: 11 }}>
              {t('vpn.status.noProxyStatus')}
            </span>
          ) : (
            <div className="vpnc-table-wrap">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>{t('vpn.status.proxy')}</th>
                    <th>{t('vpn.status.type')}</th>
                    <th>{t('vpn.status.status')}</th>
                    <th>{t('vpn.status.local')}</th>
                    <th>{t('vpn.status.remote')}</th>
                  </tr>
                </thead>
                <tbody>
                  {proxies.map((p) => (
                    <tr key={p.name}>
                      <td className="strong">{p.name}</td>
                      <td>{p.type}</td>
                      <td style={p.err ? { color: 'var(--danger)' } : undefined}>
                        {p.err ? `${p.status}: ${p.err}` : p.status}
                      </td>
                      <td className="mono">{p.localAddr ?? '-'}</td>
                      <td className="mono">{p.remoteAddr ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Userspace WireGuard only: it is the one engine whose network stack
          runs in this process, so it is the one that can be probed without
          leaving the tunnel and measuring a different route. The manager says
          so in words for every other kind; this card does not offer a button
          that can only refuse. */}
      {profile.spec.kind === 'wireguard' && status?.state === 'connected' && <VpnDiagnose id={profile.id} />}

      {/* Offered whether or not it is up, which is the difference that matters:
          the question "can this machine reach the server" is the one somebody
          has when the profile will NOT connect, and a button that only appears
          once it has connected would never be there when it was wanted. The
          target fields are hidden because that probe may only be pointed at the
          addresses already on the profile. */}
      {profile.spec.kind === 'openvpn' && <VpnDiagnose id={profile.id} showTarget={false} />}
    </div>
  )
}

/**
 * "Authorise this node", with the link itself in reach.
 *
 * Both halves are here on purpose. The button covers the ordinary case, and
 * Copy covers the one that made this worth building: the browser that has to
 * complete the login is not always the one on this machine — a headless box, a
 * VM, a machine being set up over a remote session — and for those the link has
 * to be movable. It was previously neither clickable nor selectable.
 */
function AuthoriseNode({ url }: { url: string }): React.JSX.Element {
  const t = useT()
  const [copied, setCopied] = useState(false)

  const copy = (): void => {
    window.pmfOps?.clipboard?.write(url)
    setCopied(true)
    // Long enough to read, short enough that the button is not stuck saying
    // "Copied" over a link somebody has since changed their mind about.
    setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className="vpn-authorise">
      <div className="vpn-authorise-say">
        <AlertTriangle size={13} />
        <span>
          {t('vpn.status.authoriseNote')}
        </span>
      </div>
      {/* Selectable, and on one line that scrolls rather than wrapping: a URL
          broken across two lines is one nobody can copy by hand either. */}
      <code className="vpn-authorise-url mono selectable">{url}</code>
      <div className="vpn-authorise-actions">
        <button
          className="btn primary sm"
          onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
        >
          <ExternalLink size={13} /> {t('vpn.status.authorise')}
        </button>
        <button className="btn ghost sm" onClick={copy}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? t('common.copied') : t('vpn.status.copyLink')}
        </button>
      </div>
    </div>
  )
}
