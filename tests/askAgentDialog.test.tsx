// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { AskAgentDialog, pickHandoffShell } from '../src/renderer/src/components/monitor/AskAgentDialog'
import { useApp } from '../src/renderer/src/store/app'
import { takeTerminalInput } from '../src/renderer/src/lib/terminalInput'
import type { LocalShell } from '../src/shared/local'

const zsh: LocalShell = { id: 'zsh', label: 'zsh', kind: 'posix', path: '/bin/zsh', args: [], isDefault: true }

let startHandoff: ReturnType<typeof vi.fn>

beforeEach(() => {
  startHandoff = vi.fn().mockResolvedValue({ ok: true, sessionId: 'sess-1', command: "sh '/tmp/x/launch.sh'" })
  stubBridge({ aiMcp: { startHandoff }, local: { shells: () => Promise.resolve([zsh]) } } as never)
  useApp.setState({
    workspaces: [{ id: 'w1', name: 'Prod', color: 'green', hidden: false, locked: false, hasPassword: false }],
    activeWorkspaceId: 'w1',
    servers: [{ id: 's1', workspaceId: 'w1', name: 'web-1', host: '10.0.0.1' }],
    localShells: [zsh],
    refreshLocalShells: () => Promise.resolve(),
    tabs: [],
    panes: {},
    activeTabId: null
  } as never)
})

describe('handing an alert to an agent', () => {
  it('asks for Ask first by default, and types the launcher into a new terminal', async () => {
    const u = userEvent.setup()
    const onClose = vi.fn()
    render(<AskAgentDialog brief={{ serverId: 's1', summary: 'apache2 failed', units: ['apache2.service'] }} onClose={onClose} />)
    await u.click(screen.getByRole('button', { name: 'Start agent' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(startHandoff).toHaveBeenCalledWith({
      agent: 'claude',
      mode: 'ask',
      workspaceId: 'w1',
      shellKind: 'posix',
      brief: { server: 'web-1', workspace: 'Prod', summary: 'apache2 failed', units: ['apache2.service'] }
    })
    const st = useApp.getState()
    const pane = st.panes[st.activeTabId!].panes[0]
    expect(takeTerminalInput(pane.id)).toBe("sh '/tmp/x/launch.sh'\r")
    expect(takeTerminalInput(pane.id)).toBeNull()
  })

  it('offers only Read only and Ask first', () => {
    render(<AskAgentDialog brief={{ serverId: 's1', summary: 'x' }} onClose={() => undefined} />)
    const radios = screen.getAllByRole('radio').map((r) => r.textContent?.trim())
    expect(radios).toEqual(['Claude Code', 'Codex', 'Ask first', 'Read only'])
  })

  it('does not pick a WSL shell', () => {
    const wsl: LocalShell = { ...zsh, id: 'wsl', kind: 'wsl', isDefault: true }
    const pwsh: LocalShell = { ...zsh, id: 'pwsh', kind: 'pwsh', isDefault: false }
    expect(pickHandoffShell([wsl, pwsh])?.id).toBe('pwsh')
    expect(pickHandoffShell([wsl])).toBeNull()
  })
})
