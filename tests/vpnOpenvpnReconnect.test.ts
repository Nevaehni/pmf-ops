import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Reported from Windows: after stopping an OpenVPN profile and connecting it
 * again, the second start answered its first two management commands and
 * then said nothing at all until the connect deadline killed it.
 *
 * The OpenVPN Interactive Service starts openvpn for PMF Ops, and only after
 * openvpn has exited does it undo what that run set up (routes, DNS, the
 * firewall filter), then hang up on the client. PMF Ops waited for the
 * process to disappear and started the next run straight away, on the same
 * adapter, while the service was still cleaning up after the last one. These
 * pin the pieces of the fix: the next start waits for the service to hang up,
 * and openvpn's own log, which the service sends nowhere, is followed from a
 * file so a stall can say how far it got.
 *
 * And the install: "i dont like that i have the gui app that i dont use".
 * Install asks the OpenVPN installer for the engine, the Interactive Service
 * and the drivers only.
 */

const hoisted = vi.hoisted(() => ({
  calls: [] as string[][],
  /** Exit code per call, in order; the last one repeats. */
  codes: [0] as number[]
}))

vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (cmd: string, args: string[]) => {
      hoisted.calls.push([cmd, ...args])
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter
        stderr: EventEmitter
        kill: () => void
      }
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => undefined
      const i = hoisted.calls.length - 1
      const code = hoisted.codes[Math.min(i, hoisted.codes.length - 1)]
      setTimeout(() => child.emit('close', code), 0)
      return child
    }
  }
})
vi.mock('electron', () => ({ shell: { openPath: async () => '' }, app: { getPath: () => tmpdir() } }))
vi.mock('../src/main/services/vpn/binaries', () => ({
  forgetEngineSearch: () => undefined,
  otherVpnClients: async () => [],
  winProgramRoots: () => []
}))
vi.mock('../src/main/services/credentialResolver', () => ({
  isVaultLockedError: () => false,
  resolveVpnSecrets: async () => ({})
}))
vi.mock('../src/main/services/vpn/manager', () => ({ vpnProfile: () => undefined }))
vi.mock('../src/main/services/vpn/runDir', () => ({
  createRunDir: async () => tmpdir(),
  disposeRunDir: async () => undefined,
  writeSecretFile: async () => ''
}))

import { installOpenVpn, OPENVPN_MSI_FEATURES } from '../src/main/services/vpn/hostClients'
import { tailLog } from '../src/main/services/vpn/logTail'
import { stalledMessage } from '../src/main/services/vpn/drivers/openvpn'
import { serviceNotice, untilReleased } from '../src/main/services/vpn/elevation/win32'
import { ovpnArgs } from '../src/main/services/vpn/parsers/ovpn'
import { OpenVpnManagement } from '../src/main/services/vpn/openvpnManagement'
import type { OpenVpnSpec } from '../src/shared/vpn'

