import { create } from 'zustand'
import { bridgeHas } from '../lib/bridge'
import { compareVersions, type ReleaseNote } from '../../../shared/whatsNew'

/**
 * "What's new" (shared/whatsNew.ts): shown once on the first launch after an
 * update, and from Settings › About & Updates whenever asked.
 *
 * The last version this install ran is kept in browser storage. A fresh
 * install has none and is not shown anything: the first run has its own
 * screen, and every release so far is new to it. An install that predates
 * this record but has been set up already is shown the version it is on.
 */
const LAST_KEY = 'pmf-ops.whatsNew.lastVersion'
/** Written by the first-run screen and the walkthrough (store/onboarding.ts). */
const SET_UP_KEYS = ['pmf-ops.onboarding.setup', 'pmf-ops.onboarding.seen']

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* worst case: the notes are offered once more */
  }
}

interface WhatsNewState {
  open: boolean
  /** The version updated from; null shows `to` alone. */
  from: string | null
  to: string | null
  /** Null while loading or when GitHub could not be reached (`failed`). */
  notes: ReleaseNote[] | null
  failed: boolean
  /** Opened by the launch check rather than by a click: it waits its turn behind other dialogs. */
  automatic: boolean
  show: (from: string | null, to: string, automatic?: boolean) => void
  close: () => void
  /** Records this version, and shows its notes when it is newer than the last one run. */
  checkOnLaunch: (current: string) => void
}

export const useWhatsNew = create<WhatsNewState>((set, get) => ({
  open: false,
  from: null,
  to: null,
  notes: null,
  failed: false,
  automatic: false,

  show: (from, to, automatic = false) => {
    set({ open: true, from, to, notes: null, failed: false, automatic })
    const u = window.pmfOps?.updater
    if (!bridgeHas(u, 'releaseNotes')) {
      set({ failed: true })
      return
    }
    void u!
      .releaseNotes(from, to)
      .then((notes) => {
        if (get().to !== to) return
        set(notes === null ? { failed: true } : { notes })
      })
      .catch(() => {
        if (get().to === to) set({ failed: true })
      })
  },

  close: () => set({ open: false, automatic: false }),

  checkOnLaunch: (current) => {
    const last = read(LAST_KEY)
    write(LAST_KEY, current)
    if (last === null) {
      if (SET_UP_KEYS.some((k) => read(k) !== null)) get().show(null, current, true)
      return
    }
    if (compareVersions(current, last) > 0) get().show(last, current, true)
  }
}))
