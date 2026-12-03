import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { useApp } from '../../store/app'
import { useEngine, type Engine } from '../../store/aiEngines'
import { useT } from '../../lib/i18n'

const NO_CHOICE: { model?: string; effort?: string } = {}

type Model = { id: string; name: string; description?: string; efforts: string[]; defaultEffort?: string }

/**
 * The models one CLI offers, and the saved model and effort for it. The list
 * comes from the CLI itself (main asks it), never from a list kept here: both
 * CLIs change their models more often than this app ships.
 */
export function useAiModels(engine: Engine): {
  models: Model[] | null
  error: string | null
  busy: boolean
  load: (fresh?: boolean) => Promise<void>
  choice: { model?: string; effort?: string }
  set: (next: { model?: string; effort?: string }) => void
} {
  // The raw value, defaulted outside the selector: a `?? {}` inside it is a new
  // object on every read, which the store treats as a change, forever.
  const saved = useApp((s) => s.settings.aiCommandChoice?.[engine])
  const choice = saved ?? NO_CHOICE
  const setSettings = useApp((s) => s.setSettings)
  const [models, setModels] = useState<Model[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(
    async (fresh = false) => {
      const api = window.pmfOps?.aiCommand
      if (!api?.models) return
      setBusy(true)
      setError(null)
      const r = await api.models(engine, fresh).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
      setBusy(false)
      if (r.ok) setModels(r.models)
      else {
        setModels([])
        setError(r.error)
      }
    },
    [engine]
  )
  useEffect(() => {
    setModels(null)
    void load()
  }, [load])

  const set = (next: { model?: string; effort?: string }): void => {
    const all = useApp.getState().settings.aiCommandChoice ?? {}
    setSettings({ aiCommandChoice: { ...all, [engine]: next } })
  }
  return { models, error, busy, load, choice, set }
}

/** The model and effort selects for one CLI, as Settings and the command bar show them. */
export function AiModelSelects({
  state,
  compact = false,
  showRefresh = true
}: {
  /** useAiModels(engine), from the caller, so the list is loaded once. */
  state: ReturnType<typeof useAiModels>
  compact?: boolean
  showRefresh?: boolean
}): React.JSX.Element {
  const t = useT()
  const { models, busy, load, choice, set } = state
  const model = models?.find((m) => m.id === choice.model)
  const efforts = model?.efforts ?? models?.find((m) => m.efforts.length)?.efforts ?? []
  const cls = compact ? 'select sm' : 'select'

  return (
    <>
      <select
        className={cls}
        style={compact ? { maxWidth: 170 } : { width: 200 }}
        aria-label={t('settingsPage.terminal.aiModel.model')}
        title={t('settingsPage.terminal.aiModel.model')}
        value={choice.model ?? ''}
        disabled={models === null}
        onChange={(e) => {
          const next = models?.find((m) => m.id === e.target.value)
          // Keep the effort only where the new model takes it.
          const effort = choice.effort && next?.efforts.includes(choice.effort) ? choice.effort : undefined
          set({ ...(e.target.value ? { model: e.target.value } : {}), ...(effort ? { effort } : {}) })
        }}
      >
        <option value="">{t('settingsPage.terminal.aiModel.default')}</option>
        {models?.map((m) => (
          <option key={m.id} value={m.id} title={m.description}>
            {m.name}
          </option>
        ))}
        {/* A saved model the CLI no longer lists is still shown, not lost. */}
        {choice.model && models && !model && <option value={choice.model}>{choice.model}</option>}
      </select>
      <select
        className={cls}
        style={compact ? { maxWidth: 120 } : { width: 130 }}
        aria-label={t('settingsPage.terminal.aiModel.effort')}
        title={t('settingsPage.terminal.aiModel.effort')}
        value={choice.effort ?? ''}
        disabled={models === null || efforts.length === 0}
        onChange={(e) => set({ ...(choice.model ? { model: choice.model } : {}), ...(e.target.value ? { effort: e.target.value } : {}) })}
      >
        <option value="">{t('settingsPage.terminal.aiModel.defaultEffort')}</option>
        {efforts.map((eff) => (
          <option key={eff} value={eff}>
            {eff}
          </option>
        ))}
      </select>
      {showRefresh && (
        <button
          type="button"
          className="icon-btn"
          title={t('settingsPage.terminal.aiModel.refresh')}
          aria-label={t('settingsPage.terminal.aiModel.refresh')}
          disabled={busy}
          onClick={() => void load(true)}
        >
          {busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
        </button>
      )}
    </>
  )
}

/**
 * Model and reasoning effort for the AI command helper and the bug report,
 * per CLI. Empty means the CLI's own default.
 */
export function AiModelPicker(): React.JSX.Element {
  const t = useT()
  const engine = useEngine()
  const state = useAiModels(engine)

  return (
    <div className="setting-row">
      <div className="s-info">
        <div className="s-title">{t('settingsPage.terminal.aiModel.title')}</div>
        <div className="s-desc">{state.error ?? t('settingsPage.terminal.aiModel.desc')}</div>
      </div>
      <div className="row" style={{ gap: 'var(--sp-2)' }}>
        <AiModelSelects state={state} />
      </div>
    </div>
  )
}
