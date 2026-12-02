import { Menu, Tray, nativeImage } from 'electron'
import type { BrowserWindow, NativeImage } from 'electron'
import { mt } from './locale'

/**
 * The notification-area icon, for minimizing and closing to it.
 *
 * Asked for as "minimize to the notification area". Closing to it matters at
 * least as much: PMF Ops's background checks, alerts and samplers run in the
 * renderer, so a window closed the ordinary way stops all of them, and the only
 * way to keep them running used to be leaving a window open on the taskbar.
 *
 * The icon exists only while one of the two options is on. Without either,
 * nothing here runs and the window behaves exactly as it always has.
 */

export interface TrayBehaviour {
  minimizeToTray: boolean
  closeToTray: boolean
}

let tray: Tray | null = null
let quitting = false
let hintShown = false

/**
 * Set once a real quit has begun, so the close handler stops turning closes
 * into hides. Every quit passes through `before-quit`, including the updater's
 * quit-and-install and Quit in the tray menu.
 */
export function markQuitting(): void {
  quitting = true
}

/** Whether a close of the main window should hide it instead. */
export function shouldHideOnClose(prefs: TrayBehaviour): boolean {
  return prefs.closeToTray && !quitting
}

/** Whether a minimize of the main window should hide it instead. */
export function shouldHideOnMinimize(prefs: TrayBehaviour): boolean {
  return prefs.minimizeToTray && !quitting
}

/** Bring the window back from wherever it went: hidden, minimized or behind. */
export function revealWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  const fromTray = minimizedToTray.has(win)
  backOnTaskbar(win)
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  // Elsewhere a window minimized to the tray was hidden, and a hidden window
  // reports isMinimized() false, so it is restored after it is shown.
  if (fromTray || win.isMinimized()) win.restore()
  // Windows hands the foreground only to a window that is topmost for a
  // moment; focus() alone flashes the taskbar button instead.
  if (process.platform === 'win32') {
    win.setAlwaysOnTop?.(true)
    win.setAlwaysOnTop?.(false)
  }
  win.moveTop?.()
  win.focus()
  // The page was hidden while minimized; make sure it repaints and takes
  // input again rather than showing the last frame it drew.
  win.webContents?.invalidate?.()
  win.webContents?.focus?.()
}

const minimizedToTray = new WeakSet<BrowserWindow>()

/**
 * Send a window that was just minimized to the tray.
 *
 * On Windows it stays minimized and only leaves the taskbar. Hiding it, as
 * every other platform does, is what froze it: the main window has no OS
 * frame, and a frameless window that was minimized, hidden and shown again
 * came back painted but taking no clicks, still held as minimized or with the
 * whole page treated as its title bar. A minimized window that is restored is
 * the most ordinary thing Windows does, so nothing is left to go wrong.
 *
 * Elsewhere it is hidden, a tick later so the minimize finishes first.
 */
export function hideMinimizedToTray(win: BrowserWindow): void {
  minimizedToTray.add(win)
  if (process.platform === 'win32') {
    win.setSkipTaskbar(true)
    return
  }
  setImmediate(() => {
    if (!win.isDestroyed()) win.hide()
  })
}

/**
 * The window is back, however it came back: the tray, Alt+Tab, a second
 * launch. Main calls this on `restore` as well, so a window restored some
 * other way never stays off the taskbar.
 */
export function backOnTaskbar(win: BrowserWindow): void {
  if (!minimizedToTray.has(win)) return
  minimizedToTray.delete(win)
  if (process.platform === 'win32' && !win.isDestroyed()) win.setSkipTaskbar(false)
}

function trayImage(iconPath: string | undefined): NativeImage {
  const image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  if (image.isEmpty()) return image
  // The app icon is large; a tray slot is 16 points. Windows and Linux scale a
  // 32px image down cleanly on a high-DPI screen, and macOS wants 16.
  return image.resize({ width: process.platform === 'darwin' ? 16 : 32, height: process.platform === 'darwin' ? 16 : 32 })
}

/**
 * Create or remove the icon to match the preferences.
 *
 * `getWindow` rather than a window: the main window can be rebuilt (macOS's
 * activate after a close), and the menu must reach whichever one is current.
 */
export function syncTray(
  prefs: TrayBehaviour,
  getWindow: () => BrowserWindow | null,
  quit: () => void,
  iconPath: string | undefined
): void {
  const wanted = prefs.minimizeToTray || prefs.closeToTray
  if (!wanted) {
    tray?.destroy()
    tray = null
    return
  }
  if (tray && !tray.isDestroyed()) return
  tray = new Tray(trayImage(iconPath))
  tray.setToolTip('PMF Ops')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: mt('main.tray.show'), click: () => revealWindow(getWindow()) },
      { type: 'separator' },
      { label: mt('main.tray.quit'), click: quit }
    ])
  )
  // One click opens it, the way every Windows notification-area app does. On
  // macOS a click opens the menu instead, which is that platform's convention.
  if (process.platform !== 'darwin') tray.on('click', () => revealWindow(getWindow()))
}

/**
 * Say once per run, the first time a close is turned into a hide, where the
 * app went. Without it the first close looks like a quit that did not happen,
 * or like a crash.
 */
export function noteHiddenToTray(): void {
  if (hintShown || !tray || tray.isDestroyed()) return
  hintShown = true
  if (process.platform !== 'win32') return
  try {
    tray.displayBalloon({
      title: 'PMF Ops',
      content: mt('main.tray.stillRunning'),
      iconType: 'info'
    })
  } catch {
    // A balloon is a courtesy; a platform that refuses one loses nothing.
  }
}

/** Tests only. */
export function resetTrayForTests(): void {
  tray = null
  quitting = false
  hintShown = false
}
