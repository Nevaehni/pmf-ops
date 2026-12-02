import { describe, expect, it } from 'vitest'
import { useApp } from '../src/renderer/src/store/app'
import { handleBridgeRequest } from '../src/renderer/src/hooks/useTerminalBridge'

/**
 * The window's half of the MCP terminal tools never offers a local shell.
 * Main only ever asks about terminals it was told about, but a pane id is
 * just a string: the window must refuse a local one on its own.
 */
describe('the terminal bridge in the window', () => {
  useApp.setState({
    tabs: [
      { id: 'tab-ssh', kind: 'ssh', workspaceId: 'ws', serverId: 's1', title: 'Web01', view: 'terminal' },
      { id: 'tab-local', kind: 'local', shellId: 'bash', title: 'bash', view: 'terminal' }
    ] as never,
    panes: {
      'tab-ssh': { panes: [{ id: 'pane-ssh', target: { kind: 'ssh', serverId: 's1' } }], activePaneId: 'pane-ssh' },
      'tab-local': { panes: [{ id: 'pane-local', target: { kind: 'local', shellId: 'bash' } }], activePaneId: 'pane-local' }
    } as never
  })

  it('lists server terminals only', async () => {
    const list = (await handleBridgeRequest({ kind: 'list' })) as { terminal: string }[]
    expect(list.map((t) => t.terminal)).toEqual(['pane-ssh'])
  })

  it('will not read, type into or rearrange a local shell', async () => {
    expect(await handleBridgeRequest({ kind: 'read', terminal: 'pane-local', lines: 10 })).toMatchObject({ ok: false })
    expect(
      await handleBridgeRequest({ kind: 'run', terminal: 'pane-local', command: 'id', waitMs: 1000, agent: 'x' })
    ).toMatchObject({ ok: false })
    expect(
      await handleBridgeRequest({ kind: 'arrange', action: 'close', terminal: 'pane-local', agent: 'x' })
    ).toMatchObject({ ok: false })
    expect(useApp.getState().tabs.some((t) => t.id === 'tab-local')).toBe(true)
  })
})
