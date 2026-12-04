import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  IGNORE_EVERYWHERE,
  ignoreKey,
  isUnitIgnored,
  parseIgnoreKey,
  summariseFleetHealth
} from '../src/shared/hostHealth'
import type { HostMetrics } from '../src/shared/ssh'
import { parseHandoffRequest } from '../src/shared/agentHandoff'
import {
  cmdQuote,
  codexArgs,
  handoffPrompt,
  launcherScript,
  prepareHandoffLaunch,
  typedCommand
} from '../src/main/services/agentHandoff'

/**
 * Alerts a person can act on: ignore a failed unit (apache2 and logrotate were
 * the reported case), or hand the alert to Claude Code or Codex. The agent is
 * held by its PMF Ops session profile, Read only or Ask first, and by nothing
 * the prompt says.
 */

const host = (failed: string[]): HostMetrics =>
  ({
    services: failed.map((name) => ({ name, active: 'failed', sub: 'failed', description: '' })),
    listeners: [],
    listenerSource: 'ss',
    diskPct: 10,
    diskUsed: 1,
    diskTotal: 10
  }) as unknown as HostMetrics

describe('ignoring a failed unit', () => {
  const servers = [
    { id: 'a', name: 'web-1', status: 'online' as const },
    { id: 'b', name: 'web-2', status: 'online' as const }
  ]
  const hosts = { a: host(['apache2.service', 'logrotate.service']), b: host(['logrotate.service']) }

  it('counts everything with nothing ignored', () => {
    const h = summariseFleetHealth(servers, hosts)
    expect([h.failedUnits, h.failingHosts]).toEqual([3, 2])
  })

  it('drops a unit on one server, or on every server', () => {
    const one = summariseFleetHealth(servers, hosts, {}, [ignoreKey('a', 'apache2.service')])
    expect([one.failedUnits, one.failingHosts]).toEqual([2, 2])
    const all = summariseFleetHealth(servers, hosts, {}, [
      ignoreKey('a', 'apache2.service'),
      ignoreKey(IGNORE_EVERYWHERE, 'logrotate.service')
    ])
    expect([all.failedUnits, all.failingHosts, all.attention.length]).toEqual([0, 0, 0])
  })

  it('reads its keys back, and refuses malformed ones', () => {
    expect(parseIgnoreKey('a|x.service')).toEqual({ serverId: 'a', unit: 'x.service' })
    expect(parseIgnoreKey('nounit|')).toBeNull()
    expect(parseIgnoreKey('|x')).toBeNull()
    expect(isUnitIgnored(undefined, 'a', 'x')).toBe(false)
  })
})

describe('unit alerts', () => {
  const shown: string[] = []
  type Alerts = typeof import('../src/renderer/src/store/alerts')
  type AppStore = typeof import('../src/renderer/src/store/app')
  let alerts: Alerts
  let app: AppStore

  beforeAll(async () => {
    ;(globalThis as { window?: unknown }).window = {
      pmfOps: {
        getVersion: () => Promise.resolve('9.9.9'),
        notify: { show: (title: string) => void shown.push(title) },
        webhook: { notify: () => undefined },
        alerts: { record: () => Promise.resolve(true), history: () => Promise.resolve([]) }
      }
    }
    alerts = await import('../src/renderer/src/store/alerts')
    app = await import('../src/renderer/src/store/app')
  })

  beforeEach(() => {
    shown.length = 0
    alerts.clearUnitAlerts('s1')
  })

  it('stay quiet about an ignored unit, and still speak about the rest', () => {
    app.useApp.getState().setSettings({
      resourceAlertsEnabled: true,
      unitAlertMode: 'all',
      ignoredUnits: [ignoreKey('s1', 'logrotate.service')]
    })
    alerts.checkUnitAlerts('s1', 'web-1', ['logrotate.service'])
    expect(shown).toEqual([])
    alerts.checkUnitAlerts('s1', 'web-1', ['logrotate.service', 'apache2.service'])
    expect(shown).toHaveLength(1)
    expect(shown[0]).toContain('apache2')
  })

  it('by default speak only about watched services, so a server just added is not a wall of alerts', () => {
    app.useApp.getState().setSettings({
      resourceAlertsEnabled: true,
      unitAlertMode: undefined,
      ignoredUnits: [],
      watchedUnits: [ignoreKey('*', 'nginx.service')]
    })
    alerts.checkUnitAlerts('s1', 'web-1', ['logrotate.service', 'apache2.service'])
    expect(shown).toEqual([])
    alerts.checkUnitAlerts('s1', 'web-1', ['logrotate.service', 'apache2.service', 'nginx.service'])
    expect(shown).toHaveLength(1)
    expect(shown[0]).toContain('nginx')
  })
})

describe('a handoff request', () => {
  const ok = {
    agent: 'claude',
    mode: 'ask',
    workspaceId: 'ws1',
    shellKind: 'posix',
    brief: { server: 'web-1', workspace: 'Prod', summary: 'apache2 failed', units: ['apache2.service'] }
  }

  it('accepts Read only and Ask first', () => {
    expect(parseHandoffRequest(ok)?.mode).toBe('ask')
    expect(parseHandoffRequest({ ...ok, mode: 'readOnly' })?.mode).toBe('readOnly')
  })

  it('refuses every other profile, so the window cannot ask for more', () => {
    for (const mode of ['auto', 'bypass', 'custom', undefined, 'ASK']) {
      expect(parseHandoffRequest({ ...ok, mode }), String(mode)).toBeNull()
    }
    expect(parseHandoffRequest({ ...ok, agent: 'gemini' })).toBeNull()
    expect(parseHandoffRequest({ ...ok, shellKind: 'nushell' })).toBeNull()
  })
})

