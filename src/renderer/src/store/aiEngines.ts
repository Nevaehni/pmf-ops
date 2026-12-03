import { create } from 'zustand'
import { useApp } from './app'

/**
 * Which of the supported agent CLIs this computer has, and the one to use.
 *
 * The command helper and the bug report used to assume Claude Code unless
 * Settings said Codex, so a person with only Codex got "Claude Code was not
 * found" on their first question. Now the engine is the one they chose if it
 * is installed, else the one that is installed. Asked of main
 * (aiCommand:engines), which looks on the PATH without starting either.
 */
export type Engine = 'claude' | 'codex'
export const ENGINES: readonly Engine[] = ['claude', 'codex']
export const ENGINE_LABEL: Record<Engine, string> = { claude: 'Claude Code', codex: 'Codex' }

export type Installed = Record<Engine, boolean>

/**
 * The engine to run. `saved` is the person's own choice, `installed` what was
 * found (null until main answered: then the choice, or Claude Code, as before).
 */
export function effectiveEngine(saved: Engine | undefined, installed: Installed | null): Engine {
  if (!installed) return saved ?? 'claude'
  if (saved && installed[saved]) return saved
  return ENGINES.find((e) => installed[e]) ?? saved ?? 'claude'
}

interface AiEnginesState {
  installed: Installed | null
  checking: boolean
  load: (fresh?: boolean) => Promise<void>
}

export const useAiEngines = create<AiEnginesState>((set, get) => ({
  installed: null,
  checking: false,
  load: async (fresh = false) => {
    const api = window.pmfOps?.aiCommand
    if (!api?.engines || get().checking) return
    set({ checking: true })
    const installed = await api.engines(fresh).catch(() => null)
    set({ checking: false, ...(installed ? { installed } : {}) })
  }
}))

/** The engine to run now, as a hook. */
export function useEngine(): Engine {
  const saved = useApp((s) => s.settings.aiCommandEngine)
  const installed = useAiEngines((s) => s.installed)
  return effectiveEngine(saved, installed)
}

/** The same, outside React. */
export function currentEngine(): Engine {
  return effectiveEngine(useApp.getState().settings.aiCommandEngine, useAiEngines.getState().installed)
}
