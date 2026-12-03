// Alert rules a person (or an agent) writes: "tell me when X happens on these
// servers".
//
// The built-in alerts (store/alerts.ts) answer a fixed set of questions with
// fixed lines: CPU and memory at the threshold in Settings, a disk at 90%, a
// failed unit. They cannot be pointed at one group of servers, they cannot read
// a log, and they cannot ask a question PMF Ops did not think of. These can:
//
//   metric   a reading the sampler already takes (CPU, memory, disk, inodes,
//            load), against a line the person chose, on the servers they chose.
//   log      new lines in a file or a systemd unit's journal that contain a
//            text or match a regular expression. `tail -F` semantics: only
//            lines written after the rule started are looked at.
//   command  a command the person wrote, run on each server; the alert is on
//            its exit code, on its output matching, or on a number it prints.
//
// Called "alert checks" in code and "alert rules" on screen. The code name is
// deliberately not "rule": `shared/rules.ts` is the automation engine (an
// alert runs a job), which agents may never reach, and the guards in
// tests/rulesNotExposed.test.ts match on that word. These are notifications,
// not automation: nothing here changes a server.
//
// Everything in this file is pure: the engine in main/services/alertChecks.ts
// owns the clock, the file and the SSH connections, and this file owns every
// decision that can be stated without them, so each one is testable on its own.

import { assessCommand, type BroadcastRisk } from './commandRisk'
import { SUDO_PROBE } from './docker'
import { validateLogSource } from './logtail'

export const ALERT_CHECKS_FILE = 'pmf-ops-alert-checks.json'
export const ALERT_CHECKS_VERSION = 1

// ---------------------------------------------------------------- targets

/**
 * Which servers a rule watches.
 *
 * Group, tag and folder targets are resolved at every check rather than
 * stored as a list, so a server filed into the group tomorrow is watched
 * tomorrow without anyone editing the rule. That is the reason to target a
 * group at all.
 */
export type AlertCheckTarget =
  | { kind: 'servers'; serverIds: string[] }
  | { kind: 'group'; groupId: string }
  | { kind: 'tag'; tag: string }
  | { kind: 'folder'; folderId: string }
  | { kind: 'all' }

export const ALERT_TARGET_KINDS = ['servers', 'group', 'tag', 'folder', 'all'] as const

/** What target resolution needs to know about the workspace. */
export interface TargetInventory {
  servers: { id: string; name: string; workspaceId: string; tags?: string[]; folderId?: string | null }[]
  groups: { id: string; workspaceId: string; name: string; serverIds: string[] }[]
  folders: { id: string; workspaceId: string; name: string; parentId: string | null }[]
}

/** The most servers one rule checks. A rule over a whole estate is fine; a
 *  rule that fans a command out to five hundred hosts every minute is a load
 *  test, and the person writing it did not mean one. */
export const MAX_CHECK_TARGETS = 50

/**
 * The servers a target means today, in workspace order, capped.
 *
 * Servers outside the rule's workspace are never included, whatever the
 * target says: a rule written in one workspace must not reach into another
 * because a hand-edited file put an id there.
 */
export function resolveCheckTargets(
  target: AlertCheckTarget,
  workspaceId: string,
  inv: TargetInventory
): string[] {
  const inWs = inv.servers.filter((s) => s.workspaceId === workspaceId)
  let ids: string[]
  switch (target.kind) {
    case 'all':
      ids = inWs.map((s) => s.id)
      break
    case 'servers': {
      const wanted = new Set(target.serverIds)
      ids = inWs.filter((s) => wanted.has(s.id)).map((s) => s.id)
      break
    }
    case 'group': {
      const g = inv.groups.find((x) => x.id === target.groupId && x.workspaceId === workspaceId)
      const members = new Set(g?.serverIds ?? [])
      ids = inWs.filter((s) => members.has(s.id)).map((s) => s.id)
      break
    }
    case 'tag': {
      const tag = target.tag.trim().toLowerCase()
      ids = inWs.filter((s) => (s.tags ?? []).some((t) => t.toLowerCase() === tag)).map((s) => s.id)
      break
    }
    case 'folder': {
      // A folder and everything under it, the way the connection tree shows it.
      const inside = new Set([target.folderId])
      let grew = true
      while (grew) {
        grew = false
        for (const f of inv.folders) {
          if (f.workspaceId === workspaceId && f.parentId && inside.has(f.parentId) && !inside.has(f.id)) {
            inside.add(f.id)
            grew = true
          }
        }
      }
      ids = inWs.filter((s) => s.folderId && inside.has(s.folderId)).map((s) => s.id)
      break
    }
  }
  return ids.slice(0, MAX_CHECK_TARGETS)
}

/** The target in words: "web-1, web-2", "the group Production". */
export function describeTarget(target: AlertCheckTarget, workspaceId: string, inv: TargetInventory): string {
  switch (target.kind) {
    case 'all':
      return 'every server'
    case 'servers': {
      const names = target.serverIds
        .map((id) => inv.servers.find((s) => s.id === id && s.workspaceId === workspaceId)?.name)
        .filter((n): n is string => !!n)
      if (names.length === 0) return 'no servers'
      return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
    }
    case 'group': {
      const g = inv.groups.find((x) => x.id === target.groupId)
      return g ? `the servers in group ${g.name}` : 'a group that no longer exists'
    }
    case 'tag':
      return `servers tagged ${target.tag}`
    case 'folder': {
      const f = inv.folders.find((x) => x.id === target.folderId)
      return f ? `the servers in folder ${f.name}` : 'a folder that no longer exists'
    }
  }
}

