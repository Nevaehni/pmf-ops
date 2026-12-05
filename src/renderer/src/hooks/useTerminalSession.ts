import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal, type IBuffer, type IMarker } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { SearchAddon } from '@xterm/addon-search'
import { useApp } from '../store/app'
import { runShortcut } from './useHotkeys'
import {
  evictPooledConnection,
  useSessionRecovery,
  type RecoveryState
} from './useSessionRecovery'
import { useResolvedTheme } from './useResolvedTheme'
import { resolveScheme, type TerminalScheme } from '../../../shared/terminalTheme'
import { parseOsc133, parseOsc7 } from '../../../shared/shellIntegration'
import { parseOsc52 } from '../../../shared/osc52'
import { NO_PROMPT, applyMark, movementFor, isClickNotDrag, type PromptState } from '../lib/clickToMove'
import { commandAtCursor, isBarePrompt, recordCommand, recordOutput, type ScreenRows } from '../lib/commandCapture'
import { registerTerminal, rowsText } from '../lib/terminalRegistry'
import { CommandBlocks, blockState, stepCommand, type CommandBlock } from '../lib/commandBlocks'
import { findPathLinks, findPortLinks, portLinkFromUrl } from '../../../shared/terminalLinks'
import { openServerPath, openServerPort } from '../lib/terminalActions'
import type { FillSource } from '../../../shared/passwordPrompt'
import type { TerminalTransport } from '../lib/transport'
import type { ClipboardImage } from '../../../shared/ssh'
import { toast } from '../store/toast'
import { recordClip } from '../lib/clipboard'
import { clipOrigin } from '../lib/clipOrigin'
import { openSettings } from '../store/nav'
import { t } from '../lib/i18n'
import { takeTerminalInput } from '../lib/terminalInput'
// `dead` is read by classifyConnectionError, which matches English, and sits beside main's
// own English messages; it stays English and the card shows the translated classification.
import { englishT } from '../../../shared/i18n'

// The xterm primitives live here rather than in TerminalView because the hook
// is their only real consumer; TerminalView imports them back for the demo
// shell. The other direction would be a module cycle.

/**
 * The terminal palette: surface colours from the app's own tokens, the sixteen
 * ANSI slots fixed.
 *
 * All sixteen have to be named. xterm fills any slot this omits from its own
 * defaults, which are not this palette — so listing nine of them did not mean
 * "the rest inherit our styling", it meant seven colours came from somewhere
 * else entirely. Every bright except brightBlack was missing, which is the half
 * of the palette that `ls`, `git status` and most prompts actually reach for.
 *
 * The defaults are GitHub's dark set, matching the normals that were already
 * here, and a program that asks for red gets red in every theme. A theme may
 * still restate a slot as `--ansi-<slot>` in tokens.css -- PMF Ops Light does,
 * because GitHub's dark whites and yellows are unreadable on a light ground.
 * The literal stays as the fallback, so a theme that says nothing keeps it.
 */
/**
 * The product name in the terminal banner, in the theme's accent-as-text colour.
 *
 * It was a fixed ANSI 80, the classic theme's teal, so every other theme opened
 * each session with a teal word. Read from --accent-ink at write time, which is
 * the token that is legible as text on the terminal's ground in every theme.
 */
export function brandBanner(): string {
  const hex = getComputedStyle(document.documentElement).getPropertyValue('--accent-ink').trim()
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return '\x1b[1mPMF Ops\x1b[0m'
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16))
  return `\x1b[1;38;2;${r};${g};${b}mPMF Ops\x1b[0m`
}

/**
 * Undo whatever modes the previous session's programs left switched on.
 *
 * A reconnect reuses the terminal, and a session that dies under a TUI — the
 * laptop slept, the vault locked — never gets to send the TUI's own teardown.
 * Mouse tracking was the visible one: xterm kept reporting every mouse move as
 * `ESC[<35;col;rowM`, the fresh shell's line editor ate the `ESC[<` and typed
 * the rest, and the line filled with `35;90;36M35;90;35M…` until the tab was
 * closed. The same leftovers hid the cursor, kept the alternate screen (no
 * scrollback), and left focus reports and application cursor keys on.
 *
 * DECSTR covers cursor, attributes, scroll region, keypad, cursor keys,
 * bracketed paste and focus reporting, but not mouse tracking or the alternate
 * screen, so those are reset by name. 1047 rather than 1049: 1049 restores a
 * saved cursor, which on the normal screen moves it up over the scrollback.
 */
export const RESET_STALE_MODES = '\x1b[!p\x1b[?1047l\x1b[?9;1000;1002;1003;1006;1016l'

