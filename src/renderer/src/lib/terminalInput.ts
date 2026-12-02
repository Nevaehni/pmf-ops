// Text to type into a terminal pane once its shell is up, by pane id.
//
// Held here, in memory, rather than on the tab: tabs are restored at launch,
// and a restored tab must not run its command a second time.
const pending = new Map<string, string>()

export function queueTerminalInput(paneId: string, text: string): void {
  pending.set(paneId, text)
}

/** The queued text, once. */
export function takeTerminalInput(paneId: string): string | null {
  const text = pending.get(paneId)
  pending.delete(paneId)
  return text ?? null
}
