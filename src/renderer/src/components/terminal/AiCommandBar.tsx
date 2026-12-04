import { useEffect, useRef, useState } from 'react'
import { Copy, CornerDownLeft, Loader2, RefreshCw, Sparkles, X } from 'lucide-react'
import { useApp } from '../../store/app'
import { useAiCommand } from '../../store/aiCommand'
import { ENGINES, ENGINE_LABEL, useAiEngines, useEngine, type Engine } from '../../store/aiEngines'
import { AiModelSelects, useAiModels } from '../settings/AiModelPicker'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'
import { focusPane } from '../panel/PaneLayer'
import type { Tab } from '../../types'
import { currentFocusTarget } from '../../lib/focusTarget'

/**
 * Describe a task, get one shell command back, insert it or copy it.
 *
 * Runs the user's own Claude Code or Codex in main (services/aiCommand.ts).
 * Insert types the command into the tab's active terminal without Enter, so
 * running it is still the user's keypress.
 */
export function AiCommandBar({ tab }: { tab: Tab }): React.JSX.Element | null {
  const t = useT()
  const open = useAiCommand((s) => s.open)
  const close = useAiCommand((s) => s.close)
  const engine = useEngine()
  const installed = useAiEngines((s) => s.installed)
  const checking = useAiEngines((s) => s.checking)
  const loadEngines = useAiEngines((s) => s.load)
  const setSettings = useApp((s) => s.setSettings)
  const [request, setRequest] = useState('')
  const [busy, setBusy] = useState(false)
  const [command, setCommand] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    // Which CLIs are here, each time it opens: one may have been installed
    // since. Cached in main, so this is a PATH walk at most.
    void loadEngines()
  }, [open, loadEngines])

  if (!open || tab.kind === 'rdp') return null
  const engineName = ENGINE_LABEL[engine]
  const none = installed !== null && !installed.claude && !installed.codex
  // Installed ones, plus the one in use when main has not answered yet.
  const offered = ENGINES.filter((e) => (installed ? installed[e] : e === engine))
  const paneId = (): string => useApp.getState().panes[tab.id]?.activePaneId ?? tab.id

  const dismiss = (): void => {
    close()
    focusPane(paneId())
  }

  const ask = async (): Promise<void> => {
    if (!request.trim() || busy || none) return
    setBusy(true)
    setError(null)
    setCommand(null)
    // The FOCUSED pane's shell and OS: a tab opened on a Linux server can
    // hold a PowerShell pane beside it, and the command has to fit the pane
    // it will be typed into.
    const focus = currentFocusTarget(tab.id)
    const shell = focus?.kind === 'local' ? focus.shell : undefined
    const os = focus?.kind === 'local' ? navigatorOs() : focus?.server?.os || 'Linux'
    const r = await window.pmfOps?.aiCommand?.suggest({
      engine,
      ...(useApp.getState().settings.aiCommandChoice?.[engine] ?? {}),
      request,
      os,
      shell: shell?.label,
      cwd: useApp.getState().tabCwd[paneId()]
    })
    setBusy(false)
    if (!r) return
    if (r.ok) setCommand(r.command)
    else setError(r.error)
  }

  const insert = (): void => {
    if (!command) return
    const session = useApp.getState().tabSession[paneId()]
    if (!session) {
      toast(t('panel.history.noSession'), 'error')
      return
    }
    if (currentFocusTarget(tab.id)?.kind === 'local') window.pmfOps?.local?.write(session, command)
    else window.pmfOps?.ssh?.write(session, command)
    setCommand(null)
    setRequest('')
    dismiss()
  }

  return (
    <div className="ai-command" role="dialog" aria-label={t('terminal.aiCommand.label')}>
      <div className="ai-command-row">
        {busy ? <Loader2 size={15} className="spin" aria-hidden /> : <Sparkles size={15} aria-hidden />}
        <input
          ref={inputRef}
          className="ai-command-input"
          placeholder={t('terminal.aiCommand.placeholder')}
          aria-label={t('terminal.aiCommand.label')}
          value={request}
          onChange={(e) => setRequest(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') dismiss()
            else if (e.key === 'Enter') {
              e.preventDefault()
              if (command && !e.shiftKey) insert()
              else void ask()
            }
          }}
        />
        <button className="icon-btn" title={t('common.close')} aria-label={t('common.close')} onClick={dismiss}>
          <X size={14} />
        </button>
      </div>
      {none ? (
        <div className="ai-command-controls">
          <span className="ai-command-note">{t('terminal.aiCommand.noEngine')}</span>
          <button
            type="button"
            className="btn sm"
            disabled={checking}
            onClick={() => void loadEngines(true)}
          >
            {checking ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />} {t('terminal.aiCommand.checkAgain')}
          </button>
        </div>
      ) : (
        <div className="ai-command-controls">
          <select
            className="select ai-command-select"
            aria-label={t('terminal.aiCommand.engineTitle')}
            title={t('terminal.aiCommand.engineTitle')}
            value={engine}
            disabled={busy}
            onChange={(e) => setSettings({ aiCommandEngine: e.target.value as Engine })}
          >
            {offered.map((e) => (
              <option key={e} value={e}>
                {ENGINE_LABEL[e]}
              </option>
            ))}
          </select>
          <EngineModels key={engine} engine={engine} />
        </div>
      )}
      {busy && <div className="ai-command-note">{t('terminal.aiCommand.asking', { engine: engineName })}</div>}
      {error && <div className="ai-command-note danger">{error}</div>}
      {command && (
        <div className="ai-command-result">
          <code className="ai-command-cmd">{command}</code>
          <button className="btn sm primary" onClick={insert} title={t('terminal.aiCommand.insertTitle')}>
            <CornerDownLeft size={13} /> {t('terminal.aiCommand.insert')}
          </button>
          <button
            className="btn sm"
            onClick={() => void navigator.clipboard.writeText(command).then(() => toast(t('panel.history.copied'), 'ok'))}
          >
            <Copy size={13} /> {t('panel.history.copy')}
          </button>
        </div>
      )}
    </div>
  )
}

/** The model and effort for the engine in use; keyed by engine so each loads its own list. */
function EngineModels({ engine }: { engine: Engine }): React.JSX.Element {
  const state = useAiModels(engine)
  return <AiModelSelects state={state} compact showRefresh={false} />
}

/** This computer's OS, named the way a command needs it. */
function navigatorOs(): string {
  const p = navigator.userAgent
  if (/Windows/i.test(p)) return 'Windows'
  if (/Mac OS X|Macintosh/i.test(p)) return 'macOS'
  return 'Linux'
}
