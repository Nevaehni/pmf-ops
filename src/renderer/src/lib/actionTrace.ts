import { useApp } from '../store/app'
import { useNav } from '../store/nav'
import { useToasts } from '../store/toast'
import { bridgeHas } from './bridge'
import type { UiAction } from '../../../shared/debug'

// What the person does, while a bug recording runs: what they clicked, what
// they typed and where, the keys that do something, the pages and dialogs they
// opened, and what the app told them back (toasts, console errors). Sent to
// main's trace (debug:action) next to the IPC calls and errors main records
// itself, so a report reads as "clicked Connect on web-1, app: ssh:connect
// FAILED after 3012ms: ..." rather than a list of channel names.
//
// WHAT IS NEVER SENT
//
// What is typed into a password or secret field, or into a terminal: only how
// many characters, and that it was hidden. A field counts as secret when it is
// a password input, sits in a terminal or under [data-sensitive], or its name,
// id, autocomplete, label or placeholder says pass, secret, token, key, OTP,
// PIN and the like (isSecretField). Rich editors (contenteditable) are treated
// as secret too: they hold queries, env files and configs. Everything else is
// still redacted in main before it is written (secretRedaction.ts), and the
// person reads the whole report before it is sent anywhere.
//
// Nothing is sent unless the recording is on: every listener checks first, so
// an install with recording off pays one boolean read per event.

const recording = (): boolean => useApp.getState().settings.debugLogEnabled === true

function send(a: UiAction): void {
  if (!recording()) return
  const api = window.pmfOps?.debug
  if (!bridgeHas(api as Record<string, unknown> | undefined, 'action')) return
  try {
    api?.action(a)
  } catch {
    /* a dead bridge during teardown */
  }
}

const clean = (s: string | null | undefined, max = 80): string => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** The bug report panel's own controls are not part of the reproduction. */
const ignored = (el: Element | null): boolean => !!el?.closest('[data-bug-report]')

const SECRET_HINT = /pass(word|phrase)?|secret|token|api.?key|private.?key|\bkey\b|otp|totp|\bpin\b|2fa|mfa|credential|cookie|bearer|auth/i

function labelText(el: Element): string {
  const id = el.getAttribute('id')
  const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null
  const wrapping = el.closest('label')
  const labelledBy = el.getAttribute('aria-labelledby')
  const byRef = labelledBy ? document.getElementById(labelledBy.split(' ')[0]) : null
  return clean(byFor?.textContent ?? wrapping?.textContent ?? byRef?.textContent ?? '', 120)
}

/** Whether what is typed here must not be recorded. */
export function isSecretField(el: Element): boolean {
  if (el.closest('.xterm, [data-sensitive], [data-secret]')) return true
  if (el instanceof HTMLInputElement && el.type === 'password') return true
  if ((el as HTMLElement).isContentEditable) return true
  const hints = [
    el.getAttribute('name'),
    el.getAttribute('id'),
    el.getAttribute('autocomplete'),
    el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),
    labelText(el)
  ].join(' ')
  return SECRET_HINT.test(hints)
}

const INTERACTIVE =
  'button, a[href], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="tab"], [role="option"], [role="checkbox"], [role="switch"], [role="treeitem"], [role="link"], input, select, textarea, summary, label'

function kindOf(el: Element): string {
  const role = el.getAttribute('role')
  if (role) return role === 'menuitemradio' ? 'menu item' : role === 'treeitem' ? 'tree item' : role
  const tag = el.tagName.toLowerCase()
  if (tag === 'a') return 'link'
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type
    return type === 'checkbox' || type === 'radio' ? type : 'field'
  }
  if (tag === 'textarea') return 'text box'
  if (tag === 'select') return 'dropdown'
  return tag
}

/** `button "Connect"`, `field "Host"`, `terminal`. */
export function describeTarget(start: Element): string {
  if (start.closest('.xterm')) return 'terminal'
  const el = start.closest(INTERACTIVE) ?? start
  const name =
    clean(el.getAttribute('aria-label')) ||
    clean(el.getAttribute('title')) ||
    (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ? labelText(el) || clean(el.getAttribute('placeholder')) : '') ||
    clean(el.textContent) ||
    clean(el.getAttribute('name')) ||
    clean(el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : '')
  return name ? `${kindOf(el)} "${name}"` : kindOf(el)
}

/** The dialog it happened in, else the page. */
function whereOf(el: Element): string {
  const dialog = el.closest('[role="dialog"], [role="alertdialog"], .modal')
  if (dialog) {
    const title =
      clean(dialog.getAttribute('aria-label')) ||
      clean(dialog.querySelector('h1, h2, h3, .modal-title')?.textContent ?? '')
    if (title) return `dialog "${title}"`
  }
  return pageName()
}

function pageName(): string {
  const app = useApp.getState()
  const nav = useNav.getState()
  switch (app.activity) {
    case 'monitor':
      return nav.fleetRail === 'operations' ? `Operations / ${nav.operationsTab}` : `Monitoring / ${nav.monitorTab}`
    case 'ai':
      return `AI & MCP / ${nav.aiSection}`
    case 'settings':
      return `Settings / ${nav.settingsSection}`
    default:
      return String(app.activity)
  }
}

