import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', getVersion: () => '0.0.0' } }))

import {
  CHECK_MARK,
  aggregateStatus,
  buildLogCheckCommand,
  checkPattern,
  commandCheckSafety,
  compareNumber,
  describeAlertCheck,
  evaluateCommandResult,
  evaluateLines,
  firstNumber,
  metricBreached,
  metricValue,
  migrateAlertChecksFile,
  nextHostState,
  parseLogCheckOutput,
  resolveCheckTargets,
  sanitiseAlertCheck,
  validateSpec,
  type AlertCheckSpec,
  type HostCheckState,
  type TargetInventory
} from '../src/shared/alertChecks'
import { AlertCheckEngine, type AlertCheckDeps } from '../src/main/services/alertChecks'

const INV: TargetInventory = {
  servers: [
    { id: 'w1', name: 'web-1', workspaceId: 'ws', tags: ['web', 'production'], folderId: 'f-prod' },
    { id: 'w2', name: 'web-2', workspaceId: 'ws', tags: ['web'], folderId: 'f-eu' },
    { id: 'db', name: 'db-1', workspaceId: 'ws', tags: ['Database'], folderId: null },
    { id: 'other', name: 'elsewhere', workspaceId: 'ws2', tags: ['web'], folderId: 'f-prod' }
  ],
  groups: [
    { id: 'g-web', workspaceId: 'ws', name: 'Web', serverIds: ['w1', 'w2', 'other'] },
    { id: 'g-x', workspaceId: 'ws2', name: 'X', serverIds: ['other'] }
  ],
  folders: [
    { id: 'f-prod', workspaceId: 'ws', name: 'Prod', parentId: null },
    { id: 'f-eu', workspaceId: 'ws', name: 'EU', parentId: 'f-prod' }
  ]
}

describe('matching log lines', () => {
  it('matches plain text case-insensitively unless asked', () => {
    const lines = ['GET / 200', 'upstream ERROR timed out', 'error: disk']
    expect(evaluateLines(lines, { mode: 'text', pattern: 'error', caseSensitive: false }, 1).count).toBe(2)
    expect(evaluateLines(lines, { mode: 'text', pattern: 'error', caseSensitive: true }, 1).count).toBe(1)
  })

  it('matches a regex, and fires only at the threshold', () => {
    const lines = ['"GET /a" 200', '"GET /b" 502', '"GET /c" 503', '"GET /d" 404']
    const m = { mode: 'regex' as const, pattern: '" 5\\d\\d', caseSensitive: false }
    expect(evaluateLines(lines, m, 1)).toMatchObject({ firing: true, count: 2 })
    expect(evaluateLines(lines, m, 3)).toMatchObject({ firing: false, count: 2 })
    expect(evaluateLines(lines, m, 1).sample).toEqual(['"GET /b" 502', '"GET /c" 503'])
  })

  it('refuses a pattern that is not a regex, or one that can run forever', () => {
    expect(checkPattern({ mode: 'regex', pattern: '([a-z]', caseSensitive: false }).ok).toBe(false)
    expect(checkPattern({ mode: 'regex', pattern: '(a+)+$', caseSensitive: false }).ok).toBe(false)
    expect(checkPattern({ mode: 'regex', pattern: '(.*)*x', caseSensitive: false }).ok).toBe(false)
    expect(checkPattern({ mode: 'regex', pattern: 'HTTP/1\\.1" 5\\d\\d', caseSensitive: false }).ok).toBe(true)
    expect(checkPattern({ mode: 'text', pattern: '', caseSensitive: false }).ok).toBe(false)
  })
})

