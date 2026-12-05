/**
 * A window of the app's own, opened from this renderer: a popped-out terminal
 * or the popped-out Chat.
 *
 * It is an empty same-origin page (main allows exactly `about:blank` with a
 * `pmf-popout-*` frame name, see setWindowOpenHandler) with the OS's own frame.
 * Nothing is loaded in it: this renderer copies its stylesheets and theme in
 * and renders into it through portals, so whatever is shown there keeps its
 * state, its sessions and its stores here, and putting it back loses nothing.
 */
export interface PopoutBounds {
  w: number
  h: number
}

export function loadPopoutBounds(key: string, fallback: PopoutBounds): PopoutBounds {
  try {
    const b = JSON.parse(localStorage.getItem(key) ?? 'null') as { w?: unknown; h?: unknown } | null
    if (b && typeof b.w === 'number' && typeof b.h === 'number') {
      return { w: Math.min(Math.max(b.w, 360), 4000), h: Math.min(Math.max(b.h, 200), 3000) }
    }
  } catch {
    /* storage unavailable */
  }
  return fallback
}

export function savePopoutBounds(key: string, win: Window): void {
  try {
    localStorage.setItem(key, JSON.stringify({ w: win.outerWidth, h: win.outerHeight }))
  } catch {
    /* storage unavailable */
  }
}

/**
 * Opens the window and gives it the app's styles, theme and a bar at the top
 * (`#pmf-popout-bar`, which PopoutBar renders into). Returns null when it could
 * not be opened.
 *
 * `bodyClass` is added beside `popout-window`, so a stylesheet can lay out one
 * kind of popped-out window without touching the other.
 */
export function openPopoutWindow(opts: {
  frameName: string
  title: string
  boundsKey: string
  fallback: PopoutBounds
  bodyClass?: string
}): Window | null {
  const { w, h } = loadPopoutBounds(opts.boundsKey, opts.fallback)
  const win = window.open('about:blank', opts.frameName, `width=${w},height=${h}`)
  if (!win) return null
  const d = win.document
  d.title = `${opts.title} - PMF Ops`
  // Stylesheets are linked relative to the app's own URL; about:blank has none.
  const base = d.createElement('base')
  base.href = document.baseURI
  d.head.appendChild(base)
  for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    d.head.appendChild(node.cloneNode(true))
  }
  for (const attr of document.documentElement.attributes) d.documentElement.setAttribute(attr.name, attr.value)
  d.body.className = opts.bodyClass ? `popout-window ${opts.bodyClass}` : 'popout-window'
  const bar = d.createElement('div')
  bar.id = 'pmf-popout-bar'
  d.body.append(bar)
  return win
}