export function themeFromCss(
  schemeId?: string,
  custom?: TerminalScheme[]
): Record<string, string> {
  const css = getComputedStyle(document.documentElement)
  const v = (n: string): string => css.getPropertyValue(n).trim()
  // `brightRed` reads `--ansi-bright-red`, and falls back to the default.
  const ansi = (slot: string, fallback: string): string =>
    v(`--ansi-${slot.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`) || fallback
  const base = {
    background: v('--bg-terminal'),
    foreground: v('--text'),
    cursor: v('--accent'),
    cursorAccent: v('--bg-terminal'),
    selectionBackground: v('--selection-bg'),
    black: ansi('black', '#0b0e14'),
    red: ansi('red', '#f85149'),
    green: ansi('green', '#3fb950'),
    yellow: ansi('yellow', '#d29922'),
    blue: ansi('blue', '#58a6ff'),
    magenta: ansi('magenta', '#a371f7'),
    cyan: ansi('cyan', '#22c7d6'),
    white: ansi('white', '#e6edf3'),
    brightBlack: ansi('brightBlack', '#6b7484'),
    brightRed: ansi('brightRed', '#ff7b72'),
    brightGreen: ansi('brightGreen', '#56d364'),
    brightYellow: ansi('brightYellow', '#e3b341'),
    brightBlue: ansi('brightBlue', '#79c0ff'),
    brightMagenta: ansi('brightMagenta', '#d2a8ff'),
    brightCyan: ansi('brightCyan', '#56d4dd'),
    brightWhite: ansi('brightWhite', '#f0f6fc')
  }

  const scheme = resolveScheme(schemeId, custom)
  if (!scheme) return base

  /**
   * A scheme replaces the sixteen, and its surface colours only if it has them.
   *
   * The split matters: an ANSI-only scheme keeps the app's own background and
   * foreground, so it sits correctly in both light and dark without shipping
   * two variants of itself. A scheme WITH a background is making a deliberate
   * choice about the surface — Solarized Light is not Solarized Dark with a
   * different ground — and overriding that would be worse than honouring it.
   */
  return {
    ...base,
    ...scheme.ansi,
    ...(scheme.background ? { background: scheme.background, cursorAccent: scheme.background } : {}),
    ...(scheme.foreground ? { foreground: scheme.foreground } : {}),
    ...(scheme.cursor ? { cursor: scheme.cursor } : {}),
    ...(scheme.selectionBackground ? { selectionBackground: scheme.selectionBackground } : {})
  }
}

// FitAddon throws "Cannot read properties of undefined (reading 'dimensions')"
// when the host has no layout box (0x0, e.g. a hidden/display:none tab). Only
// fit when the element is actually visible and sized.
export function safeFit(fit: FitAddon, host: HTMLDivElement): void {
  if (host.clientWidth > 0 && host.clientHeight > 0) {
    try {
      fit.fit()
    } catch {
      /* terminal not ready / detached */
    }
  }
}

// Robustly keep the terminal fitted to its container. Fits immediately, on the
// next frame, after a short delay (fonts/layout settle), on every resize, and
// whenever the element transitions hidden -> visible (background tab shown).
export function observeSize(
  fit: FitAddon,
  host: HTMLDivElement,
  onFit?: () => void
): () => void {
  const doFit = (): void => {
    safeFit(fit, host)
    if (host.clientWidth > 0) onFit?.()
  }
  doFit()
  const raf = requestAnimationFrame(doFit)
  const t = setTimeout(doFit, 80)
  const ro = new ResizeObserver(doFit)
  ro.observe(host)
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) doFit()
  })
  io.observe(host)
  return () => {
    cancelAnimationFrame(raf)
    clearTimeout(t)
    ro.disconnect()
    io.disconnect()
  }
}

/** The app's own monospace stack, which an empty `terminalFontFamily` means. */
export function appFontStack(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
}

export function createTerm(
  host: HTMLDivElement,
  fontSize: number,
  schemeId?: string,
  custom?: TerminalScheme[],
  fontFamily?: string,
  cursorBlink?: boolean,
  /** Where a clicked URL goes. Absent: the browser, as the addon does by default. */
  onUrl?: (uri: string) => void
): { term: Terminal; fit: FitAddon; search: SearchAddon } {
  const term = new Terminal({
    // The setting, or the app's stack when it is empty. This read the CSS
    // token unconditionally until issue #35: the Settings dropdown offering
    // four fonts wrote nowhere, so the only font the terminal could ever use
    // was whatever `--font-mono` resolved to.
    fontFamily: fontFamily || appFontStack(),
    fontSize,
    lineHeight: 1.35,
    cursorBlink: cursorBlink !== false,
    allowProposedApi: true,
    theme: themeFromCss(schemeId, custom) as never,
    scrollback: 10000,
    // Room on the scrollbar for the marks of failed commands (command blocks),
    // so a failure far up the scrollback can be seen.
    overviewRulerWidth: 8,
    // A program that captures the mouse — Claude Code, vim, htop — gets every
    // drag, so the terminal never selects. Elsewhere Shift-drag overrides
    // that; on macOS xterm.js has NO override unless this is on, so a Mac
    // user simply could not copy out of such a program. Option-drag now
    // selects, the way it does in iTerm2 and Terminal.app.
    macOptionClickForcesSelection: true
  })
  // Remote programs copy to this machine's clipboard through OSC 52. See
  // shared/osc52.ts for why it is write-only. Disposed with the terminal.
  // The setting is read per sequence, not at creation, so switching it off
  // covers terminals that are already open.
  term.parser.registerOscHandler(52, (data) => {
    if (useApp.getState().settings.terminalOsc52 === false) return true
    const text = parseOsc52(data)
    if (text !== null) window.pmfOps?.clipboard.write(text)
    return true
  })
  const fit = new FitAddon()
  const search = new SearchAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon(onUrl ? (_e, uri) => onUrl(uri) : undefined))
  term.loadAddon(search)
  term.open(host)

  // xterm's default renderer builds DOM nodes for every cell, which is what
  // makes typing feel delayed on a busy screen. The GPU renderer draws to a
  // canvas instead. Loaded after open() because it needs a live element, and
  // guarded so a machine without working WebGL simply keeps the DOM renderer.
  void import('@xterm/addon-webgl')
    .then(({ WebglAddon }) => {
      const webgl = new WebglAddon()
      // A lost context (driver reset, GPU switch) must not leave a dead canvas.
      webgl.onContextLoss(() => webgl.dispose())
      term.loadAddon(webgl)
    })
    .catch(() => {
      /* no WebGL here — the DOM renderer still works */
    })

  safeFit(fit, host)
  return { term, fit, search }
}