describe('command checks', () => {
  const run = (code: number | null, stdout = '', stderr = '', ok = code !== null) => ({ ok, code, stdout, stderr })

  it('fires on a non-zero exit, and says what the command said', () => {
    expect(evaluateCommandResult(run(0, 'fine'), { kind: 'exit-nonzero' }).state).toBe('ok')
    const v = evaluateCommandResult(run(2, '', 'nginx: [emerg] bad config'), { kind: 'exit-nonzero' })
    expect(v).toMatchObject({ state: 'firing', detail: 'exited 2: nginx: [emerg] bad config' })
  })

  it('treats a command that did not run as an error, not a firing', () => {
    expect(evaluateCommandResult({ ok: false, code: null, stdout: '', stderr: '', error: 'timed out' }, { kind: 'exit-nonzero' }))
      .toEqual({ state: 'error', detail: 'timed out' })
  })

  it('fires when output matches, or when expected output is missing', () => {
    const match = { mode: 'regex' as const, pattern: 'syntax is ok', caseSensitive: false }
    expect(evaluateCommandResult(run(0, 'the configuration file syntax is ok'), { kind: 'output-matches', match }).state).toBe('firing')
    expect(evaluateCommandResult(run(0, 'the configuration file syntax is ok'), { kind: 'output-missing', match }).state).toBe('ok')
    expect(evaluateCommandResult(run(1, 'emerg'), { kind: 'output-missing', match }).state).toBe('firing')
  })

  it('compares the first number printed', () => {
    expect(firstNumber('  97%  /')).toBe(97)
    expect(firstNumber('queue depth: -3.5 items')).toBe(-3.5)
    expect(firstNumber('nothing here')).toBeNull()
    expect(evaluateCommandResult(run(0, '1234\n'), { kind: 'number', op: '>', value: 1000 }).state).toBe('firing')
    expect(evaluateCommandResult(run(0, '12\n'), { kind: 'number', op: '>', value: 1000 }).state).toBe('ok')
    expect(evaluateCommandResult(run(0, 'n/a'), { kind: 'number', op: '>', value: 1 }).state).toBe('error')
    for (const [a, op, b, want] of [
      [1, '>=', 1, true],
      [1, '<', 1, false],
      [2, '<=', 3, true],
      [2, '==', 2, true],
      [2, '!=', 2, false]
    ] as const) {
      expect(compareNumber(a, op, b)).toBe(want)
    }
  })

  it('goes through the command classifier: destructive refused, elevated confirmed', () => {
    expect(commandCheckSafety('df -h /').allowed).toBe(true)
    expect(commandCheckSafety('df -h /').needsConfirm).toBe(false)
    const rm = commandCheckSafety('rm -rf /var/log/nginx')
    expect(rm.allowed).toBe(false)
    expect(rm.risk).toBe('destructive')
    const sudo = commandCheckSafety('sudo -n cat /var/log/secure')
    expect(sudo).toMatchObject({ allowed: true, risk: 'elevated', needsConfirm: true })
    expect(commandCheckSafety('echo a\nreboot').allowed).toBe(false)
    expect(validateSpec({ type: 'command', command: 'reboot', condition: { kind: 'exit-nonzero' }, timeoutSec: 10 }).ok).toBe(false)
  })
})

describe('metrics', () => {
  it('reads the value a rule is about, and a missing reading is neither', () => {
    const host = { cpu: 91, memPct: 40, diskPct: null, inodePct: 3, load1: 6, cores: 4 }
    expect(metricValue('cpu', host)).toBe(91)
    expect(metricValue('load', host)).toBe(1.5)
    expect(metricBreached(metricValue('disk', host), { op: 'above', value: 80 })).toBeNull()
    expect(metricBreached(91, { op: 'above', value: 90 })).toBe(true)
    expect(metricBreached(5, { op: 'below', value: 10 })).toBe(true)
  })

  it('waits for consecutive breaches before firing, and resolves on the next good reading', () => {
    const spec: AlertCheckSpec = { type: 'metric', metric: 'cpu', op: 'above', value: 90, forChecks: 2 }
    let s: HostCheckState = { serverId: 'w1', serverName: 'web-1', status: 'pending' }
    let r = nextHostState(s, { state: 'firing', detail: 'CPU 95%' }, spec, 1)
    expect(r.state.status).toBe('ok')
    expect(r.event).toBeNull()
    s = r.state
    r = nextHostState(s, { state: 'firing', detail: 'CPU 96%' }, spec, 2)
    expect(r).toMatchObject({ event: 'raised', state: { status: 'firing', since: 2, lastFiredAt: 2 } })
    s = r.state
    r = nextHostState(s, { state: 'firing', detail: 'CPU 97%' }, spec, 3)
    expect(r.event).toBeNull()
    expect(r.state.since).toBe(2)
    s = r.state
    r = nextHostState(s, { state: 'ok', detail: 'CPU 20%' }, spec, 4)
    expect(r).toMatchObject({ event: 'resolved', state: { status: 'ok', lastFiredAt: 2 } })
  })

  it('never notifies an error, and an error does not clear a firing', () => {
    const spec: AlertCheckSpec = { type: 'metric', metric: 'cpu', op: 'above', value: 90, forChecks: 1 }
    const r = nextHostState({ serverId: 'a', serverName: 'a', status: 'firing', since: 1 }, { state: 'error', detail: 'unreachable' }, spec, 5)
    expect(r.event).toBeNull()
    expect(r.state.status).toBe('error')
  })
})

