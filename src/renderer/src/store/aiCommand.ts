import { create } from 'zustand'

export type HelperMode = 'command' | 'chat'

/**
 * Whether the AI command helper is open over the terminal, and in which mode.
 * Not persisted: it opens on Command after a restart, the mode it is for.
 */
export const useAiCommand = create<{
  open: boolean
  mode: HelperMode
  toggle: () => void
  close: () => void
  show: () => void
  setMode: (mode: HelperMode) => void
}>((set) => ({
  open: false,
  mode: 'command',
  toggle: () => set((s) => ({ open: !s.open })),
  close: () => set({ open: false }),
  show: () => set({ open: true }),
  setMode: (mode) => set({ mode })
}))
