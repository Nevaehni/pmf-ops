import { create } from 'zustand'
import { useApp } from './app'
import { historyLimitSetting } from '../lib/historyLimit'

/**
 * What was copied in this app, most recent first, so text copied a minute ago
 * is still there after something else has been copied over it.
 *
 * MEMORY ONLY, and deliberately so. A terminal selection can hold a password a
 * server printed, a token, a private key cat'ed to the screen. Written to disk,
 * every one of those would outlive the session in a file nobody thinks to
 * clear. Here it lives exactly as long as the app does, the Clipboard view can
 * delete any entry or all of them, and Settings can switch recording off.
 *
 * Only what the app itself copies is recorded, never what other programs put on
 * the system clipboard: reading the clipboard in the background is the thing a
 * clipboard manager does and an SSH client should not. And nothing copied from
 * the vault is ever offered to this store: callers copying secrets do not use
 * `copyText`.
 */
export interface ClipEntry {
  id: number
  text: string
  at: number
  /** Where it came from: a server or shell name, or a place in the app. */
  origin: string
  /** The tab it was copied in, when it was copied in one. */
  tabId?: string
  /** The pane it was copied in, for "copied here" filtering. */
  paneId?: string
}

/** The old fixed cap, kept for callers that need a number without settings. */
export const CLIP_HISTORY_MAX = 50
/** Past this a single entry is kept in part: a whole scrollback is not a clip. */
export const CLIP_ENTRY_MAX_CHARS = 100_000

interface ClipHistoryState {
  entries: ClipEntry[]
  record: (e: Omit<ClipEntry, 'id' | 'at'>) => void
  remove: (id: number) => void
  clear: () => void
}

let nextId = 0

export const useClipHistory = create<ClipHistoryState>((set) => ({
  entries: [],
  record: (e) =>
    set((s) => {
      const text = e.text.length > CLIP_ENTRY_MAX_CHARS ? e.text.slice(0, CLIP_ENTRY_MAX_CHARS) : e.text
      if (!text.trim()) return {}
      // The same text again moves to the top rather than being listed twice:
      // copy-on-select fires once per selection, and re-selecting one word to
      // be sure is not a second clip.
      const rest = s.entries.filter((x) => x.text !== text)
      return {
        // Settings → Terminal → Entries to keep, in total for the clipboard.
        entries: [{ ...e, text, id: ++nextId, at: Date.now() }, ...rest].slice(
          0,
          historyLimitSetting(useApp.getState().settings)
        )
      }
    }),
  remove: (id) => set((s) => ({ entries: s.entries.filter((x) => x.id !== id) })),
  clear: () => set({ entries: [] })
}))