describe('targets', () => {
  it('resolves servers, groups, tags, folders and the whole workspace, never another workspace', () => {
    expect(resolveCheckTargets({ kind: 'all' }, 'ws', INV)).toEqual(['w1', 'w2', 'db'])
    expect(resolveCheckTargets({ kind: 'servers', serverIds: ['w2', 'other'] }, 'ws', INV)).toEqual(['w2'])
    expect(resolveCheckTargets({ kind: 'group', groupId: 'g-web' }, 'ws', INV)).toEqual(['w1', 'w2'])
    expect(resolveCheckTargets({ kind: 'group', groupId: 'g-x' }, 'ws', INV)).toEqual([])
    expect(resolveCheckTargets({ kind: 'tag', tag: 'web' }, 'ws', INV)).toEqual(['w1', 'w2'])
    expect(resolveCheckTargets({ kind: 'tag', tag: 'database' }, 'ws', INV)).toEqual(['db'])
    // A folder includes its subfolders, as the connection tree shows it.
    expect(resolveCheckTargets({ kind: 'folder', folderId: 'f-prod' }, 'ws', INV)).toEqual(['w1', 'w2'])
    expect(resolveCheckTargets({ kind: 'folder', folderId: 'f-eu' }, 'ws', INV)).toEqual(['w2'])
  })

  it('says the whole rule in one sentence', () => {
    const s = describeAlertCheck(
      {
        workspaceId: 'ws',
        target: { kind: 'servers', serverIds: ['w1', 'w2'] },
        spec: {
          type: 'log',
          source: 'file',
          target: '/var/log/nginx/error.log',
          match: { mode: 'regex', pattern: '5\\d\\d', caseSensitive: true },
          minMatches: 1
        }
      },
      INV
    )
    expect(s).toBe('Alert when /var/log/nginx/error.log on web-1, web-2 gets a line matching /5\\d\\d/.')
    expect(
      describeAlertCheck(
        { workspaceId: 'ws', target: { kind: 'tag', tag: 'web' }, spec: { type: 'metric', metric: 'cpu', op: 'above', value: 90, forChecks: 2 } },
        INV
      )
    ).toBe('Alert when CPU is at or above 90% for 2 checks in a row on servers tagged web.')
  })
})

describe('log commands', () => {
  const spec = {
    type: 'log' as const,
    source: 'file' as const,
    target: '/var/log/nginx/error.log',
    match: { mode: 'text' as const, pattern: 'x', caseSensitive: false },
    minMatches: 1
  }

  it('refuses a path that could break out of the command', () => {
    expect(() => buildLogCheckCommand({ ...spec, target: '/var/log/a b' }, null)).toThrow()
    expect(() => buildLogCheckCommand({ ...spec, target: "/var/log/x';reboot;'" }, null)).toThrow()
    expect(() => buildLogCheckCommand({ ...spec, target: 'relative.log' }, null)).toThrow()
  })

  it('reads from the stored offset, and only records the end on the first look', () => {
    expect(buildLogCheckCommand(spec, null)).toContain('O=-1')
    expect(buildLogCheckCommand(spec, '1200')).toContain('O=1200')
    expect(buildLogCheckCommand(spec, '12; reboot')).toContain('O=-1')
    const unit = buildLogCheckCommand({ ...spec, source: 'unit', target: 'nginx.service' }, 's=abc;i=1')
    expect(unit).toContain("--after-cursor='s=abc;i=1'")
    expect(buildLogCheckCommand({ ...spec, source: 'unit', target: 'nginx.service' }, "x' ; reboot")).not.toContain('reboot')
  })

  it('parses its own markers and never reads a log line as one', () => {
    const out = parseLogCheckOutput('file', `${CHECK_MARK}size=4096\nline one\nsize=1\n`)
    expect(out).toEqual({ cursor: '4096', lines: ['line one', 'size=1'] })
    expect(parseLogCheckOutput('file', `${CHECK_MARK}missing\n`).problem).toBe('missing')
    expect(parseLogCheckOutput('unit', 'a\nb\n-- cursor: s=1;i=2\n')).toEqual({ cursor: 's=1;i=2', lines: ['a', 'b'] })
  })
})

