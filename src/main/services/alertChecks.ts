// The engine behind the alert rules a person writes in Monitoring > Alerts.
//
// Every decision is in src/shared/alertChecks.ts; this file owns the clock,
// the file and the connections, all injected so the tests can drive it without
// a timer or a server. Nothing here can change a server: metric rules read the
// sampler, log rules run a read command PMF Ops builds itself, and command
// rules run a command a person wrote and confirmed, which the classifier has
// already refused if it is destructive.
//
// NOT the automation engine (services/rules.ts). That one runs jobs when an
// alert fires and is kept away from agents entirely; this one only tells
// somebody, and its agent-facing half refuses to arm a command an agent wrote.

import type { HostMetrics } from '../../shared/ssh'
import {
  MAX_ALERT_CHECKS,
  MAX_STORED_EVENTS,
  INTERVAL_DEFAULT_SEC,
  INTERVAL_MAX_SEC,
  INTERVAL_MIN_SEC,
  LOG_PROBLEM_WORDS,
  aggregateStatus,
  buildLogCheckCommand,
  buildLogPreviewCommand,
  commandCheckSafety,
  describeAlertCheck,
  describeTarget,
  evaluateCommandResult,
  evaluateLines,
  metricBreached,
  metricValue,
  migrateAlertChecksFile,
  nextHostState,
  parseLogCheckOutput,
  resolveCheckTargets,
  sanitiseSpec,
  sanitiseTarget,
  suggestName,
  validateSpec,
  METRIC_WORDS,
  type AlertCheck,
  type AlertCheckAuthor,
  type AlertCheckDraft,
  type AlertCheckEvent,
  type AlertCheckHostResult,
  type AlertCheckPatch,
  type AlertCheckSaveResult,
  type AlertCheckSpec,
  type AlertCheckTestResult,
  type AlertCheckView,
  type AlertChecksFile,
  type CheckVerdict,
  type CommandRun,
  type HostCheckState,
  type TargetInventory
} from '../../shared/alertChecks'

export interface AlertCheckDeps {
  now(): number
  read(): unknown
  write(file: AlertChecksFile): void
  newId(): string
  inventory(): TargetInventory
  /** Run a command on a server over SSH, never prompting (nobody is there). */
  exec(serverId: string, command: string, timeoutMs: number): Promise<CommandRun>
  /** The latest metrics for a server: the sampler's when fresh, else a probe.
   *  An Error says why there is none. */
  metrics(serverId: string): Promise<HostMetrics | Error>
  /** Tell somebody: desktop notification and the webhook. */
  notify(check: AlertCheck, event: AlertCheckEvent): void
  /** State changed; the renderer re-reads. */
  changed(): void
}

/** How often the engine looks for rules that are due. */
export const TICK_MS = 15_000
/** Servers checked at once, across every rule. */
const CONCURRENCY = 4
/** "Test now" looks at no more servers than this. */
export const TEST_MAX_SERVERS = 20

export class AlertCheckEngine {
  private checks: AlertCheck[] = []
  private state = new Map<string, Map<string, HostCheckState>>()
  private events: AlertCheckEvent[] = []
  private lastRunAt = new Map<string, number>()
  private running = new Set<string>()
  private loaded = false
  /** A file from a newer build: read as empty, never written over. */
  private foreign = false
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking: Promise<void> | null = null

  constructor(private deps: AlertCheckDeps) {}

