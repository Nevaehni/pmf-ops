// The bug report's readable half: the recorded trace as a timeline of what the
// person did and what the app did in answer, plus the errors pulled out on
// their own. Pure, so the issue body is tested without a window or GitHub.
//
// The trace (main/services/debugLog.ts) is JSON lines. Three kinds matter here:
//
//   ui        what the person did, from the window: a click, what they typed
//             (never into a password or secret field: see renderer
//             lib/actionTrace.ts), a key, a page change, a toast they saw.
//   ipc       what the window asked main to do, how long it took, and the
//             error when it failed.
//   renderer  an error in the window. console: main's own errors and warnings.
//
// A recording is meant to be enough on its own: "record, do the thing, stop"
// should produce a report a maintainer can act on without asking what was
// clicked. So the timeline leads, and the raw trace follows it.

export interface TraceEvent {
  t: string
  event: string
  [k: string]: unknown
}

export function parseTrace(lines: string[]): TraceEvent[] {
  const out: TraceEvent[] = []
  for (const line of lines) {
    try {
      const v = JSON.parse(line) as unknown
      if (typeof v === 'object' && v !== null && typeof (v as TraceEvent).t === 'string' && typeof (v as TraceEvent).event === 'string') {
        out.push(v as TraceEvent)
      }
    } catch {
      /* a cut line at the cap */
    }
  }
  return out
}

const s = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))

/** "+12.3s" from the first event. */
function offset(t: string, start: number): string {
  const ms = Date.parse(t) - start
  if (!Number.isFinite(ms)) return '        '
  const sec = ms / 1000
  return `+${sec < 100 ? sec.toFixed(1) : Math.round(sec)}s`.padStart(8)
}

/** Slower than this, an IPC call that worked is still worth a line. */
const SLOW_MS = 1500

/** One event as a sentence, or null when it is noise on the timeline. */
export function describeEvent(e: TraceEvent): string | null {
  switch (e.event) {
    case 'ui': {
      const where = s(e.where) ? ` (in ${s(e.where)})` : ''
      switch (s(e.a)) {
        case 'click':
          return `clicked ${s(e.target)}${where}`
        case 'input':
          return s(e.hidden) === 'true' || e.hidden === true
            ? `typed ${s(e.length)} characters into ${s(e.target)}${where} (hidden: a secret field)`
            : `typed into ${s(e.target)}${where}: "${s(e.value)}"`
        case 'select':
          return `chose "${s(e.value)}" in ${s(e.target)}${where}`
        case 'toggle':
          return `${e.value === true || s(e.value) === 'true' ? 'checked' : 'unchecked'} ${s(e.target)}${where}`
        case 'key':
          return `pressed ${s(e.key)}${s(e.target) ? ` in ${s(e.target)}` : ''}${where}`
        case 'nav':
          return `opened ${s(e.to)}`
        case 'modal':
          return s(e.to) ? `dialog opened: ${s(e.to)}` : 'dialog closed'
        case 'toast':
          return `app said (${s(e.kind) || 'info'}): "${s(e.message)}"`
        case 'console':
          return `window ${s(e.level)}: ${s(e.message)}`
        case 'drop':
          return `dropped ${s(e.count)} file(s) on ${s(e.target)}`
        default:
          return `${s(e.a)} ${s(e.target)}`.trim()
      }
    }
    case 'ipc': {
      const ms = typeof e.ms === 'number' ? e.ms : 0
      if (e.ok === false) return `app: ${s(e.ch)} FAILED after ${ms}ms: ${s(e.error)}`
      return ms >= SLOW_MS ? `app: ${s(e.ch)} took ${ms}ms` : null
    }
    case 'renderer':
      return `window error (${s(e.kind)}): ${s(e.message)}`
    case 'console':
      return `app ${s(e.level)}: ${s(e.message)}`
    case 'session-start':
      return `recording started (PMF Ops ${s(e.version)}, ${s(e.platform)} ${s(e.arch)})`
    case 'session-resume':
      return 'app restarted, recording continues'
    case 'session-stop':
      return 'recording stopped'
    default:
      return null
  }
}

/** Is this an error a maintainer should see first? */
export function isError(e: TraceEvent): boolean {
  return (
    (e.event === 'ipc' && e.ok === false) ||
    e.event === 'renderer' ||
    (e.event === 'console' && s(e.level) === 'error') ||
    (e.event === 'ui' && s(e.a) === 'toast' && s(e.kind) === 'error') ||
    (e.event === 'ui' && s(e.a) === 'console' && s(e.level) === 'error')
  )
}