describe('the stored file', () => {
  const rule = {
    id: 'r1',
    workspaceId: 'ws',
    name: 'Errors',
    enabled: true,
    target: { kind: 'all' },
    spec: { type: 'log', source: 'file', target: '/var/log/syslog', match: { mode: 'text', pattern: 'oom', caseSensitive: false }, minMatches: 1 },
    intervalSec: 300,
    createdAt: 1,
    updatedAt: 1,
    author: { kind: 'user' }
  }

  it('reads the current shape and the early bare-array shape alike', () => {
    expect(migrateAlertChecksFile({ v: 1, checks: [rule], state: {}, events: [] }).checks).toHaveLength(1)
    const legacy = migrateAlertChecksFile([rule, { nonsense: true }])
    expect(legacy.checks.map((c) => c.id)).toEqual(['r1'])
    expect(legacy.v).toBe(1)
  })

  it('does not guess at a file from a newer build', () => {
    const f = migrateAlertChecksFile({ v: 99, checks: [rule] })
    expect(f.checks).toEqual([])
    expect(f.foreign).toBe(true)
  })

  it('switches off a rule whose command became destructive, and keeps an agent command rule under review', () => {
    const bad = sanitiseAlertCheck({ ...rule, spec: { type: 'command', command: 'rm -rf /tmp/x', condition: { kind: 'exit-nonzero' } } })
    expect(bad?.enabled).toBe(false)
    const agent = sanitiseAlertCheck({
      ...rule,
      author: { kind: 'agent', name: 'Claude' },
      spec: { type: 'command', command: 'df -h', condition: { kind: 'exit-nonzero' } }
    })
    expect(agent?.needsReview).toBe(true)
  })

  it('drops state for rules that no longer exist and bad events', () => {
    const f = migrateAlertChecksFile({
      v: 1,
      checks: [rule],
      state: { r1: [{ serverId: 'w1', status: 'firing' }, { nope: 1 }], gone: [{ serverId: 'x' }] },
      events: [{ at: 1, checkId: 'r1', serverId: 'w1', event: 'raised' }, { at: 'x' }]
    })
    expect(Object.keys(f.state)).toEqual(['r1'])
    expect(f.state.r1).toHaveLength(1)
    expect(f.events).toHaveLength(1)
  })

  it('aggregates status worst-first', () => {
    const h = (status: HostCheckState['status']): HostCheckState => ({ serverId: status, serverName: '', status })
    expect(aggregateStatus({ enabled: false, needsReview: false }, [h('firing')])).toBe('paused')
    expect(aggregateStatus({ enabled: false, needsReview: true }, [])).toBe('review')
    expect(aggregateStatus({ enabled: true, needsReview: false }, [h('ok'), h('firing')])).toBe('firing')
    expect(aggregateStatus({ enabled: true, needsReview: false }, [h('ok'), h('error')])).toBe('error')
    expect(aggregateStatus({ enabled: true, needsReview: false }, [h('ok')])).toBe('ok')
    expect(aggregateStatus({ enabled: true, needsReview: false }, [])).toBe('pending')
  })
})

