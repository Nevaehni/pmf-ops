import { create } from 'zustand'

/**
 * Which panes have a place on the page right now: a slot in the grid of the
 * tab that holds them (see components/panel/PaneLayer.tsx).
 *
 * Counted rather than flagged. A pane moving between tabs loses its old slot
 * and gains its new one in the same commit, old first, and a flag would read
 * "gone" in between.
 */
interface PaneSlotsState {
  slots: Record<string, number>
  mount: (paneId: string) => void
  unmount: (paneId: string) => void
}

export const usePaneSlots = create<PaneSlotsState>((set) => ({
  slots: {},
  mount: (paneId) => set((s) => ({ slots: { ...s.slots, [paneId]: (s.slots[paneId] ?? 0) + 1 } })),
  unmount: (paneId) =>
    set((s) => {
      const left = (s.slots[paneId] ?? 0) - 1
      const slots = { ...s.slots }
      if (left > 0) slots[paneId] = left
      else delete slots[paneId]
      return { slots }
    })
}))
