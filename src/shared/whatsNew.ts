/**
 * "What's new": the release notes of the versions a person has just updated
 * across, shown once on the first launch after an update and on request from
 * Settings › Updates.
 *
 * The notes are the release bodies on GitHub, written by
 * scripts/release-notes.mjs from the commits since the previous release. They
 * are fetched rather than bundled because a build cannot carry its own notes:
 * they are written by the workflow after the build that would carry them.
 */

export interface ReleaseNote {
  /** Without the leading v. */
  version: string
  /** The release's title on GitHub. */
  name: string
  /** Markdown, cleaned for display (cleanReleaseNotes). */
  body: string
  /** The release's own page. */
  url: string
  publishedAt: string | null
}

/** A version this app's releases use: 1.2.3, optionally with -beta.4 and the like. */
export const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/**
 * Compares two versions: negative when a is older, positive when newer, 0
 * when equal or when either is not a version. A prerelease sorts before its
 * release, and prereleases part by part, numbers as numbers, as semver has it:
 * beta.9 before beta.10.
 */
export function compareVersions(a: string, b: string): number {
  const x = VERSION_RE.exec(a.trim())
  const y = VERSION_RE.exec(b.trim())
  if (!x || !y) return 0
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i])
    if (d !== 0) return d
  }
  if (x[4] === y[4]) return 0
  if (!x[4]) return 1
  if (!y[4]) return -1
  const p = x[4].split('.')
  const q = y[4].split('.')
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    if (p[i] === q[i]) continue
    const pn = /^\d+$/.test(p[i])
    const qn = /^\d+$/.test(q[i])
    if (pn && qn) return Number(p[i]) - Number(q[i])
    // A number sorts before a word.
    if (pn !== qn) return pn ? -1 : 1
    return p[i] < q[i] ? -1 : 1
  }
  return p.length - q.length
}

/**
 * The releases worth showing for an update from `from` to `to`: every one
 * newer than `from` and no newer than `to`, newest first. With no `from` (an
 * install that has not recorded one), only `to` itself.
 */
export function releasesBetween<T extends { version: string }>(all: T[], from: string | null, to: string): T[] {
  return all
    .filter((r) => compareVersions(r.version, to) <= 0 && (from ? compareVersions(r.version, from) > 0 : compareVersions(r.version, to) === 0))
    .sort((a, b) => compareVersions(b.version, a.version))
}

/**
 * The parts of a release body that are for the people downloading it by hand,
 * not for somebody who has just been updated: the build line and the SHA-256
 * table (an HTML <details> block the in-app renderer would show as text).
 */
export function cleanReleaseNotes(body: string): string {
  return body
    .replace(/<details>[\s\S]*?<\/details>/gi, '')
    .split('\n')
    .filter((line) => !/^PMF Ops \S+ for .+, built from /.test(line) && !/^A beta: only installs on the beta update channel/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** The sections scripts/release-notes.mjs writes, in the order it writes them. */
export type ReleaseSectionKind = 'breaking' | 'feat' | 'fix' | 'improve' | 'other'

const SECTION_KINDS: Record<string, ReleaseSectionKind> = {
  'breaking changes': 'breaking',
  'new features': 'feat',
  fixes: 'fix',
  improvements: 'improve',
  'other changes': 'other'
}

export interface ReleaseNoteItem {
  /** The commit scope as a label ("VPN", "Monitoring"), or empty. */
  scope: string
  title: string
  /** Seven characters of the commit, when the notes link it. */
  sha: string | null
  url: string | null
  /** The first paragraph of a feature commit's body, when it is prose. */
  description: string | null
  /** The list a feature commit's body opens with, when it is a list. */
  bullets: string[]
}

export interface ReleaseNoteSection {
  kind: ReleaseSectionKind
  items: ReleaseNoteItem[]
  /** Entries past the per-section cap, which the notes only count. */
  more: number
}

export interface ParsedReleaseNotes {
  sections: ReleaseNoteSection[]
  /** The compare link at the end of the notes. */
  changelogUrl: string | null
}

/** Undoes release-notes.mjs's escapeInline: the text is shown as text, not markdown. */
function unescapeInline(s: string): string {
  return s.replace(/\\([\\`*_<>[\]])/g, '$1').replace(/@\u200b/g, '@')
}

const ITEM_RE = /^- (?:\*\*(.+?):\*\* )?(.*?)(?: \(\[([0-9a-f]{7,40})\]\((https:\/\/[^)\s]+)\)\))?$/
const MORE_RE = /^…and (\d+) more$/

/**
 * Reads notes written by scripts/release-notes.mjs (after cleanReleaseNotes)
 * into sections and entries, so the dialog can lay each entry out as a title
 * with its description under it instead of one run-on line.
 *
 * Null for anything that is not in that shape (a release written by hand, or
 * by an older script): the dialog shows those as plain markdown instead.
 */
export function parseReleaseNotes(body: string): ParsedReleaseNotes | null {
  const sections: ReleaseNoteSection[] = []
  let changelogUrl: string | null = null
  let section: ReleaseNoteSection | null = null
  let item: ReleaseNoteItem | null = null

  for (const raw of body.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd()
    if (!line.trim()) continue
    const heading = /^##\s+(.+)$/.exec(line)
    if (heading) {
      const kind = SECTION_KINDS[heading[1].trim().toLowerCase()]
      if (!kind) return null
      section = { kind, items: [], more: 0 }
      sections.push(section)
      item = null
      continue
    }
    const changelog = /^\*\*Full changelog:\*\*\s+(https:\/\/\S+)$/.exec(line)
    if (changelog) {
      changelogUrl = changelog[1]
      section = null
      item = null
      continue
    }
    // The summary sentence above the first section repeats the counts the
    // sections show; anything else outside a section means an unknown shape.
    if (!section) {
      if (sections.length === 0 && !line.startsWith('-') && !line.startsWith('#')) continue
      return null
    }
    if (line.startsWith('- ')) {
      const more = MORE_RE.exec(line.slice(2).trim())
      if (more) {
        section.more += Number(more[1])
        item = null
        continue
      }
      const m = ITEM_RE.exec(line)
      if (!m) return null
      item = {
        scope: m[1] ? unescapeInline(m[1]) : '',
        title: unescapeInline(m[2].trim()),
        sha: m[3] ? m[3].slice(0, 7) : null,
        url: m[4] ?? null,
        description: null,
        bullets: []
      }
      section.items.push(item)
      continue
    }
    if (/^\s+/.test(line) && item) {
      const text = line.trim()
      if (text.startsWith('- ')) item.bullets.push(unescapeInline(text.slice(2).trim()))
      else item.description = item.description ? `${item.description} ${unescapeInline(text)}` : unescapeInline(text)
      continue
    }
    return null
  }
  if (sections.length === 0 || sections.every((s) => s.items.length === 0)) return null
  return { sections, changelogUrl }
}

/** How many entries a section stands for, counting the ones past the cap. */
export function sectionCount(section: ReleaseNoteSection): number {
  return section.items.length + section.more
}
