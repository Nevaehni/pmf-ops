import { useEffect, useState } from 'react'
import { Bot } from 'lucide-react'
import { Modal } from '../common/Modal'
import { useApp } from '../../store/app'
import { toast } from '../../store/toast'
import { queueTerminalInput } from '../../lib/terminalInput'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import type { HandoffAgent, HandoffMode } from '../../../../shared/agentHandoff'
import type { LocalShell } from '../../../../shared/local'

export interface AgentBrief {
  serverId: string
  /** The alert, in a few words. */
  summary: string
  units?: string[]
}

/** The shell the agent runs in: the default one, unless it is WSL, which
 *  cannot run the Windows launcher. */
export function pickHandoffShell(shells: LocalShell[]): LocalShell | null {
  const usable = shells.filter((s) => s.kind !== 'wsl')
  return usable.find((s) => s.isDefault) ?? usable[0] ?? null
}

/**
 * Hand an alert to Claude Code or Codex.
 *
 * The agent gets a new OpsMaxx session in Read only or Ask first, for this
 * server's workspace only, and starts in a new local terminal. The profile is
 * what stops it changing anything: Read only refuses changes, and Ask first
 * puts each one in front of you to approve.
 */
export function AskAgentDialog({ brief, onClose }: { brief: AgentBrief; onClose: () => void }): React.JSX.Element {
  const t = useT()
  const server = useApp((s) => s.servers.find((x) => x.id === brief.serverId))
  const workspace = useApp((s) => s.workspaces.find((w) => w.id === server?.workspaceId))
  const shells = useApp((s) => s.localShells)
  const refreshLocalShells = useApp((s) => s.refreshLocalShells)
  const [agent, setAgent] = useState<HandoffAgent>('claude')
  const [mode, setMode] = useState<HandoffMode>('ask')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void refreshLocalShells()
  }, [refreshLocalShells])

  const shell = pickHandoffShell(shells)
  const bridge = window.opsmaxx?.aiMcp?.startHandoff
  const blocked = !server || !workspace ? t('monitor.askAgent.noServer') : !shell ? t('monitor.askAgent.noShell') : !bridge ? t('monitor.askAgent.unsupported') : null

  const start = async (): Promise<void> => {
    if (!server || !workspace || !shell || !bridge) return
    setBusy(true)
    setError(null)
    try {
      const result = await bridge({
        agent,
        mode,
        workspaceId: workspace.id,
        shellKind: shell.kind,
        brief: { server: server.name, workspace: workspace.name, summary: brief.summary, units: brief.units }
      })
      if (!result.ok) {
        setError(result.error)
        return
      }
      const app = useApp.getState()
      // The terminal opens in the alert's workspace, beside the server.
      if (app.activeId() !== workspace.id) app.setWorkspace(workspace.id)
      useApp.getState().openLocal(shell)
      const st = useApp.getState()
      const pane = st.activeTabId ? st.panes[st.activeTabId]?.panes[0] : undefined
      if (pane) queueTerminalInput(pane.id, result.command + '\r')
      toast(mode === 'ask' ? t('monitor.askAgent.startedAsk') : t('monitor.askAgent.startedReadOnly'), 'ok')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={t('monitor.askAgent.title')}
      subtitle={server ? `${server.name}: ${brief.summary}` : brief.summary}
      onClose={onClose}
      footerNote={
        error ? <span className="field-hint danger">{error}</span> : blocked ? <span className="field-hint">{blocked}</span> : null
      }
      confirm={{
        label: busy ? t('monitor.askAgent.starting') : t('monitor.askAgent.start'),
        onClick: () => void start(),
        disabled: busy || blocked !== null
      }}
    >
      <div className="field">
        <span className="field-label">{t('monitor.askAgent.agent')}</span>
        <div className="segment" role="radiogroup" aria-label={t('monitor.askAgent.agent')}>
          {(['claude', 'codex'] as const).map((a) => (
            <button
              key={a}
              role="radio"
              aria-checked={agent === a}
              className={clsx('seg-btn', agent === a && 'active')}
              onClick={() => setAgent(a)}
            >
              <Bot size={13} /> {a === 'claude' ? t('monitor.askAgent.claude') : t('monitor.askAgent.codex')}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <span className="field-label">{t('monitor.askAgent.profile')}</span>
        <div className="segment" role="radiogroup" aria-label={t('monitor.askAgent.profile')}>
          {(['ask', 'readOnly'] as const).map((m) => (
            <button
              key={m}
              role="radio"
              aria-checked={mode === m}
              className={clsx('seg-btn', mode === m && 'active')}
              onClick={() => setMode(m)}
            >
              {m === 'ask' ? t('shared.mcp.mode.ask.label') : t('shared.mcp.mode.readOnly.label')}
            </button>
          ))}
        </div>
        <span className="field-hint">
          {mode === 'ask' ? t('monitor.askAgent.askHint') : t('monitor.askAgent.readOnlyHint')}
        </span>
      </div>

      <p className="s-desc">{t('monitor.askAgent.how', { workspace: workspace?.name ?? '' })}</p>
    </Modal>
  )
}