describe('the engine', () => {
  function makeEngine(over: Partial<AlertCheckDeps> = {}) {
    let file: unknown = null
    let t = 1_000_000
    const notified: string[] = []
    const execs: string[] = []
    const deps: AlertCheckDeps = {
      now: () => t,
      read: () => file,
      write: (f) => {
        file = JSON.parse(JSON.stringify(f))
      },
      newId: (() => {
        let n = 0
        return () => `id${++n}`
      })(),
      inventory: () => INV,
      exec: async (serverId, command) => {
        execs.push(`${serverId}:${command}`)
        return { ok: true, code: 0, stdout: '', stderr: '' }
      },
      metrics: async () => ({ cpu: 95, memPct: 10, diskPct: 50, inodePct: 1, load1: 1, cores: 2 }) as never,
      notify: (c, e) => notified.push(`${e.event}:${c.name}:${e.serverName}`),
      changed: () => undefined,
      ...over
    }
    return {
      engine: new AlertCheckEngine(deps),
      notified,
      execs,
      advance: (ms: number) => (t += ms),
      file: () => file
    }
  }

  it('creates, runs, fires once, persists and resolves', async () => {
    let cpu = 95
    const { engine, notified, advance, file } = makeEngine({
      metrics: async () => ({ cpu, memPct: 10, diskPct: 50, inodePct: 1, load1: 1, cores: 2 }) as never
    })
    const r = engine.create({
      workspaceId: 'ws',
      target: { kind: 'group', groupId: 'g-web' },
      spec: { type: 'metric', metric: 'cpu', op: 'above', value: 90, forChecks: 1 },
      intervalSec: 60
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.check.name).toBe('CPU ≥ 90%')
    await engine.runDue()
    expect(engine.get(r.check.id)?.status).toBe('firing')
    expect(notified).toEqual(['raised:CPU ≥ 90%:web-1', 'raised:CPU ≥ 90%:web-2'])
    // Not due again until the interval passes.
    await engine.runDue()
    expect(notified).toHaveLength(2)
    cpu = 10
    advance(60_000)
    await engine.runDue()
    expect(engine.get(r.check.id)?.status).toBe('ok')
    expect(notified.slice(2)).toEqual(['resolved:CPU ≥ 90%:web-1', 'resolved:CPU ≥ 90%:web-2'])
    expect(engine.history(10).map((e) => e.event)).toEqual(['resolved', 'resolved', 'raised', 'raised'])
    expect((file() as { checks: unknown[] }).checks).toHaveLength(1)
  })

  it('a log rule only reads lines written after it started', async () => {
    let out = `${CHECK_MARK}size=100\nold error\n`
    const { engine, notified } = makeEngine({
      exec: async () => ({ ok: true, code: 0, stdout: out, stderr: '' })
    })
    const r = engine.create({
      workspaceId: 'ws',
      target: { kind: 'servers', serverIds: ['db'] },
      spec: { type: 'log', source: 'file', target: '/var/log/app.log', match: { mode: 'text', pattern: 'error', caseSensitive: false }, minMatches: 1 }
    })
    if (!r.ok) throw new Error(r.error)
    await engine.runCheck(r.check.id)
    expect(notified).toEqual([])
    expect(engine.get(r.check.id)?.hosts[0]).toMatchObject({ status: 'ok', cursor: '100' })
    out = `${CHECK_MARK}size=180\nnew ERROR: boom\n`
    await engine.runCheck(r.check.id)
    expect(notified).toEqual(['raised:app.log: error:db-1'])
    expect(engine.get(r.check.id)?.hosts[0]).toMatchObject({ status: 'firing', cursor: '180', sample: ['new ERROR: boom'] })
  })

  it('an agent may propose a command rule but not arm it; a person turning it on does', async () => {
    const { engine, execs } = makeEngine()
    const r = engine.create(
      {
        workspaceId: 'ws',
        target: { kind: 'all' },
        spec: { type: 'command', command: 'systemctl is-active nginx', condition: { kind: 'exit-nonzero' }, timeoutSec: 10 }
      },
      { kind: 'agent', name: 'Claude' }
    )
    if (!r.ok) throw new Error(r.error)
    expect(r.check).toMatchObject({ enabled: false, needsReview: true, status: 'review' })
    await engine.runDue()
    expect(execs).toEqual([])
    expect(engine.setEnabled(r.check.id, true, { kind: 'agent', name: 'Claude' }).ok).toBe(false)
    expect(engine.setEnabled(r.check.id, true).ok).toBe(true)
    expect(engine.get(r.check.id)?.needsReview).toBe(false)
    await engine.runDue()
    expect(execs).toHaveLength(3)
    // An agent editing the command puts it back in front of a person.
    engine.update(
      r.check.id,
      { spec: { type: 'command', command: 'systemctl is-active caddy', condition: { kind: 'exit-nonzero' }, timeoutSec: 10 } },
      { kind: 'agent', name: 'Claude' }
    )
    expect(engine.get(r.check.id)).toMatchObject({ enabled: false, needsReview: true })
  })

  it('holds every agent-written rule for a person, not only command rules', async () => {
    // A metric rule reads nothing new, but it still runs on its own after the
    // session that wrote it is gone, which is the standing authorisation only
    // a person may give.
    const { engine, notified } = makeEngine()
    const agent = { kind: 'agent', name: 'Claude' } as const
    const r = engine.create(
      { workspaceId: 'ws', target: { kind: 'all' }, spec: { type: 'metric', metric: 'cpu', op: 'above', value: 90, forChecks: 1 } },
      agent
    )
    if (!r.ok) throw new Error(r.error)
    expect(r.check).toMatchObject({ enabled: false, needsReview: true, status: 'review' })
    await engine.runDue()
    expect(notified).toEqual([])
    expect(engine.setEnabled(r.check.id, true, agent).ok).toBe(false)
    expect(engine.setEnabled(r.check.id, true).ok).toBe(true)
    // A rename is not a new authorisation...
    engine.update(r.check.id, { name: 'Hot CPU' }, agent)
    expect(engine.get(r.check.id)).toMatchObject({ enabled: true, needsReview: false, name: 'Hot CPU' })
    // ...but widening where it runs, or changing how often, is.
    engine.update(r.check.id, { target: { kind: 'servers', serverIds: ['db'] } }, agent)
    expect(engine.get(r.check.id)).toMatchObject({ enabled: false, needsReview: true })
    engine.setEnabled(r.check.id, true)
    engine.update(r.check.id, { intervalSec: 60 }, agent)
    expect(engine.get(r.check.id)).toMatchObject({ enabled: false, needsReview: true })
    // Pausing is always allowed: it only takes power away.
    engine.setEnabled(r.check.id, true)
    expect(engine.setEnabled(r.check.id, false, agent).ok).toBe(true)
  })

  it('refuses a destructive command and asks a person to confirm an elevated one', () => {
    const { engine } = makeEngine()
    const base = { workspaceId: 'ws', target: { kind: 'all' as const } }
    const rm = engine.create({ ...base, spec: { type: 'command', command: 'rm -rf /var/tmp/x', condition: { kind: 'exit-nonzero' }, timeoutSec: 10 } })
    expect(rm.ok).toBe(false)
    const sudo = { type: 'command' as const, command: 'sudo -n test -r /etc/shadow', condition: { kind: 'exit-nonzero' as const }, timeoutSec: 10 }
    expect(engine.create({ ...base, spec: sudo }).ok).toBe(false)
    expect(engine.create({ ...base, spec: sudo, confirmedElevated: true }).ok).toBe(true)
  })

  it('tests a draft without recording anything', async () => {
    const { engine, notified } = makeEngine({
      exec: async () => ({ ok: true, code: 0, stdout: 'a\nupstream 502\nb 503\n', stderr: '' })
    })
    const t = await engine.test({
      workspaceId: 'ws',
      target: { kind: 'tag', tag: 'web' },
      spec: { type: 'log', source: 'file', target: '/var/log/nginx/error.log', match: { mode: 'regex', pattern: '5\\d\\d', caseSensitive: false }, minMatches: 1 }
    })
    expect(t.ok).toBe(true)
    expect(t.summary).toBe('Would fire on 2 of 2 servers.')
    expect(t.hosts[0]).toMatchObject({ serverName: 'web-1', state: 'firing', sample: ['upstream 502', 'b 503'] })
    expect(notified).toEqual([])
    expect(engine.list()).toEqual([])
  })

  it('pausing clears firing rows and stops checks', async () => {
    const { engine, notified } = makeEngine()
    const r = engine.create({
      workspaceId: 'ws',
      target: { kind: 'servers', serverIds: ['w1'] },
      spec: { type: 'metric', metric: 'cpu', op: 'above', value: 90, forChecks: 1 }
    })
    if (!r.ok) throw new Error(r.error)
    await engine.runDue()
    expect(engine.firing()).toHaveLength(1)
    engine.setEnabled(r.check.id, false)
    expect(engine.get(r.check.id)?.status).toBe('paused')
    expect(engine.firing()).toHaveLength(0)
    expect(engine.remove(r.check.id)).toBe(true)
    expect(notified).toHaveLength(1)
  })
})