const waitFor = async (ok: () => boolean, ms = 3000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!ok()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('installing OpenVPN without its GUI', () => {
  const platform = process.platform
  beforeEach(() => {
    hoisted.calls.length = 0
    hoisted.codes = [0]
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })
  afterEach(() => Object.defineProperty(process, 'platform', { value: platform }))

  it('asks for the engine, the service and the drivers, and nothing else', async () => {
    expect(await installOpenVpn()).toEqual({ ok: true })
    const install = hoisted.calls.find((c) => c[1] === 'install')!
    const custom = install[install.indexOf('--custom') + 1]
    expect(custom).toBe('ADDLOCAL=OpenVPN,Drivers,Drivers.OvpnDco,Drivers.TAPWindows6')
    expect(OPENVPN_MSI_FEATURES.some((f) => /GUI/i.test(f))).toBe(false)
    // The silent-install flags winget adds itself stay: --custom adds to them.
    expect(install).not.toContain('--override')
  })

  it('falls back to the whole package on a winget too old for --custom', async () => {
    // --version, then the install it rejects, then the plain one.
    hoisted.codes = [0, 0x8a150002, 0]
    expect(await installOpenVpn()).toEqual({ ok: true })
    const installs = hoisted.calls.filter((c) => c[1] === 'install')
    expect(installs).toHaveLength(2)
    expect(installs[1]).not.toContain('--custom')
  })

  it('does not install twice when the installer itself failed', async () => {
    hoisted.codes = [0, 1603]
    const r = await installOpenVpn()
    expect(r.ok).toBe(false)
    expect(hoisted.calls.filter((c) => c[1] === 'install')).toHaveLength(1)
  })
})

describe('waiting for the Interactive Service', () => {
  it('waits until the service hangs up', async () => {
    let release!: () => void
    const released = new Promise<void>((r) => (release = r))
    let done = false
    void untilReleased(released, 5000).then(() => (done = true))
    await new Promise((r) => setTimeout(r, 30))
    expect(done).toBe(false)
    release()
    await waitFor(() => done)
  })

  it('does not wait forever on a service that never hangs up', async () => {
    const started = Date.now()
    await untilReleased(new Promise<void>(() => undefined), 40)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it("puts the service's later messages in words", () => {
    expect(serviceNotice({ error: 1, label: 'openvpn', message: 'OpenVPN exited with error: exit code = 1', pid: null })).toBe(
      'OpenVPN service: openvpn: OpenVPN exited with error: exit code = 1 (0x00000001)'
    )
    expect(serviceNotice({ error: 0x20000000, label: '', message: '', pid: null })).toBe(
      'OpenVPN service: no detail (0x20000000)'
    )
  })
})

describe("following openvpn's own log", () => {
  let dir: string
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'pmf-ops-logtail-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reads lines as they are written, including a file that appears late', async () => {
    const file = join(dir, 'openvpn.log')
    const lines: string[] = []
    const tail = tailLog(file, (l) => lines.push(l), 10)
    await new Promise((r) => setTimeout(r, 30))
    writeFileSync(file, '2026-12-05 21:35:15 OpenVPN 2.6.12 Windows\r\n')
    await waitFor(() => lines.length === 1)
    appendFileSync(file, '2026-12-05 21:35:15 TCP/UDP: Preserving recently used remote address\nhalf a li')
    await waitFor(() => lines.length === 2)
    expect(tail.lastLine()).toContain('Preserving')
    appendFileSync(file, 'ne\n')
    await waitFor(() => lines.length === 3)
    expect(lines[2]).toBe('half a line')
    await tail.stop()
  })

  it('hands over an unfinished last line when it stops', async () => {
    const file = join(dir, 'openvpn.log')
    writeFileSync(file, 'one\ntwo without a newline')
    const lines: string[] = []
    const tail = tailLog(file, (l) => lines.push(l), 10)
    await waitFor(() => lines.length === 1)
    await tail.stop()
    expect(lines).toEqual(['one', 'two without a newline'])
    expect(tail.lastLine()).toBe('two without a newline')
  })

  it('starts over when the file is rewritten', async () => {
    const file = join(dir, 'openvpn.log')
    writeFileSync(file, 'a long first run line\n')
    const lines: string[] = []
    const tail = tailLog(file, (l) => lines.push(l), 10)
    await waitFor(() => lines.length === 1)
    writeFileSync(file, 'new\n')
    await waitFor(() => lines.length === 2)
    expect(lines[1]).toBe('new')
    await tail.stop()
  })

  it('quotes the last line in the stall message, without its timestamp', () => {
    const m = stalledMessage(60, '2026-12-05 21:35:16 Opening utun (AF_UNIX): Permission denied')
    expect(m).toContain('in 60s')
    expect(m).toContain('"Opening utun (AF_UNIX): Permission denied"')
    expect(m).not.toContain('21:35:16')
    expect(stalledMessage(60, null)).not.toContain('"')
  })

  it('asks openvpn for the log file', () => {
    const spec: OpenVpnSpec = {
      kind: 'openvpn',
      configRef: { vaultEntryId: 'v1', field: 'configBody' },
      authMode: 'none',
      redirectGateway: false
    }
    const args = ovpnArgs(spec, {
      configPath: 'C:\\run\\p.ovpn',
      management: { kind: 'tcp', host: '127.0.0.1', port: 51234 },
      logFile: 'C:\\run\\openvpn.log'
    })
    expect(args[args.indexOf('--log') + 1]).toBe('C:\\run\\openvpn.log')
    const none = ovpnArgs(spec, { configPath: '/dev/stdin', management: { kind: 'unix', path: '/run/m.sock' } })
    expect(none).not.toContain('--log')
  })
})

describe('management log lines where the file already has them', () => {
  const open: { mgmt: OpenVpnManagement; peer: net.Socket }[] = []
  afterEach(() => {
    for (const o of open.splice(0)) {
      o.peer.destroy()
      o.mgmt.close()
    }
  })

  it('does not log >LOG lines twice, but still reads them', async () => {
    const logs: string[] = []
    const events: string[] = []
    const mgmt = new OpenVpnManagement(
      {
        emit: () => undefined,
        log: (l) => logs.push(l),
        askUser: async () => null,
        credentials: () => ({}),
        onEvent: (e) => events.push(e.type)
      },
      { platform: 'win32', echoLogLines: false }
    )
    const endpoint = await mgmt.listen()
    const peer = net.connect(endpoint.port as number, '127.0.0.1')
    open.push({ mgmt, peer })
    await new Promise<void>((r) => peer.once('connect', () => r()))
    peer.write(
      [
        ">INFO:OpenVPN Management Interface Version 5 -- type 'help' for more info",
        '>LOG:1756000002,,TCP/UDP: Preserving recently used remote address',
        '>STATE:1756000000,RESOLVE,,,,,,'
      ].join('\n') + '\n'
    )
    await waitFor(() => events.includes('state'))
    expect(events).toContain('log')
    expect(logs.some((l) => l.startsWith('>LOG:'))).toBe(false)
    expect(logs.some((l) => l.startsWith('>STATE:'))).toBe(true)
  })
})
