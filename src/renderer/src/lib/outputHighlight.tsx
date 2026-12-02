/**
 * Highlighting for terminal output in History: the shapes worth finding at a
 * glance, coloured like an editor colours code. One pass per line with one
 * regular expression, and no HTML is ever built from the text: every token is
 * a React text node inside a span.
 *
 *   err   error, failed, denied, fatal, panic, refused, not found, ...
 *   warn  warning, deprecated
 *   ok    ok, success, done, active, running, passed
 *   url   http(s) and other scheme URLs
 *   ip    IPv4 addresses, with an optional port
 *   path  absolute and home-relative paths
 *   str   quoted strings
 *   key   a key before = or : at the start of a field
 *   num   numbers, sizes and percentages
 */
const TOKENS = new RegExp(
  [
    String.raw`(?<err>\b(?:error|errors|err|failed|failure|fail|fatal|panic|denied|refused|forbidden|unauthorized|exception|traceback|not found|no such file|cannot|can't|timed? ?out)\b)`,
    String.raw`(?<warn>\b(?:warn|warning|warnings|deprecated)\b)`,
    String.raw`(?<ok>\b(?:ok|okay|success|successful|succeeded|done|active|running|passed|enabled|up)\b)`,
    String.raw`(?<url>\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+)`,
    String.raw`(?<ip>\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b)`,
    String.raw`(?<path>(?:~|\.{1,2})?\/[\w.@+~-]+(?:\/[\w.@+~-]*)*)`,
    String.raw`(?<str>"[^"\n]*"|'[^'\n]*')`,
    String.raw`(?<key>\b[A-Za-z_][\w.-]*(?=[=:]\s?\S))`,
    String.raw`(?<num>\b\d+(?:\.\d+)?(?:[KMGTP]i?B?|[kmgt]b?|%|ms|s)?\b)`
  ].join('|'),
  'gi'
)

export function highlightLine(line: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  let last = 0
  let i = 0
  for (const m of line.matchAll(TOKENS)) {
    const at = m.index ?? 0
    if (at > last) out.push(line.slice(last, at))
    const kind = Object.entries(m.groups ?? {}).find(([, v]) => v !== undefined)?.[0] ?? 'num'
    out.push(
      <span key={i++} className={`hl-${kind}`}>
        {m[0]}
      </span>
    )
    last = at + m[0].length
  }
  if (last < line.length) out.push(line.slice(last))
  return out
}

/** Highlighted output, one line per row. */
export function HighlightedOutput({ text, className }: { text: string; className?: string }): React.JSX.Element {
  return (
    <pre className={className ?? 'history-out'}>
      {text.split('\n').map((line, n) => (
        <div key={n} className="hl-line">
          {line ? highlightLine(line) : ' '}
        </div>
      ))}
    </pre>
  )
}

/** A language CodeEditor can highlight, when the output is clearly one. */
export function outputLanguage(text: string): 'json' | 'yaml' | 'xml' | 'text' {
  const t = text.trim()
  if (/^[[{]/.test(t)) {
    try {
      JSON.parse(t)
      return 'json'
    } catch {
      /* not JSON */
    }
  }
  if (/^<\?xml|^<[A-Za-z][\w:-]*[\s>]/.test(t) && /<\/[A-Za-z][\w:-]*>\s*$/.test(t)) return 'xml'
  if (/^(?:---\s*\n)?[\w.-]+:\s/m.test(t) && t.split('\n').filter((l) => /^\s*[\w.-]+:\s/.test(l)).length >= 3) return 'yaml'
  return 'text'
}