// Clipboard (copy-on-select + paste) and terminal-aware shortcut routing.
// Only bindings the user has scoped to a terminal (clipboard, find) or to
// every context (Ctrl+Shift+P etc.) are intercepted; all other control keys —
// Ctrl+C/O/X/A/E/W/K/B and friends — pass through to the shell so nano, vim,
// bash line editing and Ctrl+C all behave normally.
export function setupTerminalUX(
  term: Terminal,
  host: HTMLDivElement,
  onFind?: () => void,
  onConfirmPaste?: (text: string, lines: number) => void,
  /**
   * Offer the clipboard's image to the session, resolving false when there is
   * none. Only passed where an image can be delivered (see
   * TerminalTransport.pasteImage); without it nothing below changes.
   */
  onImage?: () => Promise<boolean>,
  /** The pane this terminal belongs to, so a copy can say where it came from. */
  paneId?: string,
  /** Stepping between commands, where the shell reports them (command blocks). */
  commands?: { prev: () => void; next: () => void }
): () => void {
  const copySel = (): void => {
    const sel = term.getSelection()
    if (!sel) return
    window.pmfOps?.clipboard.write(sel)
    recordClip(sel, { ...clipOrigin(paneId), paneId })
  }
  // Copy-on-select: the same copy, unless Settings switched it off. The first
  // one ever says so once, because text vanishing into the clipboard without a
  // word is a surprise to anyone who has not used PuTTY.
  const copyOnSelect = (): void => {
    const settings = useApp.getState().settings
    if (settings.terminalCopyOnSelect === false || !term.getSelection()) return
    copySel()
    if (settings.copyOnSelectHintSeen !== true) {
      useApp.getState().setSettings({ copyOnSelectHintSeen: true })
      toast(t('terminal.copyOnSelect.hint'), 'info', {
        label: t('terminal.copyOnSelect.settings'),
        run: () => openSettings('terminal', 'settingsPage.terminal.copyOnSelect.title')
      })
    }
  }
  // Every paste goes through here, whatever started it: the shortcut and
  // right-click read the clipboard themselves, and a DOM paste event (the
  // Edit menu, Cmd+V when the shortcut is unbound) hands over its own text.
  const guardedPaste = (t: string): void => {
    // No text may still be a screenshot.
    if (!t) {
      void onImage?.().catch(() => undefined)
      return
    }
    // A pasted block runs line by line the moment it lands. Confirm anything
    // multi-line so a stray paste cannot execute a script on a production box.
    //
    // A LONE \r is a line break too. xterm sends every line break of a paste
    // as a carriage return, which the shell takes as Enter, so "a\rb" runs
    // two commands exactly as "a\nb" does -- and it used to go straight
    // through, because only \n was looked for. One trailing break is still
    // allowed without asking (trimEnd), as it always was: that is a single
    // command copied with its newline.
    const lines = t.split(/\r\n|\r|\n/).filter((l) => l.length > 0)
    const multiline = /[\r\n]/.test(t.trimEnd())
    if (multiline && onConfirmPaste) {
      onConfirmPaste(t, lines.length)
      return
    }
    term.paste(t)
  }
  // Asynchronous: the clipboard is read through main (see the preload). The
  // text still arrives here and nowhere else.
  const paste = (): void => {
    void Promise.resolve(window.pmfOps?.clipboard.read())
      .then((t) => guardedPaste(t ?? ''))
      .catch(() => undefined)
  }

  // The paste EVENT, taken before xterm sees it.
  //
  // xterm listens for 'paste' on its own helper textarea and sends the text
  // straight to the session, so any route that produces a DOM paste event --
  // Edit > Paste from the menu bar, or Cmd+V with the shortcut unbound -- went
  // around the confirmation entirely: "echo one\recho two" ran two commands
  // without a dialog. Captured on the host, which is an ancestor of that
  // textarea, so this runs first; stopping it here means xterm never pastes
  // it, and guardedPaste is the one path that does. term.paste() inside it
  // still brackets the text when the shell asked for bracketed paste.
  const onPasteEvent = (ev: ClipboardEvent): void => {
    ev.preventDefault()
    ev.stopPropagation()
    guardedPaste(ev.clipboardData?.getData('text/plain') ?? '')
  }
  host.addEventListener('paste', onPasteEvent, true)

  // onSelectionChange fires on every mouse move during a drag, and each copy
  // is a clipboard write across IPC to main. Coalesce to
  // the end of the gesture.
  let selTimer: ReturnType<typeof setTimeout> | null = null
  const selDisp = term.onSelectionChange(() => {
    if (selTimer) clearTimeout(selTimer)
    selTimer = setTimeout(copyOnSelect, 120)
  })

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true
    // Every binding — clipboard, find, and the app shortcuts that must win
    // even inside a terminal — resolves through the user's shortcut map.
    // The 'terminal' context is what leaves shell control keys (Ctrl+K,
    // Ctrl+W, Ctrl+L …) untouched, so they still reach the remote host.
    if (
      runShortcut(e, 'terminal', {
        copy: copySel,
        paste,
        find: onFind,
        clear: () => term.clear(),
        prevCommand: commands?.prev,
        nextCommand: commands?.next
      })
    ) {
      e.preventDefault()
      return false
    }
    // Ctrl+V is how Claude Code is asked to take an image -- on macOS too,
    // where Cmd+V is text. Remotely it reads the server's clipboard and finds
    // nothing, so with an image on this one the key offers that instead. With
    // no image it is the plain ^V it always was (vim's block select, a shell's
    // quoted insert), sent a clipboard read later.
    if (onImage && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'v') {
      e.preventDefault()
      const plain = (): void => term.input('\x16')
      void onImage().then((offered) => offered || plain(), plain)
      return false
    }
    return true // everything else goes to the shell
  })

  // Right-click paste (PuTTY / MobaXterm style).
  const onCtx = (ev: MouseEvent): void => {
    ev.preventDefault()
    paste()
  }
  host.addEventListener('contextmenu', onCtx)

  return () => {
    if (selTimer) clearTimeout(selTimer)
    selDisp.dispose()
    host.removeEventListener('contextmenu', onCtx)
    host.removeEventListener('paste', onPasteEvent, true)
  }
}

