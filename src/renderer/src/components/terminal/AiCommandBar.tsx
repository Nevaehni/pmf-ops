import { useEffect, useRef, useState } from 'react'
import { Copy, CornerDownLeft, Loader2, Sparkles, X } from 'lucide-react'
import { useApp } from '../../store/app'
import { useAiCommand } from '../../store/aiCommand'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'
import { focusPane } from '../panel/PaneLayer'
import type { Server, Tab } from '../../types'

/**
 * Describe a task, get one shell command back, insert it or copy it.
 *
 * Runs the user's own Claude Code or Codex in main (services/aiCommand.ts).
 * Insert types the command into the tab's active terminal without Enter, so
 * running it is still the user's keypress.
 */
export function AiCommandBar({ tab, server }: { tab: Tab; server: Server | undefined }): React.JSX.Element | null {
  const t = useT()
  const open = useAiCommand((s) => s.open)
  const close = useAiCommand((s) => s.close)
  const engine = useApp((s) => (s.settings.aiCommandEngine === 'codex' ? 'codex' : 'claude'))
  const localShells = useApp((s) => s.localShells)
  const [request, setRequest] = useState('')
  const [busy, setBusy] = useState(false)
  const [command, setCommand] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  if (!open || tab.kind === 'rdp') return null
  const engineName = engine === 'codex' ? 'Codex' : 'Claude Code'
  const paneId = (): string => useApp.getState().panes[tab.id]?.activePaneId ?? tab.id

  const dismiss = (): void => {
    close()
    focusPane(paneId())
  }

  const ask = async (): Promise<void> => {
    if (!request.trim() || busy) return
    setBusy(true)
    setError(null)
    setCommand(null)
    const shell = tab.kind === 'local' ? localShells.find((sh) => sh.id === tab.shellId) : undefined
    const os = tab.kind === 'local' ? navigatorOs() : server?.os || 'Linux'
    const r = await window.opsmaxx?.aiCommand?.suggest({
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
    if (tab.kind === 'local') window.opsmaxx?.local?.write(session, command)
    else window.opsmaxx?.ssh?.write(session, command)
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
        <span className="ai-command-engine" title={t('terminal.aiCommand.engineTitle')}>
          {engineName}
        </span>
        <button className="icon-btn" title={t('common.close')} aria-label={t('common.close')} onClick={dismiss}>
          <X size={14} />
        </button>
      </div>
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

/** This computer's OS, named the way a command needs it. */
function navigatorOs(): string {
  const p = navigator.userAgent
  if (/Windows/i.test(p)) return 'Windows'
  if (/Mac OS X|Macintosh/i.test(p)) return 'macOS'
  return 'Linux'
}
