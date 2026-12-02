import { create } from 'zustand'

/** Whether the AI command bar is open over the terminal. Not persisted. */
export const useAiCommand = create<{ open: boolean; toggle: () => void; close: () => void; show: () => void }>((set) => ({
  open: false,
  toggle: () => set((s) => ({ open: !s.open })),
  close: () => set({ open: false }),
  show: () => set({ open: true })
}))
