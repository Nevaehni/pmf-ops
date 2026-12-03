import { create } from 'zustand'
import { useApp } from './app'
import { currentEngine } from './aiEngines'
import { toast } from './toast'
import { t } from '../lib/i18n'
import { noteStartingPage } from '../lib/actionTrace'
import type { ReportOs } from '../../../shared/debug'

/**
 * A bug report in progress, held outside the panel so it carries on while the
 * person keeps working. The panel (components/common/BugReportPanel.tsx) is a
 * floating window, not a dialog: it stays open in a corner while they
 * reproduce the problem.
 *
 *   editing    describing and/or recording. The recording has its own state
 *              (below), and none of it changes which fields are on screen.
 *   preparing  the recording is stopped, the person's own AI writes a summary
 *              when they asked for one, and the .zip is built and saved
 *   saved      the .zip is on disk; `saved` says where
 *
 * Nothing is sent anywhere. The report is a .zip the person saves and sends to
 * the maintainer, so it needs no GitHub account or token.
 *
 * The recording is the debug trace (main/services/debugLog.ts), switched by the
 * `debugLogEnabled` setting: on while recording; afterwards the file stays on
 * disk until it is discarded, re-recorded or deleted in Settings.
 */
export type BugPhase = 'editing' | 'preparing' | 'saved'

export interface BugPosition {
  x: number
  y: number
}

/** A stopped recording that is on disk. */
export interface RecordedInfo {
  events: number
  /** How long it ran, when this run of the app saw it start and stop. */
  ms: number | null
}

export interface SavedBundle {
  path: string
  name: string
  title: string
  version: string
  os: ReportOs
}

const POS_KEY = 'pmf-ops.bugReport.position'
const AI_KEY = 'pmf-ops.bugReport.useAi'
const INCLUDE_KEY = 'pmf-ops.bugReport.includeRecording'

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
  /** While preparing: the person's AI is writing its summary. */
  drafting: boolean
  description: string
  expected: string
  /** Let the person's own Claude Code or Codex write a summary into the report. */
  useAi: boolean
  /** Put the recorded steps and the debug log in the bundle. */
  includeRecording: boolean
  /** When the recording started, for the timer. */
  recordingSince: number | null
  /** A stopped recording on disk, or null when there is none. */
  recorded: RecordedInfo | null
  /** Why the last attempt did not save. Shown in the footer, not as a new row. */
  error: string | null
  /** Why the AI could not write its summary; the report was saved without one. */
  aiError: string | null
  saved: SavedBundle | null

  show: () => void
  hide: () => void
  setMinimized: (m: boolean) => void
  setPosition: (p: BugPosition | null) => void
  setDescription: (d: string) => void
  setExpected: (e: string) => void
  setUseAi: (on: boolean) => void
  setIncludeRecording: (on: boolean) => void
  /** Ask main whether a recording is running or on disk. */
  refreshRecording: () => Promise<void>
  startRecording: () => void
  stopRecording: () => Promise<void>
  /** Throw the recording away. */
  discardRecording: () => Promise<void>
  /** Throw it away and start a new one. */
  rerecord: () => Promise<void>
  /** Stop the recording, build the .zip and ask where to save it. */
  prepare: () => Promise<void>
  showInFolder: () => Promise<void>
  /** From the saved screen back to the form, with everything still in it. */
  back: () => void
  /** Clear the form for the next report. The recording stays until discarded. */
  reset: () => void
}

const recordingOn = (): boolean => useApp.getState().settings.debugLogEnabled === true

function setRecording(on: boolean): void {
  if (recordingOn() !== on) useApp.getState().setSettings({ debugLogEnabled: on })
}

const debugApi = (): NonNullable<Window['pmfOps']>['debug'] | undefined => window.pmfOps?.debug

