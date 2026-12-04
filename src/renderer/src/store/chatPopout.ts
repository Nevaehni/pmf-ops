import { create } from 'zustand'
import { useApp } from './app'
import { toast } from './toast'
import { t } from '../lib/i18n'
import { openPopoutWindow, savePopoutBounds } from '../lib/popoutWindow'

/**
 * The Chat in a window of its own, so it can stay open (and on top) while the
 * main window shows a terminal, a server or anything else.
 *
 * The conversation is not moved or reloaded: the same ChatPanel, with the same
 * store behind it, is rendered into the window through a portal (ChatWindow).
 * The Chat page in the main window says where it went while it is out.
 */
export const CHAT_FRAME = 'pmf-popout-chat'
const BOUNDS_KEY = 'pmf.popout.chat.bounds'

interface ChatPopoutState {
  win: Window | null
  popOut: () => void
  popIn: () => void
  /** Bring the window forward, from the main window. */
  show: () => void
}

export const useChatPopout = create<ChatPopoutState>((set, get) => ({
  win: null,
  popOut: () => {
    const open = get().win
    if (open && !open.closed) {
      open.focus()
      return
    }
    const win = openPopoutWindow({
      frameName: CHAT_FRAME,
      title: t('chat.popout.windowTitle'),
      boundsKey: BOUNDS_KEY,
      fallback: { w: 560, h: 760 },
      bodyClass: 'popout-chat'
    })
    if (!win) {
      toast(t('panel.popout.blocked'), 'error')
      return
    }
    const host = win.document.createElement('div')
    host.id = 'pmf-popout-chat'
    win.document.body.append(host)
    // Closed with the window's own X, or by the OS.
    win.addEventListener('pagehide', () => {
      if (get().win === win) {
        savePopoutBounds(BOUNDS_KEY, win)
        set({ win: null })
      }
    })
    // The main window stays where it is; its Chat page now says where the
    // Chat went, and any other page is one click away.
    set({ win })
  },
  popIn: () => {
    const { win } = get()
    if (!win) return
    set({ win: null })
    if (!win.closed) {
      savePopoutBounds(BOUNDS_KEY, win)
      win.close()
    }
    useApp.getState().setActivity('chat')
  },
  show: () => {
    const { win } = get()
    if (win && !win.closed) win.focus()
  }
}))