/**
 * One live terminal bound to one transport.
 *
 * Two properties this hook exists to preserve, both load-bearing:
 *
 *  - the xterm instance outlives the session. It is built once per PANE and
 *    torn down only when the pane changes, so a reconnect keeps the
 *    scrollback — usually the thing you most want to read after a drop.
 *  - a reconnect is a `generation` bump, which re-runs exactly the same code
 *    path as the first connect rather than a second, subtly different one.
 *
 * So the two effects key on two different strings, never on the transport
 * object, which is rebuilt on every render of the component above: the
 * session on `transport.key`, which carries the saved record's revision, and
 * the terminal on `transport.paneKey`, which does not. Editing a server has
 * to redial without costing the user the scrollback of the pane they were
 * reading.
 */
export function useTerminalSession(
  transport: TerminalTransport,
  hostRef: React.RefObject<HTMLDivElement | null>,
  onFind: () => void,
  onConfirmPaste: (text: string, lines: number) => void,
  tabId?: string,
  /**
   * Restored from the last run: do not dial until the user asks.
   *
   * The connect effect below runs on mount, and every tab in the app is mounted
   * at once -- background tabs are hidden, not unmounted. Restoring a window of
   * eight tabs would therefore open eight authenticated sessions because the
   * app launched. `reconnect` is the way out, and it is the same control a
   * dropped connection already offers.
   */
  dormant?: boolean,
  /** Ask before an image is copied to the server. See pasteImage below. */
  onConfirmImage?: (image: ClipboardImage) => void
): {
  termRef: React.RefObject<Terminal | null>
  searchRef: React.RefObject<SearchAddon | null>
  dead: string | null
  reconnect: () => void
  /** The automatic recovery run, when one is under way. */
  recovery: RecoveryState
  cancelRecovery: () => void
  /** Copy a confirmed image to the server and paste its path. */
  pasteImage: (png: Uint8Array) => Promise<void>
  /** This terminal's commands, from the shell's OSC 133 marks. Null until it is built. */
  blocks: CommandBlocks | null
  /** Type a stored secret at a password prompt; main looks it up and writes it. */
  fillSecret: (source: FillSource) => Promise<{ ok: boolean; error?: string }>
} {
  const setTabSession = useApp((s) => s.setTabSession)
  const setTabCwd = useApp((s) => s.setTabCwd)
  const fontSize = useApp((s) => s.settings.terminalFontSize)
  // Not the stored setting, which can be 'system': the concrete mode being
  // painted, so an OS-level flip under 'system' repaints open terminals too.
  const resolvedTheme = useResolvedTheme()
  const terminalScheme = useApp((s) => s.settings.terminalScheme)
  const customSchemes = useApp((s) => s.settings.terminalCustomSchemes)
  const fontFamily = useApp((s) => s.settings.terminalFontFamily)
  const cursorBlink = useApp((s) => s.settings.terminalCursorBlink !== false)
  // Read once at creation like the font size is, then re-applied by the effect
  // below — the session must survive a palette change, not be rebuilt by it.
  const schemeRef = useRef(terminalScheme)
  schemeRef.current = terminalScheme
  const customRef = useRef(customSchemes)
  customRef.current = customSchemes
  const fontFamilyRef = useRef(fontFamily)
  fontFamilyRef.current = fontFamily
  const cursorBlinkRef = useRef(cursorBlink)
  cursorBlinkRef.current = cursorBlink
  // Kept in refs so the zoom effect can reach the live terminal without
  // rebuilding it — recreating would drop the session.
  const termRef = useRef<Terminal | null>(null)
  // Where the shell says its editable input begins, from the OSC 133 marks.
  const promptRef = useRef<PromptState>(NO_PROMPT)
  const [blocks, setBlocks] = useState<CommandBlocks | null>(null)
  const blocksRef = useRef<CommandBlocks | null>(null)
  // Read through a ref so toggling the setting reaches the live listener
  // without rebuilding the terminal and dropping the session.
  const clickToMove = useApp((s) => s.settings.terminalClickToMove === true)
  const clickToMoveRef = useRef(clickToMove)
  clickToMoveRef.current = clickToMove
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const sessionRef = useRef<string | null>(null)

  // Font size is read once at creation; later changes are applied below.
  const initialFontSize = useRef(fontSize)

  // Why the session ended, or null while it is alive. A closed session used to
  // leave a terminal that could not be typed into and could not be brought
  // back — the only way out was closing the tab and opening the server again.
  const [dead, setDead] = useState<string | null>(
    dormant ? t('hooks.terminalSession.restored') : null
  )
  // Bumped to rebuild the session. The effect already tears everything down on
  // cleanup, so a reconnect is the same code path as the first connect.
  const [generation, setGeneration] = useState(0)
  // This session reached `ready`. The unambiguous success signal, and the only
  // one there is: `dead` going null happens the moment an attempt is STARTED,
  // so automatic recovery cannot tell a working session from an in-flight one
  // without it.
  const [online, setOnline] = useState(false)

  // Identity of the PANE, which is deliberately not `transport.key`.
  //
  // `key` carries the saved record's revision so that editing a server
  // redials. Keying the terminal on it too meant an edit also DISPOSED the
  // xterm, and a password rotation silently took the scrollback with it. The
  // session is what an edit invalidates; the pane is not.
  const paneKey = transport.paneKey ?? transport.key

  // The terminal is built once per pane. Rebuilding it on a reconnect would
  // throw away the scrollback, so it deliberately outlives the session.
  const serverShell = transport.serverShell ? transport.serverId : undefined

  useEffect(() => {
    if (!hostRef.current) return
    const { term, fit, search } = createTerm(
      hostRef.current,
      initialFontSize.current,
      schemeRef.current,
      customRef.current,
      fontFamilyRef.current,
      cursorBlinkRef.current,
      serverShell
        ? (uri) => {
            // The server's own localhost: through a tunnel, never this computer's.
            const port = portLinkFromUrl(uri)
            if (port) void openServerPort(serverShell, port)
            else window.open(uri, '_blank')
          }
        : undefined
    )
    termRef.current = term
    const disposeLinks = serverShell && tabId ? registerServerLinks(term, serverShell, tabId) : () => undefined
    fitRef.current = fit
    searchRef.current = search
    const tracker = new CommandBlocks(
      () => term.registerMarker(0),
      () => term.buffer.active.cursorX
    )
    blocksRef.current = tracker
    setBlocks(tracker)
    const disposeUX = setupTerminalUX(
      term,
      hostRef.current,
      () => onFind(),
      (text, lines) => onConfirmPaste(text, lines),
      transport.pasteImage && onConfirmImage
        ? async () => {
            if (!sessionRef.current) return false
            const image = await window.pmfOps?.clipboard.readImage()
            if (!image) return false
            onConfirmImage(image)
            return true
          }
        : undefined,
      tabId,
      { prev: () => stepCommand(term, tracker, -1), next: () => stepCommand(term, tracker, 1) }
    )

    // Report cwd changes to the store (for SFTP follow) if the shell emits
    // OSC 7 on each prompt. Harmless when it doesn't — and a local zsh with
    // add-zsh-hook emits it exactly like a remote one, so this works for local
    // tabs with no extra wiring.
    const oscDisp = term.parser.registerOscHandler(7, (data) => {
      const p = parseOsc7(data)
      if (p && tabId) setTabCwd(tabId, p)
      return true
    })

    /**
     * OSC 133 prompt marks, beside the OSC 7 one and for the same reason: a
     * shell that emits them gets the features that need them, and one that does
     * not is unaffected.
     *
     * `133;B` is the only mark that records a position, and it records where the
     * cursor is when the shell has finished printing its prompt — which is
     * exactly where the user's typing starts, whatever the prompt contains and
     * however many lines it took. Nothing on screen can tell you that, which is
     * why click-to-move without this can only guess.
     *
     * Kept in a ref, not state: it changes on every prompt, and re-rendering the
     * terminal host once per command would be a pointless cost.
     */
    const promptDisp = term.parser.registerOscHandler(133, (data) => {
      const mark = parseOsc133(data)
      if (mark) {
        promptRef.current = applyMark(promptRef.current, mark, {
          row: term.buffer.active.baseY + term.buffer.active.cursorY,
          col: term.buffer.active.cursorX,
          // Recorded with the mark: a resize rewraps the buffer and moves the
          // row this points at, so the width it was taken at is what tells the
          // click handler the position is stale.
          cols: term.cols
        })
        // Commands as blocks. Not in a full-screen program: its screen is not
        // the scrollback, and a mark from inside it belongs to nothing there.
        if (term.buffer.active.type === 'normal') markFailure(term, tracker.apply(mark))
      }
      // False, not true: this is an observation, and other handlers (or xterm's
      // own future support) should still see the sequence.
      return false
    })

    const host = hostRef.current

    /**
     * Click to move the shell's cursor.
     *
     * Geometry from `.xterm-screen`, NOT `.xterm-rows`: the latter is built by
     * xterm's DOM renderer and removed when the WebGL addon attaches, and this
     * app loads WebGL by async dynamic import — so both renderers are live
     * paths depending on timing and GPU support, and only `.xterm-screen` is
     * present on either. Both renderers size it to the grid, and xterm's own
     * DOM renderer computes cell width as exactly this ratio.
     *
     * mouseup rather than mousedown, so a drag can be told from a click: taking
     * the gesture on press would make text unselectable, which is a far worse
     * regression than this is an improvement.
     */
    let downAt: { x: number; y: number } | null = null
    const onDown = (e: MouseEvent): void => {
      downAt = e.button === 0 ? { x: e.clientX, y: e.clientY } : null
    }
    const onUp = (e: MouseEvent): void => {
      const start = downAt
      downAt = null
      // Left button only. The same host already binds contextmenu to paste, so
      // acting on any button would move the cursor on a right-click paste too.
      if (!start || e.button !== 0) return
      if (!clickToMoveRef.current) return
      if (!isClickNotDrag(start, { x: e.clientX, y: e.clientY })) return
      // A selection is a selection even when the pointer barely moved.
      if (term.getSelection()) return

      const screen = host.querySelector('.xterm-screen') as HTMLElement | null
      if (!screen) return
      const rect = screen.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const cellW = rect.width / term.cols
      const cellH = rect.height / term.rows
      if (!Number.isFinite(cellW) || !Number.isFinite(cellH) || cellW <= 0 || cellH <= 0) return

      const col = Math.floor((e.clientX - rect.left) / cellW)
      const viewRow = Math.floor((e.clientY - rect.top) / cellH)
      if (col < 0 || col >= term.cols || viewRow < 0 || viewRow >= term.rows) return

      const buf = term.buffer.active
      const seq = movementFor({
        click: { row: buf.viewportY + viewRow, col },
        cursor: { row: buf.baseY + buf.cursorY, col: buf.cursorX },
        prompt: promptRef.current,
        cols: term.cols,
        normalScreen: buf.type === 'normal',
        mouseReporting: term.modes.mouseTrackingMode !== 'none',
        applicationCursorKeys: term.modes.applicationCursorKeysMode
      })
      if (!seq) return
      const id = sessionRef.current
      if (id) transport.write(id, seq)
    }
    host.addEventListener('mousedown', onDown)
    host.addEventListener('mouseup', onUp)

    // Resizes reach whichever session is current, or nothing at all while the
    // terminal is sitting dead between sessions.
    const disposeSize = observeSize(fit, host, () => {
      const id = sessionRef.current
      if (id) transport.resize(id, term.cols, term.rows)
    })

    return () => {
      disposeSize()
      disposeUX()
      oscDisp.dispose()
      promptDisp.dispose()
      tracker.dispose()
      disposeLinks()
      blocksRef.current = null
      setBlocks(null)
      host.removeEventListener('mousedown', onDown)
      host.removeEventListener('mouseup', onUp)
      termRef.current = null
      fitRef.current = null
      searchRef.current = null
      term.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneKey])

  // The session, which can be torn down and rebuilt under the same terminal.
  // Bumping `generation` reconnects.
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    // A restored tab waits. `generation` is what lifts it: pressing Reconnect
    // bumps it, which is the same code path as a first connect.
    if (dormant && generation === 0) return
    // crypto.randomUUID rather than Math.random: this id is what incoming
    // events are matched against to decide whether they belong to the live
    // session or a torn-down one, so a collision routes another session's
    // output into this terminal. Math.random makes no promise about
    // collisions across rapid reconnects, and the secure generator costs
    // nothing here.
    const sessionId = `sess-${transport.key}-${crypto.randomUUID()}`
    sessionRef.current = sessionId
    setOnline(false)

    if (generation > 0) term.write(RESET_STALE_MODES + '\r\n')
    term.writeln(brandBanner())
    term.writeln(
      t('hooks.terminalSession.connecting', {
        title: `\x1b[1m${transport.title}\x1b[0m`,
        endpoint: transport.endpoint
      })
    )

    const offData = transport.onData(sessionId, (d) => {
      // xterm calls back once the chunk has been parsed into the buffer. Main
      // stops reading the pty when too many code units are outstanding, so
      // this is what unblocks it — without the callback the window never
      // reopens and a large `cat` stalls forever after the first burst.
      //
      // `d.length` is UTF-16 code units, which is what main counts on the way
      // out. Never a byte count: the two disagree on every non-ASCII character
      // and the difference is an unrepayable deficit that wedges the session.
      term.write(d, () => transport.ack?.(sessionId, d.length))
    })
    const offStatus = transport.onStatus(sessionId, (s) => {
      if (s.phase === 'progress') {
        if (s.line) term.writeln(s.line)
      } else if (s.phase === 'ready') {
        transport.onLifecycle?.('online', sessionId)
        setOnline(true)
        if (tabId) setTabSession(tabId, sessionId)
        // A command queued for this pane when it was opened (an alert handed
        // to an agent). Typed once the shell is up, and only once.
        const queued = tabId ? takeTerminalInput(tabId) : null
        if (queued) setTimeout(() => transport.write(sessionId, queued), 300)
      } else {
        term.writeln(
          `\r\n\x1b[31m${t('hooks.terminalSession.connectionFailedWith', { error: s.message ?? 'unknown error' })}\x1b[0m`
        )
        transport.onLifecycle?.('offline', sessionId)
        setOnline(false)
        setDead(s.message ?? englishT('hooks.terminalSession.connectionFailed'))
      }
    })
    const offClose = transport.onClose(sessionId, (why) => {
      // Reset here too, or the notice lands on a dead TUI's alternate screen
      // and the reconnect's reset switches it out of sight.
      term.write(RESET_STALE_MODES)
      term.writeln(
        `\r\n\x1b[90m[${why ? t('hooks.terminalSession.closedLineWhy', { why }) : t('hooks.terminalSession.closedLine')}]\x1b[0m`
      )
      term.writeln(`\x1b[90m${t('hooks.terminalSession.pressEnter')}\x1b[0m`)
      transport.onLifecycle?.('offline', sessionId)
      setOnline(false)
      setDead(why ? englishT('hooks.terminalSession.closedWhy', { why }) : englishT('hooks.terminalSession.closed'))
      // A closed session is not one anything should write to — the Files
      // pane's cd button reads this to know whether a shell is there.
      if (tabId) setTabSession(tabId, null)
    })

    transport.onLifecycle?.('connecting', sessionId)
    void transport.connect(sessionId, term.cols, term.rows).catch((err) => {
      transport.onLifecycle?.('offline', sessionId)
      setOnline(false)
      setDead(englishT('hooks.terminalSession.closedWhy', { why: err instanceof Error ? err.message : String(err) }))
    })

    /**
     * Enter at a prompt: the line is recorded once the shell has echoed it.
     *
     * Read at the moment Enter is pressed, the screen can still be behind the
     * typing: the echo of the last few keys is in flight, and on a slow link
     * "ls -la" pressed quickly was recorded as "ls". So Enter only marks the
     * row (a marker, which follows the row when scrollback is trimmed) and
     * snapshots the prompt state; the line is read when the cursor has moved
     * past it, which the shell does only after echoing everything before the
     * Enter, or after two seconds whatever happened. See lib/commandCapture.ts
     * for what is never recorded.
     */
    let capture: { marker: IMarker; prompt: PromptState; cols: number; timer: ReturnType<typeof setTimeout> } | null =
      null
    const rowsOf = (buf: IBuffer): ScreenRows => ({
      row: (n) => {
        const line = buf.getLine(n)
        return line ? { text: line.translateToString(false), wrapped: line.isWrapped } : null
      }
    })
    const finishCapture = (): void => {
      const c = capture
      capture = null
      if (!c) return
      clearTimeout(c.timer)
      const row = c.marker.line
      c.marker.dispose()
      if (row < 0 || !transport.historyTarget) return
      const command = commandAtCursor(rowsOf(term.buffer.normal), row, c.prompt, c.cols, false)
      if (!command) return
      const id = recordCommand(transport.historyTarget, command, tabId ? useApp.getState().tabCwd[tabId] : undefined)
      // Its output starts on the row after the command's last (wrapped) row.
      const buf = term.buffer.normal
      if (useApp.getState().settings.commandHistoryOutput === false || term.buffer.active.type === 'alternate') return
      let last = row
      while (buf.getLine(last + 1)?.isWrapped) last++
      const start = term.registerMarker(last + 1 - (buf.baseY + buf.cursorY))
      if (start) {
        output = { id, target: transport.historyTarget, start, sawRunning: false, idle: null, limit: setTimeout(() => finishOutput(), 10 * 60_000) }
        // A quick command can print and show the next prompt in the same
        // write that ended the capture, after which nothing else arrives.
        watchOutput()
      }
    }

    /**
     * The output of the command just recorded, kept with it in History.
     *
     * Read off the screen like the command, between the row after it and the
     * row before the next prompt. It ends when the shell says the command
     * finished (OSC 133), when Enter is pressed at the next prompt, or when
     * output has gone quiet with a bare prompt on the cursor's line. A
     * full-screen program's screen is not output, and nothing is kept for it.
     */
    let output: {
      id: string
      target: string
      start: IMarker
      sawRunning: boolean
      idle: ReturnType<typeof setTimeout> | null
      limit: ReturnType<typeof setTimeout>
    } | null = null
    const dropOutput = (): void => {
      const o = output
      output = null
      if (!o) return
      if (o.idle) clearTimeout(o.idle)
      clearTimeout(o.limit)
      o.start.dispose()
    }
    const finishOutput = (): void => {
      const o = output
      if (!o) return
      const start = o.start.line
      const buf = term.buffer.normal
      // The cursor is on the next prompt's row; the output ends above it.
      const end = buf.baseY + buf.cursorY - 1
      dropOutput()
      if (start < 0 || end < start) return
      const text = rowsText(term, start, end)
      if (text.trim()) recordOutput(o.target, o.id, text)
    }
    const watchOutput = (): void => {
      const o = output
      if (!o) return
      if (term.buffer.active.type === 'alternate') return dropOutput()
      if (promptRef.current.running) o.sawRunning = true
      else if (o.sawRunning) return finishOutput()
      if (o.idle) clearTimeout(o.idle)
      o.idle = setTimeout(() => {
        const buf = term.buffer.normal
        const line = buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? ''
        if (output === o && !promptRef.current.running && isBarePrompt(line)) finishOutput()
      }, 1200)
    }
    const onParsed = term.onWriteParsed(() => {
      watchOutput()
      if (!capture) return
      const buf = term.buffer.active
      if (buf.type === 'alternate') return finishCapture()
      // Past the command's last row, counting rows it wrapped onto.
      let last = capture.marker.line
      while (buf.getLine(last + 1)?.isWrapped) last++
      if (buf.baseY + buf.cursorY > last) finishCapture()
    })

    // For acting on this terminal from outside it (the MCP terminal tools).
    const unregister = tabId
      ? registerTerminal(tabId, {
          term,
          write: (d) => transport.write(sessionId, d),
          prompt: () => promptRef.current,
          blocks: () => blocksRef.current,
          fit: () => {
            const f = fitRef.current
            const h = hostRef.current
            if (f && h) safeFit(f, h)
          }
        })
      : () => {}

    const onInput = term.onData((d) => {
      if (d === '\r' && transport.historyTarget && useApp.getState().settings.commandHistory !== false) {
        // Enter at the next prompt: the previous command's output is complete.
        if (output && !promptRef.current.running && term.buffer.active.type !== 'alternate') finishOutput()
        finishCapture()
        const buf = term.buffer.active
        if (buf.type !== 'alternate' && !promptRef.current.running) {
          const marker = term.registerMarker(0)
          if (marker) {
            capture = { marker, prompt: promptRef.current, cols: term.cols, timer: setTimeout(finishCapture, 2000) }
          }
        }
      }
      transport.write(sessionId, d)
    })

    return () => {
      unregister()
      onInput.dispose()
      onParsed.dispose()
      if (capture) {
        clearTimeout(capture.timer)
        capture.marker.dispose()
        capture = null
      }
      dropOutput()
      offData()
      offStatus()
      offClose()
      if (tabId) setTabSession(tabId, null)
      sessionRef.current = null
      transport.close(sessionId)
      // Said here rather than left to the close event: `offClose` above has
      // already unsubscribed from it, so a tab closed by the user never
      // delivered its 'offline' and the server's dot stayed green until the
      // app quit. Harmless when the session already ended on its own -- the
      // tracker forgets a session once, and a second 'offline' finds nothing.
      transport.onLifecycle?.('offline', sessionId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transport.key, generation])

  // Zoom is applied to the live terminal rather than recreating it, which
  // would drop the session. Refit so the new cell size is used, then tell the
  // pty its new dimensions so wrapping stays correct.
  useEffect(() => {
    const term = termRef.current
    const fit = fitRef.current
    const host = hostRef.current
    if (!term || !fit || !host) return
    term.options.fontSize = fontSize
    safeFit(fit, host)
    if (sessionRef.current) transport.resize(sessionRef.current, term.cols, term.rows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontSize, hostRef])

  // A family change alters the cell size, so this needs the same refit and
  // pty-resize the zoom effect above does -- setting the option alone leaves
  // the shell wrapping to the old column count. Applied to the live terminal
  // rather than recreating it, so the session and its scrollback survive.
  useEffect(() => {
    const term = termRef.current
    const fit = fitRef.current
    const host = hostRef.current
    if (!term || !fit || !host) return
    term.options.fontFamily = fontFamily || appFontStack()
    safeFit(fit, host)
    if (sessionRef.current) transport.resize(sessionRef.current, term.cols, term.rows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontFamily, hostRef])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.cursorBlink = cursorBlink
  }, [cursorBlink])

  // The palette is read from CSS at creation, so a terminal opened before the
  // theme changed kept the old background and foreground for as long as it
  // lived — switching to light left every existing tab dark while new ones came
  // up light. Re-read on the resolved theme, the same way zoom is applied to
  // the live terminal rather than recreating it and dropping the session.
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.theme = themeFromCss(terminalScheme, customSchemes) as never
  }, [resolvedTheme, terminalScheme, customSchemes])

  /**
   * Dial again, on a connection that is nobody's leftovers.
   *
   * The pool is a ControlMaster, so without the eviction this reuses the very
   * socket the session dropped on. That is right when a channel closed under a
   * healthy connection and wrong in every case worth recovering from — after a
   * reboot the pooled entry is a corpse that TCP has not noticed yet, and
   * handing it to the retry makes a server that is already back look like one
   * that is still down.
   *
   * Every reconnect goes through here, the user's Reconnect button included,
   * rather than only the automatic path: pressing Reconnect on a dead session
   * has exactly the same problem, and one place to fix it beats two.
   */
  const dial = useCallback(() => {
    void evictPooledConnection(transport.serverId).finally(() => {
      setDead(null)
      setGeneration((g) => g + 1)
    })
  }, [transport.serverId])

  const { recovery, cancelRecovery } = useSessionRecovery(dead, online, dial, transport.serverId)

  /**
   * The manual reconnect, which TAKES OVER from the loop rather than racing it.
   *
   * Cancelling here rather than at the button means every caller gets it — the
   * failure card, the vault-unlock button, the restored-tab wake — and none of
   * them has to remember that a countdown might be running underneath.
   */
  const reconnect = useCallback(() => {
    cancelRecovery()
    dial()
  }, [cancelRecovery, dial])

  /**
   * The path is pasted, not typed, so it arrives bracketed: Claude Code treats
   * a pasted image path as the image, and a shell leaves it on the line
   * without running anything. Checked against the session that asked, so a
   * reconnect while uploading does not paste a path that is not on the new one.
   */
  const pasteImage = useCallback(
    async (png: Uint8Array): Promise<void> => {
      const id = sessionRef.current
      if (!id || !transport.pasteImage) return
      try {
        const path = await transport.pasteImage(id, png)
        if (sessionRef.current === id) termRef.current?.paste(path)
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        toast(t('hooks.terminalSession.imageNotPasted', { error }), 'error')
      }
    },
    [transport]
  )

  /** Type a stored secret at a password prompt in this session. Main looks it up and writes it. */
  const fillSecret = useCallback(
    async (source: FillSource): Promise<{ ok: boolean; error?: string }> => {
      const id = sessionRef.current
      if (!id || !transport.fillSecret) return { ok: false }
      return transport.fillSecret(id, source)
    },
    [transport]
  )

  return { termRef, searchRef, dead, reconnect, recovery, cancelRecovery, pasteImage, blocks, fillSecret }
}

