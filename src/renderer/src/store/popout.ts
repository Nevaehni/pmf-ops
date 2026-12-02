import { create } from 'zustand'

export interface PopoutRect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * The terminal tab floating over the app, if any.
 *
 * Not in the app store: nothing about it is worth persisting except where the
 * window was last put, which is a per-device convenience kept in localStorage.
 * The tab's own pane container is what floats, so the terminal and its session
 * are never remounted by popping out or back.
 */
interface PopoutState {
  tabId: string | null
  rect: PopoutRect
  popOut: (tabId: string) => void
  popIn: () => void
  setRect: (rect: PopoutRect) => void
}

const KEY = 'pmf.popout.rect'
export const POPOUT_MIN = { w: 320, h: 180 }

function defaultRect(): PopoutRect {
  const vw = typeof window === 'undefined' ? 1280 : window.innerWidth
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight
  const w = Math.min(640, Math.max(POPOUT_MIN.w, vw - 80))
  const h = Math.min(380, Math.max(POPOUT_MIN.h, vh - 80))
  return { x: vw - w - 32, y: vh - h - 48, w, h }
}

/** Keep at least the header on screen, whatever the window was resized to. */
export function clampRect(r: PopoutRect, vw: number, vh: number): PopoutRect {
  const w = Math.min(Math.max(r.w, POPOUT_MIN.w), Math.max(POPOUT_MIN.w, vw))
  const h = Math.min(Math.max(r.h, POPOUT_MIN.h), Math.max(POPOUT_MIN.h, vh))
  const x = Math.min(Math.max(r.x, 0), Math.max(0, vw - w))
  const y = Math.min(Math.max(r.y, 0), Math.max(0, vh - 32))
  return { x, y, w, h }
}

function loadRect(): PopoutRect {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<PopoutRect> | null
    if (raw && [raw.x, raw.y, raw.w, raw.h].every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return raw as PopoutRect
    }
  } catch {
    /* storage unavailable */
  }
  return defaultRect()
}

export const usePopout = create<PopoutState>((set) => ({
  tabId: null,
  rect: defaultRect(),
  popOut: (tabId) => set({ tabId, rect: clampRect(loadRect(), window.innerWidth, window.innerHeight) }),
  popIn: () => set({ tabId: null }),
  setRect: (rect) => {
    set({ rect })
    try {
      localStorage.setItem(KEY, JSON.stringify(rect))
    } catch {
      /* storage unavailable */
    }
  }
}))
