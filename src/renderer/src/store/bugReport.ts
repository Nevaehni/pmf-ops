import { create } from 'zustand'
import { useApp } from './app'
import { toast } from './toast'
import { t } from '../lib/i18n'
import { noteStartingPage } from '../lib/actionTrace'
import { issueBody, parseTrace, suggestTitle } from '../../../shared/bugTimeline'
import type { DebugBundle, IssueResult } from '../../../shared/debug'

/**
 * A bug report in progress, held outside the panel so it carries on while the
 * person keeps working. The panel (components/common/ReportBugModal.tsx) is a
 * floating window, not a dialog: it stays open in a corner while they
 * reproduce the problem.
 *
 *   idle       describing and/or recording
 *   preparing  the recording is stopped and the report built (and drafted by
 *              the person's own AI, when they asked for that)
 *   ready      the report is shown, with its title, ready to send
 *   sending    being filed as a GitHub issue
 *   sent       filed; `result` has the link
 *
 * Typing is optional. Record, do the thing, Stop is a complete report: the
 * recording says what was clicked, typed and shown, and what failed.
 */
export type BugPhase = 'idle' | 'preparing' | 'ready' | 'sending' | 'sent'

export interface BugPosition {
  x: number
  y: number
}

const POS_KEY = 'pmf-ops.bugReport.position'
const AI_KEY = 'pmf-ops.bugReport.useAi'

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}
function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* lasts this run */
  }
}

interface BugReportState {
  open: boolean
  minimized: boolean
  /** Null: the bottom-right corner. */
  position: BugPosition | null
  phase: BugPhase
  description: string
  title: string
  useAi: boolean
  draft: string | null
  bundle: DebugBundle | null
  /** Why the AI could not draft; the report is still sendable without it. */
  aiError: string | null
  error: string | null
  result: IssueResult | null
  /** When the recording started, for the timer. */
  recordingSince: number | null

  show: () => void
  hide: () => void
  setMinimized: (m: boolean) => void
  setPosition: (p: BugPosition | null) => void
  setDescription: (d: string) => void
  setTitle: (title: string) => void
  setUseAi: (on: boolean) => void
  startRecording: () => void
  stopRecording: () => void
  /** Stop the recording and build the report. */
  prepare: () => Promise<void>
  send: () => Promise<void>
  /** Back to describing, keeping the words. */
  edit: () => void
  reset: () => void
}

const recording = (): boolean => useApp.getState().settings.debugLogEnabled === true

function setRecording(on: boolean): void {
  if (recording() !== on) useApp.getState().setSettings({ debugLogEnabled: on })
}

export const useBugReport = create<BugReportState>((set, get) => ({
  open: false,
  minimized: false,
  position: read<BugPosition | null>(POS_KEY, null),
  phase: 'idle',
  description: '',
  title: '',
  useAi: read<boolean>(AI_KEY, false),
  draft: null,
  bundle: null,
  aiError: null,
  error: null,
  result: null,
  recordingSince: null,

  show: () => set({ open: true, minimized: false }),
  hide: () => set({ open: false }),
  setMinimized: (minimized) => set({ minimized }),
  setPosition: (position) => {
    set({ position })
    write(POS_KEY, position)
  },
  setDescription: (description) => set({ description }),
  setTitle: (title) => set({ title }),
  setUseAi: (useAi) => {
    set({ useAi })
    write(AI_KEY, useAi)
  },

  startRecording: () => {
    setRecording(true)
    set({ recordingSince: Date.now(), result: null, error: null })
    // Main turns the trace on when the setting reaches it; the first page is
    // noted once it has.
    setTimeout(noteStartingPage, 400)
  },

  stopRecording: () => {
    setRecording(false)
    set({ recordingSince: null })
  },

  prepare: async () => {
    if (get().phase === 'preparing') return
    const api = window.pmfOps?.debug
    // Stopping is the moment the person finished reproducing.
    get().stopRecording()
    set({ phase: 'preparing', draft: null, aiError: null, error: null, result: null })
    let bundle: DebugBundle | null = null
    let draft: string | null = null
    let aiError: string | null = null
    if (get().useAi && api?.aiDraft) {
      const engine = useApp.getState().settings.aiCommandEngine === 'codex' ? 'codex' : 'claude'
      const choice = useApp.getState().settings.aiCommandChoice?.[engine] ?? {}
      const r = await api.aiDraft({ engine, description: get().description, ...choice }).catch((err: unknown) => ({
        ok: false as const,
        error: String(err),
        bundle: null as DebugBundle | null
      }))
      bundle = r.bundle
      if (r.ok) draft = r.draft
      else aiError = r.error
    }
    if (!bundle) bundle = (await api?.build?.().catch(() => null)) ?? null
    // Withdrawn while it ran.
    if (get().phase !== 'preparing') return
    if (!bundle) {
      set({ phase: 'idle', error: t('ui.reportBug.notCollected') })
      return
    }
    const title = get().title.trim() || suggestTitle(get().description, parseTrace(bundle.trace ?? []))
    set({ phase: 'ready', bundle, draft, aiError, title })
    if (!get().open || get().minimized) {
      toast(t('ui.reportBug.readyToast'), 'ok', { label: t('ui.reportBug.review'), run: () => get().show() })
    }
  },

  send: async () => {
    const { bundle, title, description, draft } = get()
    const api = window.pmfOps?.debug
    if (!bundle || !api?.createIssue || get().phase === 'sending') return
    set({ phase: 'sending', error: null })
    const r = await api
      .createIssue({ title: title.trim(), description, draft })
      .catch((err: unknown): IssueResult => ({ ok: false, reason: 'failed', error: String(err) }))
    if (get().phase !== 'sending') return
    if (r.ok) {
      set({ phase: 'sent', result: r })
      return
    }
    set({ phase: 'ready', result: r, error: r.error })
  },

  edit: () => set({ phase: 'idle', bundle: null, draft: null, aiError: null, error: null, result: null }),

  reset: () =>
    set({
      phase: 'idle',
      description: '',
      title: '',
      draft: null,
      bundle: null,
      aiError: null,
      error: null,
      result: null
    })
}))

/** The report as it is posted, from the same function main posts it with. */
export function reportBody(s: Pick<BugReportState, 'description' | 'draft' | 'bundle'>): string {
  if (!s.bundle) return ''
  return issueBody({
    description: s.description,
    draft: s.draft,
    version: s.bundle.version,
    os: s.bundle.os,
    events: parseTrace(s.bundle.trace ?? []),
    bundleText: s.bundle.text
  })
}

/** What is saved to a file when GitHub cannot be reached: the same report. */
export function reportText(s: Pick<BugReportState, 'description' | 'draft' | 'bundle' | 'title'>): string {
  return `# ${s.title.trim() || 'Bug report'}\n\n${reportBody(s)}`
}