// ---------------------------------------------------------------- specs

export const ALERT_METRICS = ['cpu', 'memory', 'disk', 'inode', 'load'] as const
export type AlertMetric = (typeof ALERT_METRICS)[number]

export const METRIC_WORDS: Record<AlertMetric, { label: string; unit: string }> = {
  cpu: { label: 'CPU', unit: '%' },
  memory: { label: 'memory', unit: '%' },
  disk: { label: 'disk (root filesystem)', unit: '%' },
  inode: { label: 'inodes (root filesystem)', unit: '%' },
  load: { label: 'load per core', unit: '' }
}

export const NUMBER_OPS = ['>', '>=', '<', '<=', '==', '!='] as const
export type NumberOp = (typeof NUMBER_OPS)[number]

export interface TextMatch {
  mode: 'text' | 'regex'
  pattern: string
  caseSensitive: boolean
}

export type CommandCondition =
  /** The command exited with anything but 0 (or did not finish). */
  | { kind: 'exit-nonzero' }
  /** Its output (stdout and stderr) contains or matches this. */
  | { kind: 'output-matches'; match: TextMatch }
  /** Its output does NOT contain or match this: "nginx -t did not say ok". */
  | { kind: 'output-missing'; match: TextMatch }
  /** The first number it prints, compared with `value`. */
  | { kind: 'number'; op: NumberOp; value: number }

export const COMMAND_CONDITIONS = ['exit-nonzero', 'output-matches', 'output-missing', 'number'] as const

export type AlertCheckSpec =
  | {
      type: 'metric'
      metric: AlertMetric
      op: 'above' | 'below'
      value: number
      /** Consecutive readings over the line before it fires. One spike is not
       *  an incident; the built-in alerts wait too. */
      forChecks: number
    }
  | {
      type: 'log'
      source: 'file' | 'unit'
      /** Absolute path, or a systemd unit name. */
      target: string
      match: TextMatch
      /** Matching new lines in one check before it fires. */
      minMatches: number
    }
  | { type: 'command'; command: string; condition: CommandCondition; timeoutSec: number }

export const ALERT_CHECK_TYPES = ['metric', 'log', 'command'] as const
export type AlertCheckType = (typeof ALERT_CHECK_TYPES)[number]

export type AlertCheckAuthor = { kind: 'user' } | { kind: 'agent'; name: string }

export interface AlertCheck {
  id: string
  workspaceId: string
  name: string
  enabled: boolean
  target: AlertCheckTarget
  spec: AlertCheckSpec
  /** How often it runs, in seconds. Metric rules read the background
   *  sampler's latest reading at this pace and open no connection of their
   *  own while that reading is fresh. */
  intervalSec: number
  createdAt: number
  updatedAt: number
  /** Who last wrote it. */
  author: AlertCheckAuthor
  /**
   * A rule an agent wrote, or whose condition, target or interval an agent
   * changed, waiting for a person.
   *
   * An agent may propose a rule; it may never arm one. A check that runs
   * unattended forever outlives the session that wrote it, the same durable
   * authorisation the automation rules are kept away from agents for, so the
   * person turns it on in Monitoring, with the rule in front of them, and only
   * then does it run. Only that clears this flag.
   */
  needsReview: boolean
}

export const INTERVAL_MIN_SEC = 60
export const INTERVAL_MAX_SEC = 86_400
export const INTERVAL_DEFAULT_SEC = 300
export const INTERVAL_CHOICES = [60, 300, 900, 3600] as const

export const PATTERN_MAX = 500
export const COMMAND_MAX = 1000
export const NAME_MAX = 120
export const MAX_ALERT_CHECKS = 200
export const COMMAND_TIMEOUT_DEFAULT_SEC = 20
export const COMMAND_TIMEOUT_MAX_SEC = 120

// ---------------------------------------------------------------- matching

/**
 * Patterns that can take exponential time on a line built to trigger it.
 *
 * The match runs in the app's main process, on text a remote host chose, so
 * a catastrophic pattern there would freeze the whole app rather than one
 * panel. The classic shape is a quantified group containing a quantifier,
 * `(a+)+` or `(.*)*`, and it is refused at the door rather than run with a
 * timeout JavaScript cannot enforce. Lines are capped as well (MATCH_LINE_CAP).
 */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/

export const MATCH_LINE_CAP = 4096

export function checkPattern(match: TextMatch): { ok: true } | { ok: false; error: string } {
  if (match.pattern === '') return { ok: false, error: 'Type what to look for.' }
  if (match.pattern.length > PATTERN_MAX) return { ok: false, error: `Keep the pattern under ${PATTERN_MAX} characters.` }
  if (match.mode === 'regex') {
    try {
      new RegExp(match.pattern)
    } catch (err) {
      return { ok: false, error: `That is not a valid regular expression: ${(err as Error).message}` }
    }
    if (NESTED_QUANTIFIER.test(match.pattern)) {
      return {
        ok: false,
        error: 'A repeated group that itself repeats, like (a+)+, can take forever on some lines. Simplify the pattern.'
      }
    }
  }
  return { ok: true }
}

