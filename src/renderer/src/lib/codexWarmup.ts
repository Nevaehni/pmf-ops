import { useApp } from '../store/app'
import { useCodexChat } from '../store/codexChat'

/** After the window is up and the first paint is done: never on the way to it. */
export const WARMUP_DELAY_MS = 5000

/**
 * Starts Codex in the background a few seconds after launch, so the Chat tab
 * and the command helper open on an answer instead of a spinner. The same
 * start the Chat tab makes (account, conversations, models), only earlier.
 *
 * Only when Settings → Terminal → Start Codex in the background is on, and
 * only when main says it would do any good: Codex installed, not already
 * running, and the MCP server already on. Warming up never switches the MCP
 * server on; the first real use of Chat does, as it always has. A failure is
 * logged and the first real use starts Codex the normal way.
 */
export function scheduleCodexWarmup(delay = WARMUP_DELAY_MS): () => void {
  const timer = setTimeout(() => {
    if (useApp.getState().settings.codexWarmup === false) return
    const a = window.pmfOps?.codexChat
    if (!a?.canWarmUp) return
    void a
      .canWarmUp()
      .then(async (ok) => {
        if (!ok) return
        // The Chat's Codex, then the read-only one behind the command helper.
        await useCodexChat.getState().init()
        await window.pmfOps?.codexHelper?.start()
      })
      .catch((err: unknown) => console.warn('[codex] background start failed:', err))
  }, delay)
  return () => clearTimeout(timer)
}
