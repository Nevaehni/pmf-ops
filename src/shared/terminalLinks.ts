/**
 * What in a remote terminal's text is worth clicking, beyond the URLs every
 * terminal already opens: an address on the server's own loopback, and a file
 * path on the server.
 *
 * Both mean something different in a remote session than they look like.
 * `http://localhost:3000` printed by a dev server on a remote host is not this
 * computer's port 3000, and opening it here (which is what a plain link handler
 * does) shows the wrong thing or nothing. PMF Ops opens a tunnel to the
 * server's port first and sends the browser through it. A path is likewise a
 * file on the server, opened over SFTP.
 */

export interface PortLink {
  /** Column range in the line, end exclusive. */
  start: number
  end: number
  /** As written: localhost, 127.0.0.1, 0.0.0.0, [::1], [::]. */
  host: string
  port: number
  /** Path, query and fragment, beginning with `/`, or empty. */
  path: string
  scheme: 'http' | 'https'
}

/** The loopback names a server-side service binds to, which mean "this machine" to the server. */
const LOOPBACK = String.raw`(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])`
const PORT_LINK = new RegExp(
  String.raw`(?<![\w.-])(?:(https?):\/\/)?(${LOOPBACK}):(\d{1,5})((?:\/[^\s"'<>\`)\]]*)?)`,
  'g'
)

/** Every loopback address with a port on the line. */
export function findPortLinks(line: string): PortLink[] {
  const out: PortLink[] = []
  for (const m of line.matchAll(PORT_LINK)) {
    const port = Number(m[3])
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    // A trailing full stop or comma ends the sentence, not the URL.
    let path = m[4] ?? ''
    let end = (m.index ?? 0) + m[0].length
    while (/[.,;:!?]$/.test(path)) {
      path = path.slice(0, -1)
      end--
    }
    out.push({
      start: m.index ?? 0,
      end,
      host: m[2],
      port,
      path,
      scheme: m[1] === 'https' ? 'https' : 'http'
    })
  }
  return out
}

/** A loopback URL as one PortLink, for links another handler already found. */
export function portLinkFromUrl(url: string): PortLink | null {
  const [link] = findPortLinks(url)
  return link && link.start === 0 && link.end === url.replace(/[.,;:!?]+$/, '').length ? link : null
}

/**
 * Where the tunnel should deliver to on the server. `0.0.0.0` and `[::]` are
 * "every interface" to a listener and not an address to connect to, so they
 * become the loopback; `localhost` is resolved on the server's side.
 */
export function tunnelTarget(host: string): string {
  if (host === '0.0.0.0') return '127.0.0.1'
  if (host === '[::]' || host === '[::1]') return '::1'
  return host
}

export interface PathLink {
  start: number
  end: number
  /** As written, without any `:line:col` suffix. */
  path: string
  /** From a `path:12` or `path:12:3` suffix, as compilers and grep print them. */
  line?: number
}

/**
 * Absolute paths, `~/` paths and `./` or `../` paths with at least one more
 * component. Bare words are not paths: `src/app.ts` could be, but so could a
 * great deal of prose, and a link under ordinary text is noise. Paths inside a
 * URL are left to the URL.
 */
const PATH_LINK = /(?<![\w/~.:-])((?:~|\.{1,2})?\/(?:[\w@%+=,.-]+\/)*[\w@%+=,.-]+)(?::(\d+)(?::\d+)?)?/g

export function findPathLinks(line: string): PathLink[] {
  const out: PathLink[] = []
  for (const m of line.matchAll(PATH_LINK)) {
    let path = m[1]
    // `/` alone, or a path that is only dots, is nothing to open.
    if (!/[\w@%+=,-]/.test(path.replace(/^~/, ''))) continue
    // Relative paths need a second component, so `./x` is out but `./x/y` and `../x` are in.
    if (/^\.\//.test(path) && !path.slice(2).includes('/')) continue
    let end = (m.index ?? 0) + m[0].length
    if (!m[2]) {
      while (/[.,;:]$/.test(path)) {
        path = path.slice(0, -1)
        end--
      }
    }
    out.push({ start: m.index ?? 0, end, path, ...(m[2] ? { line: Number(m[2]) } : {}) })
  }
  return out
}

/**
 * A path from the terminal made absolute against the shell's directory and
 * home. Null when it is relative and the shell's directory is not known, since
 * guessing would open the wrong file.
 */
export function resolveRemotePath(path: string, cwd: string | undefined, home: string | undefined): string | null {
  let abs: string
  if (path.startsWith('/')) abs = path
  else if (path === '~' || path.startsWith('~/')) {
    if (!home) return null
    abs = `${home.replace(/\/$/, '')}${path.slice(1)}`
  } else {
    if (!cwd) return null
    abs = `${cwd.replace(/\/$/, '')}/${path}`
  }
  const parts: string[] = []
  for (const p of abs.split('/')) {
    if (!p || p === '.') continue
    if (p === '..') parts.pop()
    else parts.push(p)
  }
  return `/${parts.join('/')}`
}