/** A line tester for a match that already passed `checkPattern`. */
export function compileMatch(match: TextMatch): (line: string) => boolean {
  if (match.mode === 'regex') {
    const rx = new RegExp(match.pattern, match.caseSensitive ? '' : 'i')
    return (line) => rx.test(line.slice(0, MATCH_LINE_CAP))
  }
  const needle = match.caseSensitive ? match.pattern : match.pattern.toLowerCase()
  return (line) => (match.caseSensitive ? line : line.toLowerCase()).includes(needle)
}

/** The most matching lines kept as evidence on a firing rule. */
export const SAMPLE_LINES = 5
const SAMPLE_CHARS = 300

export interface LinesVerdict {
  firing: boolean
  count: number
  sample: string[]
}

export function evaluateLines(lines: readonly string[], match: TextMatch, minMatches: number): LinesVerdict {
  const test = compileMatch(match)
  let count = 0
  const sample: string[] = []
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '')
    if (line === '' || !test(line)) continue
    count++
    if (sample.length < SAMPLE_LINES) sample.push(line.slice(0, SAMPLE_CHARS))
  }
  return { firing: count >= Math.max(1, minMatches), count, sample }
}

/** The first number in a command's output: `42`, `-3.5`, `97%` all read. */
export function firstNumber(text: string): number | null {
  const m = /-?\d+(?:\.\d+)?/.exec(text)
  if (!m) return null
  const n = Number(m[0])
  return Number.isFinite(n) ? n : null
}

export function compareNumber(a: number, op: NumberOp, b: number): boolean {
  switch (op) {
    case '>':
      return a > b
    case '>=':
      return a >= b
    case '<':
      return a < b
    case '<=':
      return a <= b
    case '==':
      return a === b
    case '!=':
      return a !== b
  }
}

export interface CommandRun {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  error?: string
}

export type CheckVerdict =
  | { state: 'ok'; detail: string; sample?: string[] }
  | { state: 'firing'; detail: string; sample?: string[] }
  | { state: 'error'; detail: string }

const firstLine = (s: string): string => s.split('\n').map((l) => l.trim()).find((l) => l !== '')?.slice(0, 200) ?? ''

/**
 * What a command's result means for its rule.
 *
 * A command that could not be RUN (no connection, a timeout) is an error, not
 * a firing: "the check could not be made" and "the check failed" are two
 * different things to wake somebody for, and only the second is what they
 * wrote the rule about. An exit code is different: for `exit-nonzero` a
 * non-zero exit IS the answer.
 */
export function evaluateCommandResult(run: CommandRun, cond: CommandCondition): CheckVerdict {
  if (!run.ok && run.code === null) return { state: 'error', detail: run.error || 'the command did not run' }
  const output = `${run.stdout}${run.stderr ? `\n${run.stderr}` : ''}`
  switch (cond.kind) {
    case 'exit-nonzero': {
      const out = firstLine(run.stderr) || firstLine(run.stdout)
      return run.code === 0
        ? { state: 'ok', detail: 'exited 0' }
        : { state: 'firing', detail: `exited ${run.code}${out ? `: ${out}` : ''}` }
    }
    case 'output-matches':
    case 'output-missing': {
      const v = evaluateLines(output.split('\n'), cond.match, 1)
      const found = v.count > 0
      const firing = cond.kind === 'output-matches' ? found : !found
      const detail = found
        ? `${v.count} matching line${v.count === 1 ? '' : 's'}: ${v.sample[0] ?? ''}`
        : 'no matching line in the output'
      return firing ? { state: 'firing', detail, sample: v.sample } : { state: 'ok', detail }
    }
    case 'number': {
      const n = firstNumber(run.stdout)
      if (n === null) return { state: 'error', detail: `printed no number${firstLine(output) ? `: ${firstLine(output)}` : ''}` }
      const firing = compareNumber(n, cond.op, cond.value)
      return { state: firing ? 'firing' : 'ok', detail: `printed ${n}` }
    }
  }
}

/** A metric reading against its line. Null means "not measured", which is
 *  neither firing nor healthy. */
export function metricBreached(value: number | null, spec: { op: 'above' | 'below'; value: number }): boolean | null {
  if (value === null || !Number.isFinite(value)) return null
  return spec.op === 'above' ? value >= spec.value : value <= spec.value
}

/** The one reading a metric rule looks at, from a sampler result. */
export function metricValue(
  metric: AlertMetric,
  host: { cpu: number | null; memPct: number | null; diskPct: number | null; inodePct?: number | null; load1?: number | null; cores: number }
): number | null {
  switch (metric) {
    case 'cpu':
      return host.cpu
    case 'memory':
      return host.memPct
    case 'disk':
      return host.diskPct
    case 'inode':
      return host.inodePct ?? null
    case 'load':
      return host.load1 === null || host.load1 === undefined ? null : Number((host.load1 / Math.max(1, host.cores)).toFixed(2))
  }
}

// ---------------------------------------------------------------- safety

export interface CommandSafety {
  /** False means the rule may not be saved at all. */
  allowed: boolean
  risk: BroadcastRisk
  reasons: string[]
  /** Elevated: the person must confirm, and an agent's call is asked per call. */
  needsConfirm: boolean
  error?: string
}

