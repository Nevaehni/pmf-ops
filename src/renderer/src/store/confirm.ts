import { create } from 'zustand'

/**
 * "Are you sure?" from anywhere, answered by one dialog (`ConfirmHost`).
 *
 * For deletes that had no question at all, and for bulk actions, where the
 * same question should read the same everywhere: what will go, how many, and
 * what will not be touched. Resolves false on Cancel, Escape or a click
 * outside, so a caller only has to check the answer.
 */

export interface ConfirmRequest {
  title: string
  /** What happens, in a sentence. */
  message?: string
  /** The names it applies to, listed under the message. Long lists are cut with a count. */
  items?: string[]
  confirmLabel: string
  /** A red button, with the focus on Cancel. Default true: this exists for deletes. */
  destructive?: boolean
}

interface ConfirmState {
  request: ConfirmRequest | null
  resolve: ((ok: boolean) => void) | null
  ask: (r: ConfirmRequest) => Promise<boolean>
  answer: (ok: boolean) => void
}

export const useConfirm = create<ConfirmState>((set, get) => ({
  request: null,
  resolve: null,
  ask: (request) =>
    new Promise<boolean>((resolve) => {
      // A second question while one is open replaces it: the first is answered no.
      get().resolve?.(false)
      set({ request, resolve })
    }),
  answer: (ok) => {
    get().resolve?.(ok)
    set({ request: null, resolve: null })
  }
}))

export const confirmAction = (r: ConfirmRequest): Promise<boolean> => useConfirm.getState().ask(r)
