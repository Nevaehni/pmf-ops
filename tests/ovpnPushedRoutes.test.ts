import { describe, it, expect, afterEach } from 'vitest'
import net from 'node:net'

import type { VpnStatus } from '../src/shared/vpn'
import { readVpnStartOptions } from '../src/shared/vpn'
import { OpenVpnManagement, parsePushLogLine } from '../src/main/services/vpn/openvpnManagement'
import { degradedReason, vpnHealth } from '../src/renderer/src/components/vpn/VpnStatusCard'
import { sameStatus } from '../src/main/services/vpn/statusBus'

// A full-tunnel server pushes `redirect-gateway def1` and no networks of its
// own. A profile that keeps its default route ignores that push, so the tunnel
// comes up and carries nothing — and it used to say "connected" in green while
// it did. These pin how that is noticed and what the user is told.

const GREETING = ">INFO:OpenVPN Management Interface Version 5 -- type 'help' for more info"

// Lines in the form openvpn 2.7 logs them at --verb 3, over `log on all`.
const pushReply = (...options: string[]): string =>
  `>LOG:1756000002,,PUSH: Received control message: 'PUSH_REPLY,${options.join(',')}'`
const removed = (option: string): string => `>LOG:1756000002,,Pushed option removed by filter: '${option}'`
const CONNECTING = '>STATE:1756000000,CONNECTING,,,,,,'
const RECONNECTING = '>STATE:1756000005,RECONNECTING,ping-restart,,,,,'
const CONNECTED = '>STATE:1756000004,CONNECTED,SUCCESS,172.27.240.108,203.0.113.1,443,,'

// What a full-tunnel gateway actually sends: its default route, and nothing
// to say which networks sit behind it.
const FULL_TUNNEL = [
  'redirect-gateway def1',
  'route-gateway 172.27.240.1',
  'topology subnet',
  'ping 10',
  'ifconfig 172.27.240.108 255.255.255.0'
]

describe('parsePushLogLine', () => {
  it('counts the routes in a push reply, skipping the ones that are a default route', () => {
    expect(
      parsePushLogLine(
        "PUSH: Received control message: 'PUSH_REPLY,route 10.0.0.0 255.0.0.0,route-ipv6 fd00::/8,route 0.0.0.0 128.0.0.0,route-gateway 10.8.0.1,dhcp-option DNS 10.0.0.53'"
      )
    ).toEqual({ type: 'reply', routes: 2 })
  })

  it('reads a reply with no routes as zero, not as nothing', () => {
    expect(parsePushLogLine(`PUSH: Received control message: 'PUSH_REPLY,${FULL_TUNNEL.join(',')}'`)).toEqual({
      type: 'reply',
      routes: 0
    })
  })

  it('notices the default route being ignored, in any of its spellings', () => {
    for (const o of ['redirect-gateway def1', 'redirect-gateway def1 bypass-dhcp', 'route 0.0.0.0 0.0.0.0']) {
      expect(parsePushLogLine(`Pushed option removed by filter: '${o}'`)).toEqual({ type: 'default-route-ignored' })
    }
  })

  it('ignores every other line', () => {
    expect(parsePushLogLine("Pushed option removed by filter: 'dhcp-option DNS 10.0.0.53'")).toBeNull()
    expect(parsePushLogLine("Pushed option rejected by filter: 'up /tmp/x'. Restarting.")).toBeNull()
    expect(parsePushLogLine('Initialization Sequence Completed')).toBeNull()
  })
})

// ------------------------------------------------------------------ harness

const open: { mgmt: OpenVpnManagement; peer: net.Socket }[] = []

afterEach(() => {
  for (const o of open.splice(0)) {
    o.peer.destroy()
    o.mgmt.close()
  }
})

/** The management channel on the Windows path, with a scripted peer standing in
 *  for openvpn. Returns every status patch it emits. */
async function scripted(lines: string[]): Promise<Partial<VpnStatus>[]> {
  const patches: Partial<VpnStatus>[] = []
  const mgmt = new OpenVpnManagement(
    {
      emit: (p) => patches.push(p),
      log: () => undefined,
      askUser: async () => null,
      credentials: () => ({})
    },
    { platform: 'win32' }
  )
  const endpoint = await mgmt.listen()
  const peer = net.connect(endpoint.port as number, '127.0.0.1')
  open.push({ mgmt, peer })
  await new Promise<void>((r) => peer.once('connect', () => r()))
  peer.write(`${[GREETING, ...lines].join('\n')}\n`)
  const connects = lines.filter((l) => l === CONNECTED).length
  const deadline = Date.now() + 4000
  while (patches.filter((p) => p.state === 'connected').length < connects) {
    if (Date.now() > deadline) throw new Error('timed out waiting for CONNECTED')
    await new Promise((r) => setTimeout(r, 10))
  }
  return patches
}

const connectedPatches = (patches: Partial<VpnStatus>[]): Partial<VpnStatus>[] =>
  patches.filter((p) => p.state === 'connected')