/**
 * Whether a command may be a check, through the same classifier the broadcast
 * screen and the agent command gate use (shared/commandRisk.ts).
 *
 * A check runs again and again with nobody watching, so the bar is the job
 * path's bar raised by one step: a destructive command is never a check, and
 * an elevated one (sudo, a service restart, a package change) has to be
 * confirmed by a person who has read why it was flagged.
 */
export function commandCheckSafety(command: string): CommandSafety {
  const c = command.trim()
  if (c === '') return { allowed: false, risk: 'ordinary', reasons: [], needsConfirm: false, error: 'Type the command to run.' }
  if (c.length > COMMAND_MAX) {
    return { allowed: false, risk: 'ordinary', reasons: [], needsConfirm: false, error: `Keep the command under ${COMMAND_MAX} characters.` }
  }
  if (/[\r\n]/.test(c)) {
    return { allowed: false, risk: 'ordinary', reasons: [], needsConfirm: false, error: 'One line only. Chain steps with && or put them in a script on the server.' }
  }
  const { risk, reasons } = assessCommand(c)
  if (risk === 'destructive') {
    return {
      allowed: false,
      risk,
      reasons,
      needsConfirm: false,
      error: `A check runs again and again unattended, so it may not ${reasons[0] ?? 'change the server'}.`
    }
  }
  return { allowed: true, risk, reasons, needsConfirm: risk === 'elevated' }
}

// ---------------------------------------------------------------- commands

/** Marks the lines the check script prints about itself, so a log line can
 *  never be read as one: the prefix is control bytes no log line contains. */
export const CHECK_MARK = '\u0001PMFCHK\u0001'
/** Bytes read from a log in one check. Past this, only the newest are read. */
export const LOG_READ_CAP = 262_144
const JOURNAL_CURSOR_RE = /^[A-Za-z0-9=;_-]{1,512}$/

function sudoIfNeeded(cond: string): string {
  // `sudo -n` only, and only when the unprivileged read would not work, which
  // is the log tailer's discipline (shared/logtail.ts). It never prompts.
  return `R=""; if ${cond}; then case "$(${SUDO_PROBE})" in *SP_SUDO_OK*) R="sudo -n" ;; esac; fi`
}

/**
 * The command that reads what is NEW in a log since the last check.
 *
 * `cursor` null is the first check: it records where the log ends and reads
 * nothing, so a rule never fires on what was written before it existed (the
 * same promise `tail -F` makes). After that the cursor is a byte offset for a
 * file (a smaller file means it was rotated, and it is read from the start)
 * or a journal cursor for a unit.
 *
 * The target is validated by the log tailer's own validator and is never
 * quoted-and-hoped: a path with a quote or a space in it is refused there.
 */
export function buildLogCheckCommand(spec: Extract<AlertCheckSpec, { type: 'log' }>, cursor: string | null): string {
  const v = validateLogSource({ kind: spec.source, target: spec.target })
  if (!v.ok) throw new Error(`refusing to build a command from an invalid log source: ${v.error}`)
  const t = spec.target.trim()
  const m = (s: string): string => `printf '%s\\n' '${CHECK_MARK}${s}'`
  if (spec.source === 'file') {
    const offset = cursor !== null && /^\d{1,15}$/.test(cursor) ? cursor : '-1'
    return [
      `F=${t}`,
      `if [ ! -e "$F" ]; then ${m('missing')}; exit 0; fi`,
      sudoIfNeeded(`[ ! -r "$F" ]`),
      `S=$($R stat -c %s "$F" 2>/dev/null) || { ${m('denied')}; exit 0; }`,
      `printf '%s\\n' "${CHECK_MARK}size=$S"`,
      `O=${offset}`,
      `if [ "$O" -lt 0 ]; then exit 0; fi`,
      `if [ "$S" -lt "$O" ]; then O=0; fi`,
      `if [ $((S-O)) -gt ${LOG_READ_CAP} ]; then $R tail -c ${LOG_READ_CAP} "$F"; else $R tail -c +$((O+1)) "$F"; fi 2>/dev/null | head -c ${LOG_READ_CAP}`
    ].join('; ')
  }
  const after = cursor !== null && JOURNAL_CURSOR_RE.test(cursor) ? ` --after-cursor='${cursor}'` : ' -n 1'
  return [
    `command -v journalctl >/dev/null 2>&1 || { ${m('nojournal')}; exit 0; }`,
    sudoIfNeeded(
      `[ "$(id -u)" != 0 ] && ! id -nG 2>/dev/null | grep -qwE 'systemd-journal|adm|wheel'`
    ),
    `$R journalctl --no-pager -q -o cat --show-cursor -u ${t}${after} 2>/dev/null | tail -n 5000`
  ].join('; ')
}

/** The last lines of a log, for "Test now": what the rule WOULD have seen. */
/**
 * The last `lines` lines of a log, for Test now. `allowSudo` false never
 * escalates, which is how an AI agent's test runs: reading a log as root is a
 * power its session may not have.
 */
