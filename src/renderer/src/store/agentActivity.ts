import { create } from 'zustand'

/**
 * Which tabs an AI agent is working in right now, through the MCP terminal
 * tools. Marked on each agent action and cleared after a quiet spell, so the
 * indicator means "recently and still", not "once".
 */
interface AgentActivity {
  byTab: Record<string, { agent: string; at: number }>
  mark: (tabId: string, agent: string) => void
}

export const AGENT_QUIET_MS = 20_000
const timers = new Map<string, ReturnType<typeof setTimeout>>()

export const useAgentActivity = create<AgentActivity>((set) => ({
  byTab: {},
  mark: (tabId, agent) => {
    set((s) => ({ byTab: { ...s.byTab, [tabId]: { agent, at: Date.now() } } }))
    clearTimeout(timers.get(tabId))
    timers.set(
      tabId,
      setTimeout(() => {
        timers.delete(tabId)
        set((s) => {
          const next = { ...s.byTab }
          delete next[tabId]
          return { byTab: next }
        })
      }, AGENT_QUIET_MS)
    )
  }
}))
