import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  Tray: vi.fn(),
  nativeImage: { createFromPath: vi.fn(), createEmpty: vi.fn() }
}))
vi.mock('../src/main/services/locale', () => ({ mt: (k: string) => k }))

import {
  markQuitting,
  resetTrayForTests,
  revealWindow,
  hideMinimizedToTray,
  backOnTaskbar,
  shouldHideOnClose,
  shouldHideOnMinimize
} from '../src/main/services/tray'

/**
 * "Minimize to the notification area", and closing to it.
 *
 * The one thing that must never go wrong here is a quit that hides instead of
 * quitting: the updater's quit-and-install would then leave the old version
 * running with the new one waiting forever, and Quit in the tray menu would do
 * nothing at all.
 */

const on = { minimizeToTray: true, closeToTray: true }
const off = { minimizeToTray: false, closeToTray: false }

describe('what a close or a minimize does', () => {
  beforeEach(() => resetTrayForTests())

  it('hides only when asked to', () => {
    expect(shouldHideOnClose(on)).toBe(true)
    expect(shouldHideOnMinimize(on)).toBe(true)
    expect(shouldHideOnClose(off)).toBe(false)
    expect(shouldHideOnMinimize(off)).toBe(false)
    expect(shouldHideOnClose({ minimizeToTray: true, closeToTray: false })).toBe(false)
  })

  it('never turns a real quit into a hide', () => {
    markQuitting()
    expect(shouldHideOnClose(on)).toBe(false)
    expect(shouldHideOnMinimize(on)).toBe(false)
  })
})

describe('bringing the window back', () => {
  const fakeWindow = (state: { minimized: boolean; visible: boolean }) => ({
    isDestroyed: () => false,
    isMinimized: () => state.minimized,
    isVisible: () => state.visible,
    restore: vi.fn(() => (state.minimized = false)),
    show: vi.fn(() => (state.visible = true)),
    focus: vi.fn()
  })

  it('shows a window hidden to the tray, which focus alone would leave hidden', () => {
    const w = fakeWindow({ minimized: false, visible: false })
    revealWindow(w as never)
    expect(w.show).toHaveBeenCalled()
    expect(w.focus).toHaveBeenCalled()
  })

  it('restores a minimized one', () => {
    const w = fakeWindow({ minimized: true, visible: true })
    revealWindow(w as never)
    expect(w.restore).toHaveBeenCalled()
    expect(w.focus).toHaveBeenCalled()
  })

  it('restores a window minimized to the tray even though, hidden, it no longer reports minimized', async () => {
    vi.useFakeTimers()
    const state = { minimized: true, visible: true }
    const w = { ...fakeWindow(state), hide: vi.fn(() => ((state.visible = false), (state.minimized = false))) }
    hideMinimizedToTray(w as never)
    vi.runAllTimers()
    vi.useRealTimers()
    expect(w.hide).toHaveBeenCalled()
    revealWindow(w as never)
    expect(w.show).toHaveBeenCalled()
    expect(w.restore).toHaveBeenCalled()
    expect(w.focus).toHaveBeenCalled()
  })

  describe('on Windows', () => {
    const platform = process.platform
    beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }))
    afterEach(() => Object.defineProperty(process, 'platform', { value: platform }))

    const winWindow = () => {
      const state = { minimized: true, visible: true, skip: false }
      return {
        state,
        ...fakeWindow(state),
        hide: vi.fn(),
        setSkipTaskbar: vi.fn((v: boolean) => (state.skip = v)),
        setAlwaysOnTop: vi.fn()
      }
    }

    it('keeps a window minimized to the tray minimized, never hidden, only off the taskbar', () => {
      vi.useFakeTimers()
      const w = winWindow()
      hideMinimizedToTray(w as never)
      vi.runAllTimers()
      vi.useRealTimers()
      // Hiding a frameless window that was minimized is what left it unclickable.
      expect(w.hide).not.toHaveBeenCalled()
      expect(w.state.skip).toBe(true)
      revealWindow(w as never)
      expect(w.state.skip).toBe(false)
      expect(w.restore).toHaveBeenCalled()
      expect(w.show).not.toHaveBeenCalled()
      expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true)
      expect(w.focus).toHaveBeenCalled()
    })

    it('puts it back on the taskbar when it is restored some other way', () => {
      const w = winWindow()
      hideMinimizedToTray(w as never)
      backOnTaskbar(w as never)
      expect(w.state.skip).toBe(false)
      // A window that never went to the tray is left alone.
      const other = winWindow()
      backOnTaskbar(other as never)
      expect(other.setSkipTaskbar).not.toHaveBeenCalled()
    })
  })

  it('does nothing without a window', () => {
    expect(() => revealWindow(null)).not.toThrow()
  })
})