export function buildLogPreviewCommand(
  spec: Extract<AlertCheckSpec, { type: 'log' }>,
  lines = 200,
  allowSudo = true
): string {
  const v = validateLogSource({ kind: spec.source, target: spec.target })
  if (!v.ok) throw new Error(`refusing to build a command from an invalid log source: ${v.error}`)
  const t = spec.target.trim()
  const n = Math.max(1, Math.min(2000, Math.floor(lines)))
  const m = (s: string): string => `printf '%s\\n' '${CHECK_MARK}${s}'`
  if (spec.source === 'file') {
    return [
      `F=${t}`,
      `if [ ! -e "$F" ]; then ${m('missing')}; exit 0; fi`,
      allowSudo ? sudoIfNeeded(`[ ! -r "$F" ]`) : 'R=""',
      `$R tail -n ${n} "$F" 2>/dev/null || ${m('denied')}`
    ].join('; ')
  }
  return [
    `command -v journalctl >/dev/null 2>&1 || { ${m('nojournal')}; exit 0; }`,
    allowSudo
      ? sudoIfNeeded(`[ "$(id -u)" != 0 ] && ! id -nG 2>/dev/null | grep -qwE 'systemd-journal|adm|wheel'`)
      : 'R=""',
    `$R journalctl --no-pager -q -o cat -n ${n} -u ${t} 2>/dev/null`
  ].join('; ')
}

export interface LogCheckOutput {
  /** Where the next check starts; null when this one could not tell. */
  cursor: string | null
  lines: string[]
  problem?: 'missing' | 'denied' | 'nojournal'
}

export function parseLogCheckOutput(source: 'file' | 'unit', out: string): LogCheckOutput {
  const lines: string[] = []
  let cursor: string | null = null
  let problem: LogCheckOutput['problem']
  for (const line of out.split('\n')) {
    if (line.startsWith(CHECK_MARK)) {
      const rest = line.slice(CHECK_MARK.length).trim()
      if (rest === 'missing' || rest === 'denied' || rest === 'nojournal') problem = rest
      else if (rest.startsWith('size=') && /^\d+$/.test(rest.slice(5))) cursor = rest.slice(5)
      continue
    }
    if (source === 'unit' && line.startsWith('-- cursor: ')) {
      const c = line.slice('-- cursor: '.length).trim()
      if (JOURNAL_CURSOR_RE.test(c)) cursor = c
      continue
    }
    lines.push(line)
  }
  // The trailing newline of the last line is not a line.
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return { cursor, lines, ...(problem ? { problem } : {}) }
}

export const LOG_PROBLEM_WORDS: Record<NonNullable<LogCheckOutput['problem']>, string> = {
  missing: 'the log file does not exist on this server',
  denied: 'the log file could not be read (no permission, and sudo -n is not available)',
  nojournal: 'this server has no journalctl'
}

// ---------------------------------------------------------------- words

const matchWords = (m: TextMatch): string =>
  m.mode === 'regex' ? `/${m.pattern}/${m.caseSensitive ? '' : 'i'}` : `"${m.pattern}"${m.caseSensitive ? ' (exact case)' : ''}`

/** The condition alone: "CPU is at or above 90% for 2 checks in a row". */
export function describeSpec(spec: AlertCheckSpec): string {
  switch (spec.type) {
    case 'metric': {
      const w = METRIC_WORDS[spec.metric]
      const dir = spec.op === 'above' ? 'at or above' : 'at or below'
      const span = spec.forChecks > 1 ? ` for ${spec.forChecks} checks in a row` : ''
      return `${w.label} is ${dir} ${spec.value}${w.unit}${span}`
    }
    case 'log': {
      const what = spec.source === 'file' ? spec.target : `the ${spec.target} journal`
      const times = spec.minMatches > 1 ? ` at least ${spec.minMatches} times in one check` : ''
      return `${what} gets a new line ${spec.match.mode === 'regex' ? 'matching' : 'containing'} ${matchWords(spec.match)}${times}`
    }
    case 'command': {
      const c = `\`${spec.command}\``
      switch (spec.condition.kind) {
        case 'exit-nonzero':
          return `${c} exits with an error`
        case 'output-matches':
          return `the output of ${c} ${spec.condition.match.mode === 'regex' ? 'matches' : 'contains'} ${matchWords(spec.condition.match)}`
        case 'output-missing':
          return `the output of ${c} does not ${spec.condition.match.mode === 'regex' ? 'match' : 'contain'} ${matchWords(spec.condition.match)}`
        case 'number':
          return `the number ${c} prints is ${spec.condition.op} ${spec.condition.value}`
      }
    }
  }
}

/** The whole rule as one sentence: "Alert when CPU is at or above 90% on web-1, web-2." */
export function describeAlertCheck(
  check: Pick<AlertCheck, 'spec' | 'target' | 'workspaceId'>,
  inv: TargetInventory
): string {
  const where = describeTarget(check.target, check.workspaceId, inv)
  if (check.spec.type === 'log') {
    const what = check.spec.source === 'file' ? check.spec.target : `the ${check.spec.target} journal`
    const verb = check.spec.match.mode === 'regex' ? 'gets a line matching' : 'gets a line containing'
    const times = check.spec.minMatches > 1 ? ` at least ${check.spec.minMatches} times in one check` : ''
    return `Alert when ${what} on ${where} ${verb} ${matchWords(check.spec.match)}${times}.`
  }
  return `Alert when ${describeSpec(check.spec)} on ${where}.`
}