/**
 * Links for what a remote shell prints that means something on the server:
 * `localhost:3000` without a scheme (a URL with one is the web-links addon's,
 * routed through the same tunnel above), and file paths, which open in the
 * tab's Files view. A path needs Ctrl or Cmd held, as in an editor, because
 * paths are everywhere in output and a plain click is also how text is
 * selected and the cursor moved.
 */
function registerServerLinks(term: Terminal, serverId: string, paneId: string): () => void {
  const provider = term.registerLinkProvider({
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1)
      if (!line) return callback(undefined)
      const text = line.translateToString(true)
      const range = (start: number, end: number) => ({ start: { x: start + 1, y }, end: { x: end, y } })
      const ports = findPortLinks(text)
        .filter((p) => !/^https?:\/\//.test(text.slice(p.start, p.end)))
        .map((p) => ({
          range: range(p.start, p.end),
          text: text.slice(p.start, p.end),
          decorations: { underline: true, pointerCursor: true },
          activate: () => void openServerPort(serverId, p)
        }))
      const taken = (start: number, end: number): boolean =>
        ports.some((p) => start < p.range.end.x && end > p.range.start.x - 1)
      const paths = findPathLinks(text)
        .filter((p) => !taken(p.start, p.end))
        .map((p) => ({
          range: range(p.start, p.end),
          text: text.slice(p.start, p.end),
          decorations: { underline: false, pointerCursor: false },
          activate: (e: MouseEvent) => {
            if (e.ctrlKey || e.metaKey) openServerPath(paneId, p)
          }
        }))
      callback([...ports, ...paths])
    }
  })
  return () => provider.dispose()
}


/** The colour a failed command is marked with on the scrollbar. */
function dangerColour(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--danger').trim()
  return v || '#e5484d'
}

/**
 * A failed command's mark on the scrollbar, so a failure far up the
 * scrollback can be found. Only failures: a mark per command would be noise.
 */
function markFailure(term: Terminal, block: CommandBlock | undefined): void {
  if (!block || blockState(block) !== 'failed' || block.prompt.isDisposed) return
  term.registerDecoration({
    marker: block.prompt as Parameters<Terminal['registerDecoration']>[0]['marker'],
    overviewRulerOptions: { color: dangerColour(), position: 'full' }
  })
}
