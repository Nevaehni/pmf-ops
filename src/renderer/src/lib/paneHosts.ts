/**
 * The DOM node each pane's terminal renders into, by pane id. One per pane,
 * never reused. PaneLayer renders into them and lends them to slots; a
 * popped-out window borrows them too (store/popout.ts). Kept apart from both
 * so neither imports the other.
 */
const hosts = new Map<string, HTMLDivElement>()

export function hostFor(paneId: string): HTMLDivElement {
  let el = hosts.get(paneId)
  if (!el) {
    el = document.createElement('div')
    el.className = 'pane-host'
    hosts.set(paneId, el)
  }
  return el
}

export function paneHost(paneId: string): HTMLDivElement | undefined {
  return hosts.get(paneId)
}

/** The slot a pane's terminal sits in when it is not popped out. */
export function paneSlot(paneId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.pane-slot[data-pane="${CSS.escape(paneId)}"]`)
}

/** Give a pane's terminal the keyboard, for actions taken outside it. */
export function focusPane(paneId: string): void {
  hosts.get(paneId)?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
}

/** Drop the nodes of panes that no longer exist. Pane ids are never reused. */
export function releaseHostsExcept(live: Set<string>): void {
  for (const id of [...hosts.keys()]) if (!live.has(id)) hosts.delete(id)
}
