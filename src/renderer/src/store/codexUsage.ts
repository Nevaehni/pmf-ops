import { create } from 'zustand'
import type { ChatStatus, ChatUsage } from '../../../shared/codexChat'

/**
 * Codex's usage for the rings (status bar, Chat tab, command helper), as main
 * last read it (index.ts: at start, after each answer, every five minutes
 * while focused). Only what Codex reported: null until it has.
 */
interface CodexUsageState {
  usage: ChatUsage | null
  state: ChatStatus['state']
  /** Codex is up and its first reading has not come back yet. */
  reading: boolean
}

export const useCodexUsage = create<CodexUsageState>(() => ({ usage: null, state: 'stopped', reading: false }))

let subscribers = 0
let stop: (() => void) | null = null

async function readNow(): Promise<void> {
  const a = window.pmfOps?.codexChat
  if (!a?.usage) return
  useCodexUsage.setState({ reading: true })
  try {
    const usage = await a.usage(true)
    useCodexUsage.setState((s) => ({ usage: usage ?? s.usage }))
  } catch {
    /* the ring stays as it was */
  } finally {
    useCodexUsage.setState({ reading: false })
  }
}

/** Starts listening, for as long as one ring is on screen. Returns its own stop. */
export function watchCodexUsage(): () => void {
  subscribers++
  if (subscribers === 1) {
    const a = window.pmfOps?.codexChat
    if (a) {
      stop = a.onEvent((e) => {
        if (e.kind === 'usage') useCodexUsage.setState({ usage: e.usage })
        else if (e.kind === 'status') {
          useCodexUsage.setState({ state: e.status.state })
          // Codex stopped: no reading is current any more, and none is coming.
          if (e.status.state !== 'ready') useCodexUsage.setState({ reading: false })
        }
      })
      void a.status().then(({ status }) => {
        useCodexUsage.setState({ state: status.state })
        if (status.state === 'ready') void readNow()
      })
    }
  }
  return () => {
    subscribers--
    if (subscribers === 0) {
      stop?.()
      stop = null
    }
  }
}

/** For tests. */
export function resetCodexUsageForTests(): void {
  stop?.()
  stop = null
  subscribers = 0
  useCodexUsage.setState({ usage: null, state: 'stopped', reading: false })
}
