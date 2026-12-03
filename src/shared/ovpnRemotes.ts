/**
 * The `remote` lines of an OpenVPN configuration, as rows a form can edit.
 *
 * The text stays the source of truth: every edit here rewrites exactly the
 * line it came from, so whatever the user typed anywhere else in the file is
 * left alone, comments and ordering included.
 */

export interface OvpnRemoteLine {
  /** Line number in the text, zero-based. */
  line: number
  host: string
  /** Empty when the line names no port, so the file's `port` (or 1194) applies. */
  port: string
  /** Empty when the line names no protocol, so the file's `proto` applies. */
  proto: string
}

const REMOTE_RE = /^\s*remote\s+(\S+)(?:\s+(\S+))?(?:\s+(\S+))?\s*$/i

/** The placeholder edit.ts puts where an inline block was. */
const KEEP_RE = /^###\s*PMFOPS-KEEP\s*<([A-Za-z0-9_-]+)>\s*###$/

function lines(text: string): string[] {
  return text.split(/\r?\n/)
}

export function remoteLines(text: string): OvpnRemoteLine[] {
  const out: OvpnRemoteLine[] = []
  lines(text).forEach((raw, line) => {
    const m = REMOTE_RE.exec(raw)
    if (m) out.push({ line, host: m[1], port: m[2] ?? '', proto: m[3] ?? '' })
  })
  return out
}

/** The file-wide value of a directive such as `port` or `proto`, if it sets one. */
export function directive(text: string, name: string): string | undefined {
  const re = new RegExp(`^\\s*${name}\\s+(\\S+)`, 'i')
  for (const raw of lines(text)) {
    const m = re.exec(raw)
    if (m) return m[1]
  }
  return undefined
}

function format(r: Pick<OvpnRemoteLine, 'host' | 'port' | 'proto'>): string {
  const host = r.host.trim() || 'vpn.example.com'
  const port = r.port.trim()
  const proto = r.proto.trim()
  // A protocol needs a port before it: `remote host udp` reads "udp" as the port.
  return ['remote', host, port || (proto ? '1194' : ''), proto].filter(Boolean).join(' ')
}

export function setRemote(text: string, line: number, r: Pick<OvpnRemoteLine, 'host' | 'port' | 'proto'>): string {
  const all = lines(text)
  if (!REMOTE_RE.test(all[line] ?? '')) return text
  all[line] = format(r)
  return all.join('\n')
}

/** Adds a server after the last one, or after the first directive block when
 *  there is none, never inside an inline block placeholder run. */
export function addRemote(text: string, r: Pick<OvpnRemoteLine, 'host' | 'port' | 'proto'>): string {
  const all = lines(text)
  const existing = remoteLines(text)
  const at = existing.length
    ? existing[existing.length - 1].line + 1
    : (() => {
        const keep = all.findIndex((l) => KEEP_RE.test(l.trim()))
        return keep === -1 ? all.length : keep
      })()
  all.splice(at, 0, format(r))
  return all.join('\n')
}

export function removeRemote(text: string, line: number): string {
  const all = lines(text)
  if (!REMOTE_RE.test(all[line] ?? '')) return text
  all.splice(line, 1)
  return all.join('\n')
}

/** Blocks the profile has that the edited text no longer keeps. Removing
 *  `<cert>` is the difference between a profile that connects and one that
 *  does not, so the form says so before Save rather than after. */
export function droppedBlocks(text: string, blocks: string[]): string[] {
  const kept = new Set<string>()
  for (const raw of lines(text)) {
    const m = KEEP_RE.exec(raw.trim())
    if (m) kept.add(m[1].toLowerCase())
  }
  return blocks.filter((b) => !kept.has(b))
}
