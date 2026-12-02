import { create } from 'zustand'

/**
 * What is being dragged between tabs and panes, while it is.
 *
 * Kept here rather than in `dataTransfer`, which cannot be read during
 * dragover: the drop targets have to know what is coming before the drop, to
 * show where it would land and whether there is room for it.
 */
export type PaneDrag = { kind: 'tab'; tabId: string } | { kind: 'pane'; tabId: string; paneId: string }

interface PaneDragState {
  drag: PaneDrag | null
  start: (drag: PaneDrag) => void
  end: () => void
}

export const usePaneDrag = create<PaneDragState>((set) => ({
  drag: null,
  start: (drag) => set({ drag }),
  end: () => set({ drag: null })
}))

/** The panes a drag would move, in the shape `movePanes` takes. */
export function dragSource(drag: PaneDrag): { tabId: string; paneId?: string } {
  return drag.kind === 'tab' ? { tabId: drag.tabId } : { tabId: drag.tabId, paneId: drag.paneId }
}
