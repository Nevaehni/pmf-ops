import { useEffect } from 'react'
import { useApp } from '../store/app'
import { usePopout } from '../store/popout'
import { useAgentActivity } from '../store/agentActivity'
import { liveTerminal, runVisibly, screenText } from '../lib/terminalRegistry'
import { panePosition } from '../../../shared/panePosition'
import { blockState, blockText } from '../lib/commandBlocks'

/** The most output kept per command for read_terminal; the end, where errors are. */
const COMMAND_OUTPUT_MAX = 4000

/**
 * Answers main's questions about terminals, for the MCP terminal tools.
 *
 * Main has already checked the session, the scope and the policy, and has the
 * approval if one was needed. This only does what was asked, on SSH terminals
 * only: local shells are never listed or touched from here.
 */
type Request =
  | { kind: 'list' }
  | { kind: 'read'; terminal: string; lines: number; commands?: number }
  | { kind: 'run'; terminal: string; command: string; waitMs: number; agent: string }
  | { kind: 'open'; serverId: string; agent: string }
  | { kind: 'arrange'; action: string; terminal: string; agent: string }

/** The SSH pane with this id, and the tab holding it. */
function findPane(paneId: string): { tabId: string; serverId: string } | null {
  const s = useApp.getState()
  for (const [tabId, tp] of Object.entries(s.panes)) {
    const pane = tp.panes.find((p) => p.id === paneId)
    if (pane) return pane.target.kind === 'ssh' ? { tabId, serverId: pane.target.serverId } : null
  }
  return null
}

export async function handleBridgeRequest(req: Request): Promise<unknown> {
  const s = useApp.getState()
  const activity = useAgentActivity.getState()
  switch (req.kind) {
    case 'list': {
      // Every tab but a desktop, because an SSH pane can be dropped into a
      // local tab and still be the user's terminal on that server. Only the
      // SSH panes are listed: local shells are never reachable from here.
      const out: unknown[] = []
      const popped = usePopout.getState().tabId
      for (const tab of s.tabs) {
        if (tab.kind === 'rdp') continue
        const tp = s.panes[tab.id]
        const panes = tp?.panes ?? []
        panes.forEach((pane, index) => {
          if (pane.target.kind !== 'ssh') return
          const t = liveTerminal(pane.id)
          const focused = (tp?.activePaneId ?? tab.id) === pane.id
          out.push({
            terminal: pane.id,
            tab: tab.title,
            tabId: tab.id,
            serverId: pane.target.serverId,
            live: !!t,
            active: s.activeTabId === tab.id && focused,
            focused,
            tabShown: s.activeTabId === tab.id,
            poppedOut: popped === tab.id,
            pane: index + 1,
            panes: panes.length,
            arrangement: tp?.direction ?? 'v',
            position: panePosition(tp?.direction ?? 'v', panes.length, index),
            busy: t?.prompt().running ?? false
          })
        })
      }
      return out
    }
    case 'read': {
      if (!findPane(req.terminal)) return { ok: false, error: 'No such terminal.' }
      const t = liveTerminal(req.terminal)
      if (!t) return { ok: false, error: 'That terminal is not connected.' }
      if (!req.commands) return { ok: true, text: screenText(t.term, req.lines) }
      // The commands the shell reported (OSC 133), newest last. Absent, not
      // empty, when the shell reports none: "no commands" would be untrue.
      const tracker = t.blocks?.()
      const all = tracker?.commands() ?? []
      const commands = tracker && all.length
        ? all.slice(-req.commands).map((b) => {
            const { command, output } = blockText(t.term, b)
            const state = blockState(b)
            return {
              command,
              exit: b.exit ?? null,
              running: state === 'running',
              ms: b.startedAt !== undefined && b.endedAt !== undefined ? b.endedAt - b.startedAt : null,
              output: output.length > COMMAND_OUTPUT_MAX ? output.slice(-COMMAND_OUTPUT_MAX) : output,
              truncated: output.length > COMMAND_OUTPUT_MAX
            }
          })
        : undefined
      return { ok: true, text: screenText(t.term, req.lines), commands }
    }
    case 'run': {
      const where = findPane(req.terminal)
      if (!where) return { ok: false, error: 'No such terminal.' }
      const t = liveTerminal(req.terminal)
      if (!t) return { ok: false, error: 'That terminal is not connected.' }
      activity.mark(where.tabId, req.agent)
      const r = await runVisibly(t, req.command, req.waitMs)
      activity.mark(where.tabId, req.agent)
      return r
    }
    case 'open': {
      const before = new Set(s.tabs.map((t) => t.id))
      s.newSession(req.serverId)
      const after = useApp.getState()
      const tab = after.tabs.find((t) => !before.has(t.id))
      if (!tab) return { ok: false, error: 'A terminal could not be opened on that server.' }
      activity.mark(tab.id, req.agent)
      return { ok: true, terminal: after.panes[tab.id]?.panes[0]?.id ?? tab.id }
    }
    case 'arrange': {
      const where = findPane(req.terminal)
      if (!where) return { ok: false, error: 'No such terminal.' }
      activity.mark(where.tabId, req.agent)
      const tp = s.panes[where.tabId]
      switch (req.action) {
        case 'focus':
          s.setActiveTab(where.tabId)
          s.setActivePane(where.tabId, req.terminal)
          s.setTabView(where.tabId, 'terminal')
          return { ok: true }
        case 'split-right':
        case 'split-down': {
          const before = new Set(tp?.panes.map((p) => p.id))
          s.setTabView(where.tabId, 'terminal')
          s.splitPane(where.tabId, req.action === 'split-right' ? 'v' : 'h', { kind: 'ssh', serverId: where.serverId })
          const added = useApp.getState().panes[where.tabId]?.panes.find((p) => !before.has(p.id))
          return added ? { ok: true, terminal: added.id } : { ok: false, error: 'That tab cannot take another pane.' }
        }
        case 'close':
          if ((tp?.panes.length ?? 1) > 1) s.closePane(where.tabId, req.terminal)
          else s.closeTab(where.tabId)
          return { ok: true }
        case 'pop-out':
          s.setTabView(where.tabId, 'terminal')
          usePopout.getState().popOut(where.tabId)
          return { ok: true }
        case 'put-back':
          if (usePopout.getState().tabId === where.tabId) usePopout.getState().popIn()
          return { ok: true }
      }
      return { ok: false, error: 'Unknown arrangement.' }
    }
  }
}

export function useTerminalBridge(): void {
  useEffect(() => {
    const bridge = window.pmfOps?.terminalBridge
    if (!bridge) return
    return bridge.onRequest(({ id, request }) => {
      void handleBridgeRequest(request as Request)
        .catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }))
        .then((result) => bridge.reply(id, result))
    })
  }, [])
}