describe('OpenVpnManagement and an ignored default route', () => {
  it('reports a full-tunnel server whose default route was ignored as carrying nothing', async () => {
    const patches = await scripted([CONNECTING, pushReply(...FULL_TUNNEL), removed('redirect-gateway def1'), CONNECTED])
    expect(connectedPatches(patches)[0].fullTunnelIgnored).toEqual({ otherRoutes: 0 })
  })

  it('counts the networks a server lists besides its default route', async () => {
    const patches = await scripted([
      CONNECTING,
      pushReply('redirect-gateway def1', 'route 10.20.0.0 255.255.0.0', 'route 10.30.0.0 255.255.0.0'),
      removed('redirect-gateway def1'),
      CONNECTED
    ])
    expect(connectedPatches(patches)[0].fullTunnelIgnored).toEqual({ otherRoutes: 2 })
  })

  it('adds up a reply that arrived in parts', async () => {
    const patches = await scripted([
      CONNECTING,
      pushReply('redirect-gateway def1', 'route 10.20.0.0 255.255.0.0', 'push-continuation 2'),
      removed('redirect-gateway def1'),
      pushReply('route 10.30.0.0 255.255.0.0', 'push-continuation 1'),
      CONNECTED
    ])
    expect(connectedPatches(patches)[0].fullTunnelIgnored).toEqual({ otherRoutes: 2 })
  })

  it('says it cannot know the routes when openvpn did not log the reply', async () => {
    const patches = await scripted([CONNECTING, removed('redirect-gateway def1'), CONNECTED])
    expect(connectedPatches(patches)[0].fullTunnelIgnored).toEqual({ otherRoutes: null })
  })

  it('says nothing when the server did not ask for the default route', async () => {
    const patches = await scripted([CONNECTING, pushReply('route 10.20.0.0 255.255.0.0'), CONNECTED])
    const connected = connectedPatches(patches)[0]
    expect('fullTunnelIgnored' in connected).toBe(true)
    expect(connected.fullTunnelIgnored).toBeUndefined()
  })

  it('starts counting again on every reconnect', async () => {
    const patches = await scripted([
      CONNECTING,
      pushReply(...FULL_TUNNEL),
      removed('redirect-gateway def1'),
      CONNECTED,
      RECONNECTING,
      pushReply('route 10.20.0.0 255.255.0.0'),
      CONNECTED
    ])
    const [first, second] = connectedPatches(patches)
    expect(first.fullTunnelIgnored).toEqual({ otherRoutes: 0 })
    expect(second.fullTunnelIgnored).toBeUndefined()
  })
})

// ---------------------------------------------------------------- renderer

const status = (over: Partial<VpnStatus> = {}): VpnStatus => ({
  id: 'vpn-1',
  kind: 'openvpn',
  state: 'connected',
  restarts: 0,
  ...over
})

describe('what the VPN pane makes of it', () => {
  it('shows a tunnel that carries nothing as amber, and says how to fix it', () => {
    const s = status({ fullTunnelIgnored: { otherRoutes: 0 } })
    expect(vpnHealth(s)).toBe('degraded')
    expect(degradedReason('openvpn', s)).toMatch(/nothing goes through this VPN/)
    expect(degradedReason('openvpn', s)).toMatch(/Send all traffic through this VPN/)
  })

  it('keeps a tunnel that carries the networks the server listed green', () => {
    expect(vpnHealth(status({ fullTunnelIgnored: { otherRoutes: 3 } }))).toBe('ok')
    expect(vpnHealth(status({ fullTunnelIgnored: { otherRoutes: null } }))).toBe('ok')
    expect(vpnHealth(status())).toBe('ok')
  })

  it('is a change the status bus passes on', () => {
    expect(sameStatus(status(), status({ fullTunnelIgnored: { otherRoutes: 0 } }))).toBe(false)
    expect(
      sameStatus(status({ fullTunnelIgnored: { otherRoutes: 0 } }), status({ fullTunnelIgnored: { otherRoutes: 2 } }))
    ).toBe(false)
    expect(
      sameStatus(status({ fullTunnelIgnored: { otherRoutes: 2 } }), status({ fullTunnelIgnored: { otherRoutes: 2 } }))
    ).toBe(true)
  })
})

describe('readVpnStartOptions', () => {
  it('takes the one option a renderer may set, and only when it is exactly true', () => {
    expect(readVpnStartOptions({ fullTunnelOnce: true })).toEqual({ fullTunnelOnce: true })
    for (const v of [undefined, null, 'yes', 1, {}, { fullTunnelOnce: 'true' }, { fullTunnelOnce: 1 }]) {
      expect(readVpnStartOptions(v)).toEqual({})
    }
  })

  it('drops anything else it was handed', () => {
    expect(readVpnStartOptions({ fullTunnelOnce: true, binaryPath: '/tmp/evil' })).toEqual({ fullTunnelOnce: true })
  })
})