/** A short default name, for a person who did not type one. */
export function suggestName(spec: AlertCheckSpec): string {
  switch (spec.type) {
    case 'metric':
      return `${METRIC_WORDS[spec.metric].label[0].toUpperCase()}${METRIC_WORDS[spec.metric].label.slice(1).split(' ')[0]} ${spec.op === 'above' ? '≥' : '≤'} ${spec.value}${METRIC_WORDS[spec.metric].unit}`
    case 'log':
      return `${spec.target.split('/').pop() || spec.target}: ${spec.match.pattern}`.slice(0, 60)
    case 'command':
      return spec.command.slice(0, 60)
  }
}

// ---------------------------------------------------------------- state

export type HostCheckStatus = 'pending' | 'ok' | 'firing' | 'error'

export interface HostCheckState {
  serverId: string
  serverName: string
  status: HostCheckStatus
  lastCheckedAt?: number
  /** When the current status began. */
  since?: number
  lastFiredAt?: number
  detail?: string
  sample?: string[]
  /** Metric rules: readings over the line in a row. */
  breaches?: number
  /** Log rules: where the next read starts. */
  cursor?: string
}

/** A rule's state as one word, worst first. */
export type AlertCheckStatus = 'paused' | 'review' | 'firing' | 'error' | 'ok' | 'pending'

export function aggregateStatus(check: Pick<AlertCheck, 'enabled' | 'needsReview'>, hosts: readonly HostCheckState[]): AlertCheckStatus {
  if (check.needsReview) return 'review'
  if (!check.enabled) return 'paused'
  if (hosts.some((h) => h.status === 'firing')) return 'firing'
  if (hosts.length > 0 && hosts.every((h) => h.status === 'error')) return 'error'
  if (hosts.some((h) => h.status === 'ok')) return hosts.some((h) => h.status === 'error') ? 'error' : 'ok'
  return 'pending'
}

/**
 * The next state of one host after one check.
 *
 * Pure, and the whole of the "when does it ring" logic. Returns the event to
 * record (and notify) when the host crossed between ok and firing; an error is
 * shown but never notified, because "PMF Ops could not look" is not what the
 * rule was written about and would otherwise wake somebody for every blip in a
 * VPN.
 */
export function nextHostState(
  prev: HostCheckState,
  verdict: CheckVerdict,
  spec: AlertCheckSpec,
  at: number
): { state: HostCheckState; event: 'raised' | 'resolved' | null } {
  const base: HostCheckState = { ...prev, lastCheckedAt: at, detail: verdict.detail }
  if (verdict.state === 'error') {
    return {
      state: { ...base, status: 'error', since: prev.status === 'error' ? prev.since : at, sample: undefined },
      event: null
    }
  }
  let firing = verdict.state === 'firing'
  if (spec.type === 'metric') {
    const breaches = firing ? (prev.breaches ?? 0) + 1 : 0
    base.breaches = breaches
    firing = breaches >= Math.max(1, spec.forChecks)
  }
  if (firing) {
    const was = prev.status === 'firing'
    return {
      state: {
        ...base,
        status: 'firing',
        since: was ? prev.since : at,
        lastFiredAt: was ? prev.lastFiredAt : at,
        sample: 'sample' in verdict ? verdict.sample : undefined
      },
      event: was ? null : 'raised'
    }
  }
  return {
    state: { ...base, status: 'ok', since: prev.status === 'ok' ? prev.since : at, sample: undefined },
    event: prev.status === 'firing' ? 'resolved' : null
  }
}

// ---------------------------------------------------------------- views & wire

export interface AlertCheckView extends AlertCheck {
  status: AlertCheckStatus
  hosts: HostCheckState[]
  lastCheckedAt?: number
  lastFiredAt?: number
  /** The rule in one sentence, names resolved. */
  summary: string
  targetLabel: string
  /** How many servers the target means right now. */
  targetCount: number
  /** Command rules only: what the command classifier said. */
  risk?: { risk: BroadcastRisk; reasons: string[] }
}

export interface AlertCheckEvent {
  at: number
  checkId: string
  checkName: string
  serverId: string
  serverName: string
  event: 'raised' | 'resolved'
  detail: string
}

export interface AlertCheckDraft {
  workspaceId: string
  name?: string
  target: AlertCheckTarget
  spec: AlertCheckSpec
  intervalSec?: number
  /** Command rules flagged elevated need this: a person read the reason. */
  confirmedElevated?: boolean
}

export interface AlertCheckPatch {
  name?: string
  target?: AlertCheckTarget
  spec?: AlertCheckSpec
  intervalSec?: number
  confirmedElevated?: boolean
}

export interface AlertCheckHostResult {
  serverId: string
  serverName: string
  state: 'ok' | 'firing' | 'error'
  detail: string
  sample?: string[]
}

export interface AlertCheckTestResult {
  ok: boolean
  error?: string
  /** One sentence: "Would fire on 1 of 3 servers." */
  summary?: string
  hosts: AlertCheckHostResult[]
}

export type AlertCheckSaveResult = { ok: true; check: AlertCheckView } | { ok: false; error: string }

export interface AlertChecksBridge {
  list(): Promise<AlertCheckView[]>
  create(draft: AlertCheckDraft): Promise<AlertCheckSaveResult>
  update(id: string, patch: AlertCheckPatch): Promise<AlertCheckSaveResult>
  setEnabled(id: string, enabled: boolean): Promise<boolean>
  remove(id: string): Promise<boolean>
  test(id: string): Promise<AlertCheckTestResult>
  testDraft(draft: AlertCheckDraft): Promise<AlertCheckTestResult>
  events(limit?: number): Promise<AlertCheckEvent[]>
  onChanged(cb: () => void): () => void
}