export const useBugReport = create<BugReportState>((set, get) => ({
  open: false,
  minimized: false,
  position: read<BugPosition | null>(POS_KEY, null),
  phase: 'editing',
  drafting: false,
  description: '',
  expected: '',
  useAi: read<boolean>(AI_KEY, false),
  includeRecording: read<boolean>(INCLUDE_KEY, true),
  recordingSince: null,
  recorded: null,
  error: null,
  aiError: null,
  saved: null,

  show: () => {
    set({ open: true, minimized: false })
    void get().refreshRecording()
  },
  hide: () => set({ open: false }),
  setMinimized: (minimized) => set({ minimized }),
  setPosition: (position) => {
    set({ position })
    write(POS_KEY, position)
  },
  setDescription: (description) => set({ description }),
  setExpected: (expected) => set({ expected }),
  setUseAi: (useAi) => {
    set({ useAi })
    write(AI_KEY, useAi)
  },
  setIncludeRecording: (includeRecording) => {
    set({ includeRecording })
    write(INCLUDE_KEY, includeRecording)
  },

  refreshRecording: async () => {
    if (recordingOn()) {
      // Running since before this run of the app (a reproduction that needed
      // a restart): the timer starts from now rather than not at all.
      if (get().recordingSince === null) set({ recordingSince: Date.now() })
      return
    }
    if (get().recorded) return
    const status = await debugApi()
      ?.status?.()
      .catch(() => null)
    if (status && !status.enabled && status.bytes > 0 && !recordingOn()) set({ recorded: { events: status.events, ms: null } })
  },

  startRecording: () => {
    // A new recording replaces the old one: main clears the file on start.
    setRecording(true)
    set({ recordingSince: Date.now(), recorded: null, error: null })
    // Main turns the trace on when the setting reaches it; the first page is
    // noted once it has.
    setTimeout(noteStartingPage, 400)
  },

  stopRecording: async () => {
    if (!recordingOn()) return
    const since = get().recordingSince
    setRecording(false)
    const ms = since === null ? null : Date.now() - since
    set({ recordingSince: null, recorded: { events: 0, ms } })
    const status = await debugApi()
      ?.status?.()
      .catch(() => null)
    // Still the same recording: nothing restarted it while this was asked.
    if (status && !recordingOn() && get().recorded) set({ recorded: { events: status.events, ms } })
  },

  discardRecording: async () => {
    setRecording(false)
    set({ recordingSince: null, recorded: null })
    await debugApi()
      ?.delete?.()
      .catch(() => {})
  },

  rerecord: async () => {
    await get().discardRecording()
    get().startRecording()
  },

  prepare: async () => {
    if (get().phase === 'preparing') return
    const api = debugApi()
    if (!api?.saveBundle) {
      set({ error: t('ui.reportBug.notCollected') })
      return
    }
    // Pressing it is the moment the person finished reproducing.
    await get().stopRecording()
    const { useAi, description, expected, includeRecording, recorded } = get()
    set({ phase: 'preparing', drafting: false, error: null, aiError: null })

    let draft: string | null = null
    let aiError: string | null = null
    if (useAi && api.aiDraft) {
      set({ drafting: true })
      const engine = currentEngine()
      const choice = useApp.getState().settings.aiCommandChoice?.[engine] ?? {}
      const words = [description.trim(), expected.trim() ? `Expected instead: ${expected.trim()}` : ''].filter(Boolean).join('\n\n')
      const r = await api
        .aiDraft({ engine, description: words, ...choice })
        .catch((err: unknown) => ({ ok: false as const, error: String(err) }))
      if (r.ok) draft = r.draft
      else aiError = r.error
      // Withdrawn while it ran.
      if (get().phase !== 'preparing') return
      set({ drafting: false })
    }

    const res = await api
      .saveBundle({ title: '', description, expected, draft, include: { recording: includeRecording && recorded !== null } })
      .catch((err: unknown) => ({ ok: false as const, error: String(err) }))
    if (get().phase !== 'preparing') return
    if (res.ok) {
      const { path, name, title, version, os } = res
      set({ phase: 'saved', saved: { path, name, title, version, os }, aiError })
      return
    }
    set({ phase: 'editing', drafting: false })
    if ('cancelled' in res) toast(t('ui.reportBug.cancelled'), 'info')
    else set({ error: t('ui.reportBug.saveFailed', { error: res.error }) })
  },

  showInFolder: async () => {
    const shown = await debugApi()
      ?.revealBundle?.()
      .catch(() => false)
    if (!shown) toast(t('ui.reportBug.fileGone'), 'error')
  },

  back: () => set({ phase: 'editing', error: null }),

  reset: () =>
    set({
      phase: 'editing',
      drafting: false,
      description: '',
      expected: '',
      error: null,
      aiError: null,
      saved: null
    })
}))