describe('the prompt', () => {
  it('names the alert and states the profile, with nothing a shell would interpret', () => {
    const p = handoffPrompt(
      { server: `web'1"; rm -rf /`, workspace: 'Prod $HOME', summary: 'apache2 `failed` %PATH%', units: ['apache2.service'] },
      'readOnly'
    )
    expect(p).toContain('web1 rm -rf /')
    expect(p).toContain('apache2.service')
    expect(p).toContain('Read only')
    expect(p).not.toMatch(/['"`$%;]/)
  })
})

describe('launching the agent', () => {
  const base = {
    prompt: 'diagnose it',
    token: 'secret-token-1234',
    port: 5177,
    bridgeCommand: '/opt/PMF Ops/pmf-ops',
    bridgeArgs: ['/opt/PMF Ops/out/cli/index.js', 'bridge', '--port', '5177'],
    platform: 'linux' as const
  }

  it('points Claude Code at this session only, with the token in a private file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-test-'))
    const launch = prepareHandoffLaunch({ ...base, agent: 'claude', shellKind: 'posix', dir })
    expect(launch.command).toBe(`sh '${join(dir, 'launch.sh')}'`)
    expect(launch.command).not.toContain(base.token)
    const script = readFileSync(join(dir, 'launch.sh'), 'utf8')
    expect(script).toContain(`'--strict-mcp-config' '--mcp-config' '${join(dir, 'mcp.json')}'`)
    expect(script).not.toContain(base.token)
    const config = JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8'))
    expect(config.mcpServers['pmf-ops'].headers.Authorization).toBe(`Bearer ${base.token}`)
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'mcp.json')).mode & 0o777).toBe(0o600)
    }
  })

  it('overrides Codex’s own PMF Ops entry, replacing its env and reading the token from a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-test-'))
    prepareHandoffLaunch({ ...base, agent: 'codex', shellKind: 'posix', dir })
    const script = readFileSync(join(dir, 'launch.sh'), 'utf8')
    expect(script).toContain(`'--sandbox' 'read-only'`)
    expect(script).toContain(`mcp_servers.pmf-ops.env={ ELECTRON_RUN_AS_NODE = "1" }`)
    expect(script).toContain(`"--token-file", "${join(dir, 'token')}"`)
    expect(script).not.toContain(base.token)
    expect(readFileSync(join(dir, 'token'), 'utf8')).toBe(base.token)
  })

  it('writes Windows paths with forward slashes into Codex’s TOML', () => {
    const args = codexArgs('p', 'C:\\Program Files\\PMF Ops\\PMF Ops.exe', ['C:\\x\\index.js'], 'C:\\t\\token', true)
    expect(args).toContain('mcp_servers.pmf-ops.command="C:/Program Files/PMF Ops/PMF Ops.exe"')
    expect(args).toContain('mcp_servers.pmf-ops.args=["C:/x/index.js", "--token-file", "C:/t/token"]')
  })

  it('types a line the shell runs as one command', () => {
    expect(typedCommand('powershell', "C:\\Temp\\it's\\launch.cmd")).toBe("& 'C:\\Temp\\it''s\\launch.cmd'")
    expect(typedCommand('cmd', 'C:\\Temp\\launch.cmd')).toBe('"C:\\Temp\\launch.cmd"')
    expect(typedCommand('gitbash', 'C:\\Temp\\launch.sh')).toBe("sh 'C:/Temp/launch.sh'")
    expect(cmdQuote('a"b%c\\')).toBe('"a\\"b%%c\\\\"')
    expect(launcherScript('claude', ['x y'], true)).toBe('@echo off\r\nclaude "x y"\r\n')
  })

  it('will not launch from WSL, where the Windows paths mean nothing', () => {
    expect(() => prepareHandoffLaunch({ ...base, agent: 'claude', shellKind: 'wsl', dir: tmpdir() })).toThrow(/WSL/)
  })
})

describe('the handoff token folder', () => {
  it('goes when its session ends, and only then', async () => {
    const { mkdirSync, existsSync } = await import('node:fs')
    const { cleanHandoffDirs, HANDOFF_DIR_PREFIX } = await import('../src/main/services/agentHandoff')
    const root = mkdtempSync(join(tmpdir(), 'handoff-root-'))
    const live = join(root, `${HANDOFF_DIR_PREFIX}sess-aa11-x1`)
    const dead = join(root, `${HANDOFF_DIR_PREFIX}sess-bb22-x2`)
    mkdirSync(live)
    mkdirSync(dead)
    expect(cleanHandoffDirs((sid) => sid === 'sess-aa11', undefined, root)).toBe(1)
    expect([existsSync(live), existsSync(dead)]).toEqual([true, false])
    expect(cleanHandoffDirs(() => true, 'sess-aa11', root)).toBe(1)
    expect(existsSync(live)).toBe(false)
  })
})