/**
 * The timeline, one line per thing that happened. Successful fast IPC calls are
 * left out (the raw trace has them), and the same line repeated back to back
 * is folded into one with a count.
 */
export function timeline(events: TraceEvent[], max = 400): string[] {
  if (!events.length) return []
  const start = Date.parse(events[0].t)
  const lines: { at: string; text: string; n: number }[] = []
  for (const e of events) {
    const text = describeEvent(e)
    if (!text) continue
    const last = lines[lines.length - 1]
    if (last && last.text === text) {
      last.n++
      continue
    }
    lines.push({ at: offset(e.t, start), text, n: 1 })
  }
  const shown = lines.length > max ? [...lines.slice(0, max / 4), null, ...lines.slice(-(max * 3) / 4)] : lines
  return shown.map((l) =>
    l === null ? `   …  ${lines.length - max} steps in the middle left out (the full trace has them)` : `${l.at}  ${l.text}${l.n > 1 ? `  (×${l.n})` : ''}`
  )
}

/** The errors on their own, newest last, deduplicated. */
export function errors(events: TraceEvent[], max = 30): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const e of events) {
    if (!isError(e)) continue
    const text = describeEvent(e)
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out.slice(-max)
}

/** Where the person was when they stopped: the last page they opened. */
export function lastPage(events: TraceEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.event === 'ui' && s(e.a) === 'nav' && s(e.to)) return s(e.to)
  }
  return null
}

/** A title when the person did not write one: their words, else the last error, else where they were. */
export function suggestTitle(description: string, events: TraceEvent[]): string {
  const first = description.trim().split('\n')[0]?.trim() ?? ''
  if (first) return first.length > 90 ? `${first.slice(0, 89)}…` : first
  const errs = errors(events)
  const page = lastPage(events)
  if (errs.length) {
    const e = errs[errs.length - 1].replace(/^app: |^window error \([^)]*\): /, '')
    return `${page ? `${page}: ` : ''}${e.length > 80 ? `${e.slice(0, 79)}…` : e}`
  }
  return page ? `Something went wrong in ${page}` : 'Bug report'
}

/** GitHub refuses an issue body over 65,536 characters. */
export const ISSUE_BODY_LIMIT = 60_000

const fence = (text: string): string => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length))
  const f = '`'.repeat(longest + 1)
  return `${f}text\n${text}\n${f}`
}

export interface IssueParts {
  description: string
  /** The user's own AI's summary, when they asked for one. */
  draft?: string | null
  version: string
  os: string
  events: TraceEvent[]
  /** The diagnostics block and raw trace: services/debugBundle.ts's text. */
  bundleText: string
  /** Where the full report is, when it did not fit (a secret gist). */
  fullReportUrl?: string | null
}

/**
 * The issue body, in Markdown. The person's words first, then the steps, the
 * errors, and the raw report folded away. Cut to fit GitHub's limit from the
 * END of the raw report, which is the part a linked full copy replaces.
 */
export function issueBody(p: IssueParts): string {
  const steps = timeline(p.events)
  const errs = errors(p.events)
  const head = [
    '### What went wrong',
    p.description.trim() || '_Not described: the recording below shows it._',
    '',
    `**Version** ${p.version} · **OS** ${p.os} · **Reported from** the bug button in PMF Ops`,
    ''
  ]
  if (p.draft) head.push('### Summary (drafted by the reporter’s own AI)', p.draft.trim(), '')
  if (errs.length) head.push('### Errors', ...errs.map((e) => `- ${e.replace(/\n/g, ' ')}`), '')
  head.push(
    '### Steps (recorded)',
    steps.length ? fence(steps.join('\n')) : '_Nothing was recorded: debug mode was not on._',
    ''
  )
  if (p.fullReportUrl) head.push(`The full report, with every traced event, is in [this secret gist](${p.fullReportUrl}).`, '')
  const top = head.join('\n')
  const room = ISSUE_BODY_LIMIT - top.length - 400
  let raw = p.bundleText
  let cut = false
  if (raw.length > room) {
    raw = raw.slice(0, Math.max(0, room))
    cut = true
  }
  const details = [
    '<details><summary>Diagnostics and raw trace</summary>',
    '',
    fence(raw + (cut ? '\n… cut to fit GitHub’s limit' : '')),
    '',
    '</details>'
  ].join('\n')
  return `${top}\n${details}\n`
}