  // ------------------------------------------------------------ persistence

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    const file = migrateAlertChecksFile(this.deps.read())
    this.foreign = file.foreign
    this.checks = file.checks
    this.events = file.events
    this.state = new Map()
    for (const c of this.checks) {
      const hosts = new Map<string, HostCheckState>()
      for (const h of file.state[c.id] ?? []) hosts.set(h.serverId, h)
      this.state.set(c.id, hosts)
    }
  }

  private persist(): void {
    if (this.foreign) return
    const state: Record<string, HostCheckState[]> = {}
    for (const [id, hosts] of this.state) state[id] = [...hosts.values()]
    this.deps.write({ v: 1, checks: this.checks, state, events: this.events.slice(0, MAX_STORED_EVENTS) })
  }

  // ------------------------------------------------------------ reads

  private view(c: AlertCheck, inv: TargetInventory): AlertCheckView {
    const targets = resolveCheckTargets(c.target, c.workspaceId, inv)
    const all = this.state.get(c.id) ?? new Map<string, HostCheckState>()
    // Only the servers the target means NOW. A server that left the group
    // keeps no firing row on the rule.
    const hosts = targets.map((id) => {
      const name = inv.servers.find((s) => s.id === id)?.name ?? id
      const h = all.get(id)
      return h ? { ...h, serverName: name } : { serverId: id, serverName: name, status: 'pending' as const }
    })
    const lastCheckedAt = Math.max(0, ...hosts.map((h) => h.lastCheckedAt ?? 0)) || undefined
    const lastFiredAt = Math.max(0, ...[...all.values()].map((h) => h.lastFiredAt ?? 0)) || undefined
    const view: AlertCheckView = {
      ...c,
      status: aggregateStatus(c, hosts),
      hosts,
      summary: describeAlertCheck(c, inv),
      targetLabel: describeTarget(c.target, c.workspaceId, inv),
      targetCount: targets.length,
      ...(lastCheckedAt ? { lastCheckedAt } : {}),
      ...(lastFiredAt ? { lastFiredAt } : {})
    }
    if (c.spec.type === 'command') {
      const s = commandCheckSafety(c.spec.command)
      view.risk = { risk: s.risk, reasons: s.reasons }
    }
    return view
  }

  list(workspaceIds?: readonly string[]): AlertCheckView[] {
    this.load()
    const inv = this.deps.inventory()
    return this.checks
      .filter((c) => !workspaceIds || workspaceIds.includes(c.workspaceId))
      .map((c) => this.view(c, inv))
  }

  get(id: string): AlertCheckView | null {
    this.load()
    const c = this.checks.find((x) => x.id === id)
    return c ? this.view(c, this.deps.inventory()) : null
  }

  history(limit = 100, workspaceIds?: readonly string[]): AlertCheckEvent[] {
    this.load()
    const allowed = workspaceIds ? new Set(this.checks.filter((c) => workspaceIds.includes(c.workspaceId)).map((c) => c.id)) : null
    return this.events.filter((e) => !allowed || allowed.has(e.checkId)).slice(0, Math.max(1, Math.min(MAX_STORED_EVENTS, limit)))
  }

  // ------------------------------------------------------------ writes

  /** Shape, validity and safety of a draft, shared by create and update. */
  private checkDraft(
    workspaceId: string,
    target: unknown,
    spec: unknown,
    confirmedElevated: boolean | undefined,
    author: AlertCheckAuthor
  ): { ok: true; target: AlertCheck['target']; spec: AlertCheckSpec } | { ok: false; error: string } {
    const t = sanitiseTarget(target)
    if (!t) return { ok: false, error: 'Choose which servers to watch.' }
    const s = sanitiseSpec(spec)
    if (!s) return { ok: false, error: 'Choose what to watch for.' }
    const v = validateSpec(s)
    if (!v.ok) return v
    if (s.type === 'command' && author.kind === 'user') {
      const safety = commandCheckSafety(s.command)
      if (safety.needsConfirm && confirmedElevated !== true) {
        return { ok: false, error: `Confirm the command first: it ${safety.reasons.join(', ')}.` }
      }
    }
    const inv = this.deps.inventory()
    if (resolveCheckTargets(t, workspaceId, inv).length === 0 && t.kind === 'servers') {
      return { ok: false, error: 'None of those servers are in this workspace.' }
    }
    return { ok: true, target: t, spec: s }
  }

  create(draft: AlertCheckDraft, author: AlertCheckAuthor = { kind: 'user' }): AlertCheckSaveResult {
    this.load()
    if (this.checks.length >= MAX_ALERT_CHECKS) return { ok: false, error: `There is a limit of ${MAX_ALERT_CHECKS} alert rules.` }
    if (typeof draft?.workspaceId !== 'string' || draft.workspaceId === '') return { ok: false, error: 'No workspace.' }
    const d = this.checkDraft(draft.workspaceId, draft.target, draft.spec, draft.confirmedElevated, author)
    if (!d.ok) return d
    const now = this.deps.now()
    const interval = clampInterval(draft.intervalSec)
    // Anything an agent writes waits for a person. An alert rule runs on its
    // own, on a timer, long after the session that wrote it is gone, and
    // revoking every session leaves it exactly where it is. So the standing
    // authorisation has to be a person's, given in the app: the agent proposes,
    // the person presses Approve and start. (tests/jobsNotExposed.test.ts makes
    // the same argument about automation rules.)
    const needsReview = author.kind === 'agent'
    const check: AlertCheck = {
      id: this.deps.newId(),
      workspaceId: draft.workspaceId,
      name: (draft.name ?? '').trim().slice(0, 120) || suggestName(d.spec),
      enabled: !needsReview,
      target: d.target,
      spec: d.spec,
      intervalSec: interval,
      createdAt: now,
      updatedAt: now,
      author,
      needsReview
    }
    this.checks.push(check)
    this.state.set(check.id, new Map())
    this.persist()
    this.deps.changed()
    // First look soon, not one interval from now: a rule that says nothing
    // for an hour after it is written looks broken.
    this.lastRunAt.set(check.id, 0)
    return { ok: true, check: this.view(check, this.deps.inventory()) }
  }

  update(id: string, patch: AlertCheckPatch, author: AlertCheckAuthor = { kind: 'user' }): AlertCheckSaveResult {
    this.load()
    const c = this.checks.find((x) => x.id === id)
    if (!c) return { ok: false, error: 'That alert rule no longer exists.' }
    const d = this.checkDraft(c.workspaceId, patch.target ?? c.target, patch.spec ?? c.spec, patch.confirmedElevated, author)
    if (!d.ok) return d
    const specChanged = JSON.stringify(d.spec) !== JSON.stringify(c.spec)
    const targetChanged = JSON.stringify(d.target) !== JSON.stringify(c.target)
    const intervalChanged = patch.intervalSec !== undefined && clampInterval(patch.intervalSec) !== c.intervalSec
    c.name = patch.name !== undefined ? patch.name.trim().slice(0, 120) || suggestName(d.spec) : c.name
    c.target = d.target
    c.spec = d.spec
    if (patch.intervalSec !== undefined) c.intervalSec = clampInterval(patch.intervalSec)
    c.updatedAt = this.deps.now()
    c.author = author
    // An agent changing what a rule runs, where, or how often puts it back in
    // front of a person, whatever state it was in. A rename alone does not.
    if (author.kind === 'agent' && (specChanged || targetChanged || intervalChanged)) {
      c.needsReview = true
      c.enabled = false
    }
    // A changed condition starts from scratch: the old cursor and the old
    // verdict were about a different question.
    if (specChanged) this.state.set(c.id, new Map())
    this.lastRunAt.set(c.id, 0)
    this.persist()
    this.deps.changed()
    return { ok: true, check: this.view(c, this.deps.inventory()) }
  }

  /**
   * Pause or resume.
   *
   * An agent may pause anything and turn nothing on: starting a rule is the
   * standing authorisation, and that is a person's to give. Turning a rule on
   * as a person is also what clears `needsReview`: the person has now seen it.
   */
  setEnabled(id: string, enabled: boolean, by: AlertCheckAuthor = { kind: 'user' }): { ok: boolean; error?: string } {
    this.load()
    const c = this.checks.find((x) => x.id === id)
    if (!c) return { ok: false, error: 'That alert rule no longer exists.' }
    if (enabled && by.kind === 'agent') {
      return {
        ok: false,
        error:
          'An alert rule runs on its own schedule after this session ends, so only a person can turn one on, in Monitoring > Alerts > Alert rules.'
      }
    }
    if (enabled && !validateSpec(c.spec).ok) return { ok: false, error: 'This rule is not valid any more. Edit it first.' }
    c.enabled = enabled
    if (enabled && by.kind === 'user') c.needsReview = false
    c.updatedAt = this.deps.now()
    if (!enabled) {
      // Paused is not firing: a paused rule's red rows would sit in the inbox
      // with nothing to clear them.
      for (const h of this.state.get(c.id)?.values() ?? []) if (h.status === 'firing') h.status = 'pending'
    } else {
      this.lastRunAt.set(c.id, 0)
    }
    this.persist()
    this.deps.changed()
    return { ok: true }
  }

  remove(id: string): boolean {
    this.load()
    const before = this.checks.length
    this.checks = this.checks.filter((c) => c.id !== id)
    if (this.checks.length === before) return false
    this.state.delete(id)
    this.lastRunAt.delete(id)
    this.persist()
    this.deps.changed()
    return true
  }

  // ------------------------------------------------------------ running

  /** One server, one look. Never throws. */
  private async look(
    spec: AlertCheckSpec,
    serverId: string,
    cursor: string | null,
    mode: 'check' | 'test',
    allowSudo = true
  ): Promise<{ verdict: CheckVerdict; cursor?: string | null }> {
    try {
      if (spec.type === 'metric') {
        const m = await this.deps.metrics(serverId)
        if (m instanceof Error) return { verdict: { state: 'error', detail: m.message } }
        const value = metricValue(spec.metric, m)
        const b = metricBreached(value, spec)
        const unit = METRIC_WORDS[spec.metric].unit
        if (b === null) return { verdict: { state: 'error', detail: `${METRIC_WORDS[spec.metric].label} could not be measured` } }
        return { verdict: { state: b ? 'firing' : 'ok', detail: `${METRIC_WORDS[spec.metric].label} ${value}${unit}` } }
      }
      if (spec.type === 'log') {
        if (mode === 'test') {
          const run = await this.deps.exec(serverId, buildLogPreviewCommand(spec, 200, allowSudo), 20_000)
          if (!run.ok && run.code === null) return { verdict: { state: 'error', detail: run.error || 'could not read the log' } }
          const out = parseLogCheckOutput(spec.source, run.stdout)
          if (out.problem) return { verdict: { state: 'error', detail: LOG_PROBLEM_WORDS[out.problem] } }
          const v = evaluateLines(out.lines, spec.match, spec.minMatches)
          return {
            verdict: {
              state: v.firing ? 'firing' : 'ok',
              detail: `${v.count} matching line${v.count === 1 ? '' : 's'} in the last ${out.lines.length}`,
              sample: v.sample
            }
          }
        }
        const run = await this.deps.exec(serverId, buildLogCheckCommand(spec, cursor), 30_000)
        if (!run.ok && run.code === null) return { verdict: { state: 'error', detail: run.error || 'could not read the log' }, cursor }
        const out = parseLogCheckOutput(spec.source, run.stdout)
        if (out.problem) return { verdict: { state: 'error', detail: LOG_PROBLEM_WORDS[out.problem] }, cursor: null }
        if (cursor === null) {
          // The first look only finds where the log ends. Lines already there
          // are history, not news.
          return { verdict: { state: 'ok', detail: 'watching for new lines' }, cursor: out.cursor }
        }
        const v = evaluateLines(out.lines, spec.match, spec.minMatches)
        return {
          verdict: {
            state: v.firing ? 'firing' : 'ok',
            detail: v.count === 0 ? `no new matching lines` : `${v.count} new matching line${v.count === 1 ? '' : 's'}: ${v.sample[0] ?? ''}`,
            sample: v.sample
          },
          cursor: out.cursor ?? cursor
        }
      }
      const run = await this.deps.exec(serverId, spec.command, spec.timeoutSec * 1000)
      return { verdict: evaluateCommandResult(run, spec.condition) }
    } catch (err) {
      return { verdict: { state: 'error', detail: (err as Error).message || 'the check failed' } }
    }
  }

  private async pool<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
    const queue = [...items]
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
        while (queue.length > 0) await fn(queue.shift() as T)
      })
    )
  }

  /** Run one rule on its servers now and record what it found. */
  async runCheck(id: string): Promise<void> {
    this.load()
    const c = this.checks.find((x) => x.id === id)
    if (!c || !c.enabled || c.needsReview || this.running.has(id)) return
    this.running.add(id)
    this.lastRunAt.set(id, this.deps.now())
    const spec = c.spec
    try {
      const inv = this.deps.inventory()
      const targets = resolveCheckTargets(c.target, c.workspaceId, inv)
      const hosts = this.state.get(id) ?? new Map<string, HostCheckState>()
      this.state.set(id, hosts)
      // Forget servers that left the target: their state is about a question
      // nobody is asking of them any more.
      for (const sid of [...hosts.keys()]) if (!targets.includes(sid)) hosts.delete(sid)
      await this.pool(targets, async (serverId) => {
        const name = inv.servers.find((s) => s.id === serverId)?.name ?? serverId
        const prev: HostCheckState = hosts.get(serverId) ?? { serverId, serverName: name, status: 'pending' }
        const { verdict, cursor } = await this.look(spec, serverId, prev.cursor ?? null, 'check')
        // The rule may have been paused, edited or deleted while this ran.
        const still = this.checks.find((x) => x.id === id)
        if (!still || !still.enabled || still.spec !== spec) return
        const at = this.deps.now()
        const { state, event } = nextHostState({ ...prev, serverName: name }, verdict, spec, at)
        if (cursor !== undefined) {
          if (cursor === null) delete state.cursor
          else state.cursor = cursor
        }
        hosts.set(serverId, state)
        if (event) {
          const ev: AlertCheckEvent = {
            at,
            checkId: c.id,
            checkName: c.name,
            serverId,
            serverName: name,
            event,
            detail: verdict.detail
          }
          this.events.unshift(ev)
          if (this.events.length > MAX_STORED_EVENTS) this.events.length = MAX_STORED_EVENTS
          this.deps.notify(c, ev)
        }
      })
    } finally {
      this.running.delete(id)
      this.persist()
      this.deps.changed()
    }
  }

  /** Every rule whose interval has passed. Returns when they have all run. */
  runDue(): Promise<void> {
    if (this.ticking) return this.ticking
    this.load()
    const now = this.deps.now()
    const due = this.checks.filter(
      (c) => c.enabled && !c.needsReview && now - (this.lastRunAt.get(c.id) ?? 0) >= c.intervalSec * 1000
    )
    this.ticking = Promise.all(due.map((c) => this.runCheck(c.id)))
      .then(() => undefined)
      .finally(() => {
        this.ticking = null
      })
    return this.ticking
  }

  /**
   * Run a rule, or a draft of one, once, and say what it would do. Changes
   * nothing: no state, no cursor, no notification. A log rule is tested
   * against the log's last lines, because "new since the last check" has no
   * meaning for a rule that has never checked.
   */
  async test(
    draftOrId: AlertCheckDraft | string,
    /** For an AI agent's test: only the servers its session was approved for,
     *  and a log read that never escalates. */
    opts: { onlyServerIds?: readonly string[]; allowSudo?: boolean } = {}
  ): Promise<AlertCheckTestResult> {
    this.load()
    let workspaceId: string
    let target: unknown
    let spec: unknown
    if (typeof draftOrId === 'string') {
      const c = this.checks.find((x) => x.id === draftOrId)
      if (!c) return { ok: false, error: 'That alert rule no longer exists.', hosts: [] }
      workspaceId = c.workspaceId
      target = c.target
      spec = c.spec
    } else {
      workspaceId = draftOrId.workspaceId
      target = draftOrId.target
      spec = draftOrId.spec
    }
    const t = sanitiseTarget(target)
    const s = sanitiseSpec(spec)
    if (!t) return { ok: false, error: 'Choose which servers to watch.', hosts: [] }
    if (!s) return { ok: false, error: 'Choose what to watch for.', hosts: [] }
    const v = validateSpec(s)
    if (!v.ok) return { ok: false, error: v.error, hosts: [] }
    const inv = this.deps.inventory()
    const only = opts.onlyServerIds ? new Set(opts.onlyServerIds) : null
    const targets = resolveCheckTargets(t, workspaceId, inv).filter((id) => !only || only.has(id))
    if (targets.length === 0) return { ok: false, error: 'No servers match that target.', hosts: [] }
    const picked = targets.slice(0, TEST_MAX_SERVERS)
    const results: AlertCheckHostResult[] = []
    await this.pool(picked, async (serverId) => {
      const { verdict } = await this.look(s, serverId, null, 'test', opts.allowSudo !== false)
      results.push({
        serverId,
        serverName: inv.servers.find((x) => x.id === serverId)?.name ?? serverId,
        state: verdict.state,
        detail: verdict.detail,
        ...('sample' in verdict && verdict.sample?.length ? { sample: verdict.sample } : {})
      })
    })
    results.sort((a, b) => picked.indexOf(a.serverId) - picked.indexOf(b.serverId))
    const firing = results.filter((r) => r.state === 'firing').length
    const errors = results.filter((r) => r.state === 'error').length
    const more = targets.length > picked.length ? ` (tested the first ${picked.length} of ${targets.length})` : ''
    const summary =
      (firing > 0
        ? `Would fire on ${firing} of ${results.length} server${results.length === 1 ? '' : 's'}`
        : `Would not fire on any of ${results.length} server${results.length === 1 ? '' : 's'}`) +
      (errors > 0 ? `; ${errors} could not be checked` : '') +
      `${more}.`
    return { ok: true, summary, hosts: results }
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.runDue(), TICK_MS)
    if (typeof this.timer.unref === 'function') this.timer.unref()
    void this.runDue()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Firing rows across every rule, for the inbox and the MCP status read. */
  firing(workspaceIds?: readonly string[]): { check: AlertCheckView; host: HostCheckState }[] {
    return this.list(workspaceIds).flatMap((c) =>
      c.enabled && !c.needsReview ? c.hosts.filter((h) => h.status === 'firing').map((host) => ({ check: c, host })) : []
    )
  }
}

function clampInterval(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : INTERVAL_DEFAULT_SEC
  return Math.max(INTERVAL_MIN_SEC, Math.min(INTERVAL_MAX_SEC, n))
}

// The MCP bridge reads the engine through this rather than being handed it,
// the way it reads the fleet sampler: main/index.ts owns the instance.
let active: AlertCheckEngine | null = null

export function setActiveAlertCheckEngine(engine: AlertCheckEngine | null): void {
  active = engine
}

export function activeAlertCheckEngine(): AlertCheckEngine | null {
  return active
}