let installed = false

/** Install once, at startup. Idle while no recording runs. */
export function installActionTrace(): void {
  if (installed) return
  installed = true

  document.addEventListener(
    'click',
    (e) => {
      const el = e.target instanceof Element ? e.target : null
      if (!el || ignored(el) || !recording()) return
      // A click into a text field is the start of typing, recorded as that.
      if (el.closest('input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]') && !el.closest('.xterm')) return
      send({ a: 'click', target: describeTarget(el), where: whereOf(el) })
    },
    true
  )

  // Typing: the field's final value after a pause, once, rather than a line per key.
  const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>()
  const flush = (el: HTMLInputElement | HTMLTextAreaElement | HTMLElement): void => {
    if (!recording()) return
    const target = describeTarget(el)
    const where = whereOf(el)
    if (isSecretField(el)) {
      const len = 'value' in el ? String((el as HTMLInputElement).value).length : (el.textContent ?? '').length
      send({ a: 'input', target, where, hidden: true, length: len })
      return
    }
    send({ a: 'input', target, where, value: clean((el as HTMLInputElement).value, 300) })
  }
  document.addEventListener(
    'input',
    (e) => {
      const el = e.target instanceof HTMLElement ? e.target : null
      if (!el || ignored(el) || !recording()) return
      if (el instanceof HTMLSelectElement) return // `change` has it
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return
      if (el.closest('.xterm')) return // keys in a terminal are counted on `keydown` as nothing at all
      const prev = timers.get(el)
      if (prev) clearTimeout(prev)
      timers.set(
        el,
        setTimeout(() => flush(el), 900)
      )
    },
    true
  )
  // Leaving the field before the pause still records what was in it.
  document.addEventListener(
    'focusout',
    (e) => {
      const el = e.target instanceof HTMLElement ? e.target : null
      if (!el) return
      const prev = timers.get(el)
      if (!prev) return
      clearTimeout(prev)
      timers.delete(el)
      flush(el)
    },
    true
  )
  document.addEventListener(
    'change',
    (e) => {
      const el = e.target instanceof HTMLElement ? e.target : null
      if (!el || ignored(el) || !recording()) return
      if (el instanceof HTMLSelectElement) {
        const opt = el.selectedOptions[0]
        send({ a: 'select', target: describeTarget(el), where: whereOf(el), value: clean(opt?.textContent || el.value, 120) })
      } else if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        send({ a: 'toggle', target: describeTarget(el), where: whereOf(el), value: el.checked })
      }
    },
    true
  )

  // Keys that do something: Enter, Escape, and shortcuts. Never a plain character.
  document.addEventListener(
    'keydown',
    (e) => {
      if (!recording() || e.repeat) return
      const el = e.target instanceof Element ? e.target : null
      if (el && ignored(el)) return
      const mods = [e.ctrlKey && 'Ctrl', e.metaKey && 'Cmd', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean) as string[]
      const named = ['Enter', 'Escape', 'Delete', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'].includes(e.key)
      const shortcut = (e.ctrlKey || e.metaKey || e.altKey) && !['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)
      if (!named && !shortcut) return
      // A secret field's Enter is fine to record; the text is what is not.
      const key = [...mods, e.key.length === 1 ? e.key.toUpperCase() : e.key].join('+')
      send({ a: 'key', key, ...(el ? { target: describeTarget(el), where: whereOf(el) } : {}) })
    },
    true
  )

  document.addEventListener(
    'drop',
    (e) => {
      const el = e.target instanceof Element ? e.target : null
      if (!el || ignored(el) || !recording()) return
      send({ a: 'drop', target: describeTarget(el), count: e.dataTransfer?.files.length ?? 0 })
    },
    true
  )

  // Pages and dialogs.
  let page = pageName()
  let modal = useApp.getState().modal
  const onNav = (): void => {
    const next = pageName()
    if (next !== page) {
      page = next
      send({ a: 'nav', to: next })
    }
    const m = useApp.getState().modal
    if (m !== modal) {
      modal = m
      send({ a: 'modal', to: m ?? '' })
    }
  }
  useApp.subscribe(onNav)
  useNav.subscribe(onNav)

  // What the app told the person.
  let seen = new Set(useToasts.getState().toasts.map((t) => t.id))
  useToasts.subscribe((s) => {
    const ids = new Set(s.toasts.map((t) => t.id))
    for (const t of s.toasts) if (!seen.has(t.id)) send({ a: 'toast', kind: t.kind, message: clean(t.message, 500) })
    seen = ids
  })

  // The window's own console errors and warnings, which nobody has open.
  for (const level of ['error', 'warn'] as const) {
    const real = console[level].bind(console)
    console[level] = (...args: unknown[]): void => {
      real(...args)
      if (!recording()) return
      send({
        a: 'console',
        level,
        message: clean(args.map((x) => (x instanceof Error ? `${x.message}` : typeof x === 'string' ? x : safeJson(x))).join(' '), 1000)
      })
    }
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

/** Starting a recording says where the person was, so the timeline opens on a page. */
export function noteStartingPage(): void {
  send({ a: 'nav', to: pageName() })
}