// ---------------------------------------------------------------- validation

const clampInt = (v: unknown, min: number, max: number, dflt: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : dflt
  return Math.max(min, Math.min(max, n))
}

function sanitiseMatch(raw: unknown): TextMatch | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.pattern !== 'string') return null
  return {
    mode: r.mode === 'regex' ? 'regex' : 'text',
    pattern: r.pattern.slice(0, PATTERN_MAX),
    caseSensitive: r.caseSensitive === true
  }
}

export function sanitiseTarget(raw: unknown): AlertCheckTarget | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  switch (r.kind) {
    case 'all':
      return { kind: 'all' }
    case 'servers': {
      if (!Array.isArray(r.serverIds)) return null
      const ids = [...new Set(r.serverIds.filter((x): x is string => typeof x === 'string' && x !== ''))]
      return ids.length > 0 ? { kind: 'servers', serverIds: ids.slice(0, MAX_CHECK_TARGETS) } : null
    }
    case 'group':
      return typeof r.groupId === 'string' && r.groupId ? { kind: 'group', groupId: r.groupId } : null
    case 'tag':
      return typeof r.tag === 'string' && r.tag.trim() ? { kind: 'tag', tag: r.tag.trim().toLowerCase().slice(0, 24) } : null
    case 'folder':
      return typeof r.folderId === 'string' && r.folderId ? { kind: 'folder', folderId: r.folderId } : null
    default:
      return null
  }
}

/** Narrowed from whatever arrived; null when it is not a spec at all. Shape
 *  only: `validateSpec` is the judgement about whether it may run. */
export function sanitiseSpec(raw: unknown): AlertCheckSpec | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (r.type === 'metric') {
    const metric = ALERT_METRICS.find((m) => m === r.metric)
    if (!metric || typeof r.value !== 'number' || !Number.isFinite(r.value)) return null
    return {
      type: 'metric',
      metric,
      op: r.op === 'below' ? 'below' : 'above',
      value: r.value,
      forChecks: clampInt(r.forChecks, 1, 20, 2)
    }
  }
  if (r.type === 'log') {
    const match = sanitiseMatch(r.match)
    if (!match || typeof r.target !== 'string') return null
    return {
      type: 'log',
      source: r.source === 'unit' ? 'unit' : 'file',
      target: r.target.trim().slice(0, 256),
      match,
      minMatches: clampInt(r.minMatches, 1, 10_000, 1)
    }
  }
  if (r.type === 'command') {
    if (typeof r.command !== 'string') return null
    const c = typeof r.condition === 'object' && r.condition !== null ? (r.condition as Record<string, unknown>) : {}
    let condition: CommandCondition
    if (c.kind === 'output-matches' || c.kind === 'output-missing') {
      const match = sanitiseMatch(c.match)
      if (!match) return null
      condition = { kind: c.kind, match }
    } else if (c.kind === 'number') {
      const op = NUMBER_OPS.find((o) => o === c.op)
      if (!op || typeof c.value !== 'number' || !Number.isFinite(c.value)) return null
      condition = { kind: 'number', op, value: c.value }
    } else {
      condition = { kind: 'exit-nonzero' }
    }
    return {
      type: 'command',
      command: r.command.trim().slice(0, COMMAND_MAX),
      condition,
      timeoutSec: clampInt(r.timeoutSec, 1, COMMAND_TIMEOUT_MAX_SEC, COMMAND_TIMEOUT_DEFAULT_SEC)
    }
  }
  return null
}

/** Whether a spec may be saved: patterns compile, paths are paths, the
 *  command is one a check may be. */
export function validateSpec(spec: AlertCheckSpec): { ok: true } | { ok: false; error: string } {
  if (spec.type === 'metric') {
    const pct = spec.metric !== 'load'
    if (pct && (spec.value < 0 || spec.value > 100)) return { ok: false, error: 'A percentage is between 0 and 100.' }
    if (!pct && (spec.value < 0 || spec.value > 1000)) return { ok: false, error: 'Load per core is a number between 0 and 1000.' }
    return { ok: true }
  }
  if (spec.type === 'log') {
    const v = validateLogSource({ kind: spec.source, target: spec.target })
    if (!v.ok) return v
    return checkPattern(spec.match)
  }
  const safety = commandCheckSafety(spec.command)
  if (!safety.allowed) return { ok: false, error: safety.error ?? 'This command may not be a check.' }
  if (spec.condition.kind === 'output-matches' || spec.condition.kind === 'output-missing') {
    return checkPattern(spec.condition.match)
  }
  return { ok: true }
}

const sanitiseAuthor = (raw: unknown): AlertCheckAuthor => {
  if (typeof raw === 'object' && raw !== null) {
    const r = raw as Record<string, unknown>
    if (r.kind === 'agent' && typeof r.name === 'string') return { kind: 'agent', name: r.name.slice(0, 80) }
  }
  return { kind: 'user' }
}

/** One stored rule, rebuilt from a whitelist, or null. The file is not a
 *  trusted input: it survives hand edits, downgrades and torn upgrades, and it
 *  decides what runs on servers. */
