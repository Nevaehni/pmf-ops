import { redactOutput } from './secretRedaction'
import { zipFiles, type ZipEntry } from './zipWriter'
import { parseTrace, reportMarkdown, suggestTitle } from '../../shared/bugTimeline'
import type { BugBundleRequest, ReportOs } from '../../shared/debug'

// The bug report bundle: one .zip the person saves and sends to the
// maintainer. Pure (no Electron, no file system), so what goes into it is
// tested directly: tests/bugBundle.test.ts.
//
//   report.md        what they wrote, version, OS and platform, the errors and
//                    the recorded steps, and a list of the other files
//   diagnostics.txt  versions, counts and on/off states (services/diagnostics.ts),
//                    the block Settings already offers to copy
//   debug-log.jsonl  the recording as written (services/debugLog.ts), only
//                    when there is one and the person left it in
//
// WHAT IS NEVER IN IT
//
// Nothing from the vault, the secret store or the four audit logs: this module
// cannot reach them (tests/diagnosticsImports.test.ts walks its imports). The
// trace never held operation arguments, and what was typed into a password,
// passphrase, token or key field is only a character count (lib/actionTrace.ts).
// Every file is passed through `redactOutput` once more on the way in, the
// same pattern pass the trace had when it was written, so a token pasted into
// the description or a `PASSWORD=` in an error message comes out as
// `[REDACTED]`. Hostnames and paths in error messages are not removed: no rule
// can tell a host from a word, and the panel says so.

export interface BugBundleInput {
  request: BugBundleRequest
  version: string
  os: ReportOs
  /** e.g. "win32 x64 10.0.22631". */
  platform: string
  generatedAt: Date
  /** services/diagnostics.ts's block. */
  diagnostics: string
  /** The recording's lines, as written. */
  trace: string[]
  /** Whether the 8 MB cap cut the recording short. */
  traceTruncated: boolean
}

const cap = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s)

function redactValue(v: unknown): unknown {
  if (typeof v === 'string') return redactOutput(v)
  if (Array.isArray(v)) return v.map(redactValue)
  if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactValue(x)]))
  return v
}

/**
 * One trace line, redacted again. Value by value when it is JSON, so a
 * `TOKEN=` pattern cannot swallow the closing quote and brace of the line it
 * sits in; as text when it is not (a line cut at the cap).
 */
export function redactTraceLine(line: string): string {
  try {
    return JSON.stringify(redactValue(JSON.parse(line)))
  } catch {
    return redactOutput(line)
  }
}

/** Shape-checked, because it arrives from the renderer. */
export function bugBundleRequest(raw: unknown): BugBundleRequest {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const str = (v: unknown, n: number): string => (typeof v === 'string' ? cap(v, n) : '')
  const inc = (typeof r.include === 'object' && r.include !== null ? r.include : {}) as Record<string, unknown>
  return {
    title: str(r.title, 300),
    description: str(r.description, 20_000),
    expected: str(r.expected, 20_000),
    draft: typeof r.draft === 'string' && r.draft.trim() ? cap(r.draft, 20_000) : null,
    include: { recording: inc.recording !== false }
  }
}

/** The title the report and the issue link use, redacted like the rest. */
export function bugBundleTitle(input: Pick<BugBundleInput, 'request' | 'trace'>): string {
  const t = input.request.title.replace(/\s+/g, ' ').trim()
  if (t) return redactOutput(t.slice(0, 200))
  const events = input.request.include.recording ? parseTrace(input.trace.map(redactTraceLine)) : []
  return redactOutput(suggestTitle(input.request.description, events))
}

/** `pmf-ops-bug-report-2026-12-03-1412.zip`, local time. */
export function bugBundleFileName(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `pmf-ops-bug-report-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.zip`
}

export function bugBundleEntries(input: BugBundleInput): ZipEntry[] {
  const { request } = input
  const trace = input.trace.map(redactTraceLine)
  const hasRecording = trace.length > 0
  const withRecording = hasRecording && request.include.recording
  const date = input.generatedAt

  const files: { name: string; about: string }[] = [
    { name: 'diagnostics.txt', about: 'versions, counts and which features are on. No names, addresses or paths.' }
  ]
  if (withRecording) {
    files.push({
      name: 'debug-log.jsonl',
      about: `the full recording, one event per line${input.traceTruncated ? ' (cut at the 8 MB cap: the earliest events are kept)' : ''}.`
    })
  }

  const report = reportMarkdown({
    title: bugBundleTitle(input),
    description: request.description,
    expected: request.expected,
    draft: request.draft,
    version: input.version,
    os: input.os,
    platform: input.platform,
    generatedAt: date.toISOString(),
    events: withRecording ? parseTrace(trace) : [],
    recording: withRecording ? 'included' : hasRecording ? 'excluded' : 'none',
    files
  })

  const entries: ZipEntry[] = [
    { name: 'report.md', data: redactOutput(report), date },
    { name: 'diagnostics.txt', data: redactOutput(input.diagnostics), date }
  ]
  if (withRecording) {
    entries.push({ name: 'debug-log.jsonl', data: `${trace.join('\n')}\n`, date })
  }
  return entries
}

export function bugBundleZip(input: BugBundleInput): Buffer {
  return zipFiles(bugBundleEntries(input))
}
