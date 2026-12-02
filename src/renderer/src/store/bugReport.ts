import { create } from 'zustand'
import { useApp } from './app'
import { toast } from './toast'
import { t } from '../lib/i18n'
import type { DebugBundle } from '../../../shared/debug'

/**
 * A bug report in progress, outside the dialog so it can finish while the
 * user keeps working. The status-bar bug icon shows the phase; the dialog
 * reads it when reopened.
 *
 *   idle       nothing started
 *   gathering  the user's own AI is drafting from their description
 *   ready      a report is waiting for review (with a draft, or without one)
 *   failed     the AI could not draft; the bundle alone can still be sent
 */
export type BugPhase = 'idle' | 'gathering' | 'ready' | 'failed'

interface BugReportState {
  phase: BugPhase
  description: string
  draft: string | null
  bundle: DebugBundle | null
  error: string | null
  setDescription: (d: string) => void
  /** Draft with the user's AI, in the background. */
  gather: () => Promise<void>
  /** Skip the AI: the diagnostics bundle alone, as before. */
  withoutAi: () => Promise<void>
  reset: () => void
}

function stopRecording(): void {
  const app = useApp.getState()
  // Sending is the moment the user has finished reproducing.
  if (app.settings.debugLogEnabled === true) app.setSettings({ debugLogEnabled: false })
}

const openReport = (): void => useApp.getState().setModal('report-bug')

export const useBugReport = create<BugReportState>((set, get) => ({
  phase: 'idle',
  description: '',
  draft: null,
  bundle: null,
  error: null,
  setDescription: (description) => set({ description }),
  gather: async () => {
    const description = get().description.trim()
    const api = window.opsmaxx?.debug
    if (!description || !api?.aiDraft || get().phase === 'gathering') return
    stopRecording()
    set({ phase: 'gathering', draft: null, bundle: null, error: null })
    const engine = useApp.getState().settings.aiCommandEngine === 'codex' ? 'codex' : 'claude'
    const choice = useApp.getState().settings.aiCommandChoice?.[engine] ?? {}
    const r = await api.aiDraft({ engine, description, ...choice }).catch((err: unknown) => ({
      ok: false as const,
      error: String(err),
      bundle: null
    }))
    // Withdrawn while it ran.
    if (get().phase !== 'gathering') return
    if (r.ok) {
      set({ phase: 'ready', draft: r.draft, bundle: r.bundle })
      if (useApp.getState().modal !== 'report-bug') {
        toast(t('ui.reportBug.readyToast'), 'ok', { label: t('ui.reportBug.review'), run: openReport })
      }
    } else {
      set({ phase: 'failed', error: r.error, bundle: r.bundle })
      if (useApp.getState().modal !== 'report-bug') {
        toast(t('ui.reportBug.failedToast'), 'error', { label: t('ui.reportBug.review'), run: openReport })
      }
    }
  },
  withoutAi: async () => {
    const api = window.opsmaxx?.debug
    if (!api?.build) return
    stopRecording()
    const bundle = get().bundle ?? (await api.build().catch(() => null))
    if (!bundle) {
      set({ phase: 'failed', error: t('ui.reportBug.notCollected') })
      return
    }
    set({ phase: 'ready', draft: null, bundle, error: null })
  },
  reset: () => set({ phase: 'idle', description: '', draft: null, bundle: null, error: null })
}))

/** What is saved and attached: the user's words, the draft, then the diagnostics. */
export function reportText(s: Pick<BugReportState, 'description' | 'draft' | 'bundle'>): string {
  const parts = [`What went wrong\n${s.description.trim() || '(not described)'}`]
  if (s.draft) parts.push(`AI summary (drafted on this computer)\n${s.draft}`)
  if (s.bundle) parts.push(s.bundle.text)
  return parts.join('\n\n---\n\n')
}