export function sanitiseAlertCheck(raw: unknown): AlertCheck | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || r.id === '' || typeof r.workspaceId !== 'string' || r.workspaceId === '') return null
  const target = sanitiseTarget(r.target)
  const spec = sanitiseSpec(r.spec)
  if (!target || !spec) return null
  // A spec that no longer validates (a classifier rule added since it was
  // written now calls the command destructive) is kept, so the person can see
  // and fix it, but switched off.
  const valid = validateSpec(spec).ok
  const author = sanitiseAuthor(r.author)
  return {
    id: r.id.slice(0, NAME_MAX),
    workspaceId: r.workspaceId,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, NAME_MAX) : suggestName(spec),
    enabled: r.enabled === true && valid,
    target,
    spec,
    intervalSec: clampInt(r.intervalSec, INTERVAL_MIN_SEC, INTERVAL_MAX_SEC, INTERVAL_DEFAULT_SEC),
    createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : 0,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : 0,
    author,
    // Never cleared by a file: only a person turning it on clears it.
    needsReview: r.needsReview === true || (author.kind === 'agent' && r.needsReview !== false)
  }
}

function sanitiseHostState(raw: unknown): HostCheckState | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.serverId !== 'string' || r.serverId === '') return null
  const status: HostCheckStatus = (['pending', 'ok', 'firing', 'error'] as const).find((s) => s === r.status) ?? 'pending'
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const out: HostCheckState = {
    serverId: r.serverId,
    serverName: typeof r.serverName === 'string' ? r.serverName.slice(0, NAME_MAX) : '',
    status
  }
  const lastCheckedAt = num(r.lastCheckedAt)
  const since = num(r.since)
  const lastFiredAt = num(r.lastFiredAt)
  const breaches = num(r.breaches)
  if (lastCheckedAt !== undefined) out.lastCheckedAt = lastCheckedAt
  if (since !== undefined) out.since = since
  if (lastFiredAt !== undefined) out.lastFiredAt = lastFiredAt
  if (breaches !== undefined) out.breaches = Math.max(0, Math.floor(breaches))
  if (typeof r.detail === 'string') out.detail = r.detail.slice(0, 400)
  if (Array.isArray(r.sample)) out.sample = r.sample.filter((x): x is string => typeof x === 'string').slice(0, SAMPLE_LINES)
  if (typeof r.cursor === 'string' && r.cursor.length <= 512) out.cursor = r.cursor
  return out
}

function sanitiseEvent(raw: unknown): AlertCheckEvent | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.at !== 'number' || typeof r.checkId !== 'string' || typeof r.serverId !== 'string') return null
  if (r.event !== 'raised' && r.event !== 'resolved') return null
  return {
    at: r.at,
    checkId: r.checkId,
    checkName: typeof r.checkName === 'string' ? r.checkName.slice(0, NAME_MAX) : '',
    serverId: r.serverId,
    serverName: typeof r.serverName === 'string' ? r.serverName.slice(0, NAME_MAX) : '',
    event: r.event,
    detail: typeof r.detail === 'string' ? r.detail.slice(0, 400) : ''
  }
}

export const MAX_STORED_EVENTS = 500

export interface AlertChecksFile {
  v: typeof ALERT_CHECKS_VERSION
  checks: AlertCheck[]
  /** checkId -> per-server state. */
  state: Record<string, HostCheckState[]>
  /** Newest first. */
  events: AlertCheckEvent[]
}

/**
 * The file as read from disk, narrowed and brought up to the current shape.
 *
 * Accepts the current `{ v: 1, ... }` and the bare array of rules an early
 * build of this feature wrote, and nothing else: an unknown future version is
 * read as empty rather than guessed at, and the engine does not write it back
 * until something changes, so a downgrade does not destroy a newer file.
 * One unreadable rule is dropped and the rest are kept.
 */
export function migrateAlertChecksFile(raw: unknown): AlertChecksFile & { foreign: boolean } {
  const empty = { v: ALERT_CHECKS_VERSION, checks: [], state: {}, events: [] } as AlertChecksFile
  let rules: unknown[] = []
  let state: unknown = {}
  let events: unknown = []
  if (Array.isArray(raw)) {
    rules = raw
  } else if (typeof raw === 'object' && raw !== null) {
    const r = raw as Record<string, unknown>
    if (typeof r.v === 'number' && r.v > ALERT_CHECKS_VERSION) return { ...empty, foreign: true }
    rules = Array.isArray(r.checks) ? r.checks : []
    state = r.state
    events = r.events
  }
  const checks: AlertCheck[] = []
  const seen = new Set<string>()
  for (const entry of rules.slice(0, MAX_ALERT_CHECKS)) {
    const c = sanitiseAlertCheck(entry)
    if (!c || seen.has(c.id)) continue
    seen.add(c.id)
    checks.push(c)
  }
  const outState: Record<string, HostCheckState[]> = {}
  if (typeof state === 'object' && state !== null) {
    for (const [id, hosts] of Object.entries(state as Record<string, unknown>)) {
      if (!seen.has(id) || !Array.isArray(hosts)) continue
      outState[id] = hosts.map(sanitiseHostState).filter((h): h is HostCheckState => h !== null)
    }
  }
  const outEvents = Array.isArray(events)
    ? events.map(sanitiseEvent).filter((e): e is AlertCheckEvent => e !== null).slice(0, MAX_STORED_EVENTS)
    : []
  return { v: ALERT_CHECKS_VERSION, checks, state: outState, events: outEvents, foreign: false }
}
