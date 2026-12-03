// The shapes the debug trace and the bug report cross the bridge in.
//
// Here rather than beside their implementations in main/services/ because the
// preload bundle and the renderer both need them and neither may import from
// main. The implementations are services/debugLog.ts (the trace) and
// services/debugBundle.ts (the report built from it).

/** What Settings and the report modal both show about the current capture. */
export interface DebugStatus {
  enabled: boolean
  /** When this capture began, or `null` if none has. */
  startedAt: string | null
  events: number
  bytes: number
  /** Whether the size cap stopped it, which the report header repeats. */
  truncated: boolean
  /** Lines a refused append cost. Reported rather than silent. */
  dropped: number
}

/** The dropdown labels in .github/ISSUE_TEMPLATE/bug_report.yml, exactly. A
 *  prefill that does not match one of them silently selects nothing. */
export type ReportOs = 'Windows' | 'macOS' | 'Linux'

export interface DebugBundle {
  text: string
  version: string
  os: ReportOs
  /** How many trace lines it carries. Zero is the honest answer for a report
   *  filed without ever turning debug mode on, and the modal says so. */
  events: number
  truncated: boolean
  /** The trace's lines, for the timeline (shared/bugTimeline.ts). */
  trace?: string[]
  /** Whether the recording was still running when this was built. */
  recording?: boolean
}

/**
 * What the person chose to put in the bug report bundle
 * (main/services/bugBundle.ts). The report itself (their words, the app
 * version, OS and platform) and the diagnostics block are always in it; these
 * are the optional parts.
 */
export interface BugBundleInclude {
  /** The recorded steps and errors in the report, and the redacted debug log beside it. */
  recording: boolean
}

export interface BugBundleRequest {
  /** One line. Written from the description or the recording when empty. */
  title: string
  description: string
  expected: string
  /** The reporter's own AI's summary, when they asked for one. */
  draft: string | null
  include: BugBundleInclude
}

/**
 * What actually happened to the bundle: written (where, and the fields an
 * issue form is prefilled with), cancelled, or why not.
 *
 * Three outcomes and not a boolean, because an earlier save path returned
 * `true` whenever nothing threw and then told the user their report had been
 * saved when they had cancelled the dialog. A caller that cannot tell
 * "cancelled" from "written" cannot describe either one.
 */
export type BundleSaveResult =
  | { ok: true; path: string; name: string; title: string; version: string; os: ReportOs }
  | { ok: false; cancelled: true }
  | { ok: false; error: string }

/** One thing the person did, from the window to the trace. See renderer lib/actionTrace.ts. */
export interface UiAction {
  a: 'click' | 'input' | 'select' | 'toggle' | 'key' | 'nav' | 'modal' | 'toast' | 'console' | 'drop'
  target?: string
  where?: string
  value?: string | boolean
  hidden?: boolean
  length?: number
  key?: string
  to?: string
  kind?: string
  level?: string
  message?: string
  count?: number
}
