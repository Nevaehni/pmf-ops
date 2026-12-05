#!/usr/bin/env node
// The notes on each of this fork's releases, written from the commits since the
// previous release. Used by .github/workflows/fork-release.yml.
//
// Commits here follow Conventional Commits, `type(scope): subject`, with a body
// that says what changed for the user. That is enough to write notes without
// anyone keeping a changelog by hand:
//
//   New features   feat      subject, and the body's first paragraph or list
//   Fixes          fix       subject
//   Improvements   perf, refactor, style, ui
//   Other changes  anything that is not a conventional commit
//   Maintenance    docs, test, ci, build, chore, deps: folded, since none of
//                  them changes what a user sees
//
// A beta (a version ending in -beta.N, built from dev) says so at the top, and
// who is offered it.
//
// A `!` after the type, or a `BREAKING CHANGE:` footer, also lists the commit
// under "Breaking changes" at the top. Merge commits are left out (each commit
// a merge brings in is listed on its own), and so are commits whose subject
// repeats one already listed, which is what a cherry-pick looks like.
//
//   node scripts/release-notes.mjs --version 0.65.2 --previous v0.65.1 \
//     --sha <commit> --repo OWNER/REPO --artifacts artifacts > notes.md

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * The commit the first release is compared with, since it has no previous
 * release. A commit rather than a tag: no tag names it in this repository.
 */
export const STARTED_FROM = { version: '0.65.0', commit: '173ac53c05a5868956134f11dde27af7201ffd99' }

const CONVENTIONAL = /^(?<type>[a-z]+)(?:\((?<scope>[^)]*)\))?(?<bang>!)?:\s*(?<subject>.+)$/i

const SECTIONS = [
  {
    key: 'feat',
    title: 'New features',
    one: 'new feature',
    types: ['feat', 'feature']
  },
  { key: 'fix', title: 'Fixes', one: 'fix', types: ['fix'] },
  {
    key: 'improve',
    title: 'Improvements',
    one: 'improvement',
    types: ['perf', 'refactor', 'style', 'ui', 'ux']
  },
  { key: 'other', title: 'Other changes', one: 'other change', types: [] },
  {
    key: 'chore',
    title: 'Maintenance',
    one: 'maintenance change',
    types: ['docs', 'test', 'tests', 'ci', 'build', 'chore', 'deps', 'revert']
  }
]

/** Scopes that read better as their usual spelling than capitalised. */
const SCOPE_NAMES = {
  ai: 'AI',
  api: 'API',
  ci: 'CI',
  cli: 'CLI',
  frp: 'FRP',
  http: 'HTTP',
  i18n: 'Language',
  mcp: 'MCP',
  rdp: 'RDP',
  sftp: 'SFTP',
  ssh: 'SSH',
  ui: 'UI',
  vpn: 'VPN',
  ux: 'UX'
}

/** At most this many entries per section; the rest are counted. */
const PER_SECTION = 80
/** At most this many characters of a feature's description. */
const DESCRIPTION_MAX = 360
/** A list in a feature's description: at most this many items, each this long. */
const BULLETS_MAX = 5
const BULLET_MAX = 200

const capitalise = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s)

export function scopeLabel(scope) {
  if (!scope) return ''
  return scope
    .split(/[,/]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => SCOPE_NAMES[part.toLowerCase()] ?? capitalise(part.replace(/[-_]/g, ' ')))
    .join(', ')
}

/** Trailers such as Co-Authored-By, which are about the commit, not the change. */
const TRAILER = /^[A-Za-z][\w-]*(?: [\w-]+)?:\s|^BREAKING[ -]CHANGE:/

/** Prose cut at a sentence end within the limit, or at a word with an ellipsis. */
export function clip(text, max = DESCRIPTION_MAX) {
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const stop = Math.max(head.lastIndexOf('. '), head.lastIndexOf('; '))
  if (stop > max / 3) return head.slice(0, stop + 1)
  return `${head.slice(0, head.lastIndexOf(' ')).trimEnd()}…`
}

/**
 * What a feature commit's body says about it: its first paragraph as one line
 * of prose, or, when the body is a bullet list, up to BULLETS_MAX of its items.
 * A paragraph that ends in a colon introduces the list after it, so the list
 * is used. Trailers (Co-Authored-By and the like) are never a description.
 * @returns {string[]} prose is one element; a list is one per item, each
 *   starting with "- "
 */
export function describe(body) {
  const paragraphs = String(body ?? '')
    .replace(/\r/g, '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p) => !p.split('\n').every((l) => TRAILER.test(l.trim())))
  let first = paragraphs[0]
  if (!first) return []
  const isList = (p) => /^[-*] /.test(p)
  if (!isList(first) && first.endsWith(':') && paragraphs[1] && isList(paragraphs[1])) first = paragraphs[1]
  if (isList(first)) {
    const items = []
    for (const line of first.split('\n')) {
      const t = line.trim()
      if (/^[-*] /.test(t)) items.push(t.slice(2).trim())
      else if (items.length && t) items[items.length - 1] += ` ${t}`
    }
    const shown = items.slice(0, BULLETS_MAX).map((i) => `- ${clip(i, BULLET_MAX)}`)
    if (items.length > BULLETS_MAX) shown.push(`- …and ${items.length - BULLETS_MAX} more`)
    return shown
  }
  return [
    clip(
      first
        .split('\n')
        .map((l) => l.trim())
        .join(' ')
    )
  ]
}

/**
 * @param {{ sha: string, subject: string, body: string }} commit
 * @returns {{ section: string, scope: string, subject: string, description: string[], breaking: boolean, sha: string }}
 */
export function classify(commit) {
  const subject = String(commit.subject ?? '').trim()
  const body = String(commit.body ?? '')
  const m = CONVENTIONAL.exec(subject)
  const breaking = Boolean(m?.groups.bang) || /^BREAKING[ -]CHANGE:/m.test(body)
  if (!m)
    return {
      section: 'other',
      scope: '',
      subject: capitalise(subject),
      description: [],
      breaking,
      sha: commit.sha
    }
  const type = m.groups.type.toLowerCase()
  const section = SECTIONS.find((s) => s.types.includes(type))?.key ?? 'other'
  return {
    section,
    scope: scopeLabel(m.groups.scope),
    subject: capitalise(m.groups.subject.trim()),
    description: section === 'feat' ? describe(body) : [],
    breaking,
    sha: commit.sha
  }
}

/** Markdown that GitHub would otherwise read as a mention, a link or markup. */
function escapeInline(s) {
  return s.replace(/([\\`*_<>[\]])/g, '\\$1').replace(/@(?=[A-Za-z0-9])/g, '@\u200b')
}

function entry(e, repo, withDescription) {
  const scope = e.scope ? `**${escapeInline(e.scope)}:** ` : ''
  const link = repo ? ` ([${e.sha.slice(0, 7)}](https://github.com/${repo}/commit/${e.sha}))` : ''
  const line = `- ${scope}${escapeInline(e.subject)}${link}`
  if (!withDescription || e.description.length === 0) return line
  // Indented under the entry: prose as a paragraph of it, a list as its sub-list.
  return [
    line,
    ...e.description.map((d) => `  ${d.startsWith('- ') ? `- ${escapeInline(d.slice(2))}` : escapeInline(d)}`)
  ].join('\n')
}

function list(entries, repo, withDescription) {
  const shown = entries.slice(0, PER_SECTION).map((e) => entry(e, repo, withDescription))
  const rest = entries.length - shown.length
  if (rest > 0) shown.push(`- …and ${rest} more`)
  return shown.join('\n')
}

/**
 * @param {{
 *   version: string, previous: string | null, sha: string, repo?: string,
 *   commits: { sha: string, subject: string, body: string }[],
 *   files: { name: string, sha256: string }[], platforms?: string
 * }} input  commits newest first, as git log prints them
 */
export function releaseNotes({ version, previous, sha, repo, commits, files, platforms = 'Windows' }) {
  const seen = new Set()
  const entries = []
  for (const c of commits) {
    const key = String(c.subject ?? '')
      .trim()
      .toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    entries.push(classify(c))
  }
  const by = (key) => entries.filter((e) => e.section === key)
  const counts = SECTIONS.map((s) => [s, by(s.key).length]).filter(([s, n]) => n > 0 && s.key !== 'chore')
  const out = []

  const beta = /-beta\.\d+$/.test(version)
  out.push(
    `PMF Ops ${version} for ${platforms}, built from \`${sha.slice(0, 12)}\` on this fork's \`${beta ? 'dev' : 'main'}\`.`
  )
  if (beta) {
    out.push(
      '',
      'A beta: only installs on the beta update channel are offered it (Settings → General → Update channel).'
    )
  }
  out.push('')
  if (!previous) {
    out.push('The first release from this fork.')
  } else if (entries.length === 0) {
    out.push(`No changes since ${previous} beyond the build itself.`)
  } else {
    const summary = counts.map(([s, n]) => `${n} ${n === 1 ? s.one : s.title.toLowerCase()}`)
    const since =
      previous === STARTED_FROM.commit ? 'Everything in the first release' : `Since ${previous}`
    if (summary.length) out.push(`${since}: ${summary.join(', ')}.`)
  }

  const breaking = entries.filter((e) => e.breaking)
  if (breaking.length) {
    out.push('', '## Breaking changes', '', list(breaking, repo, true))
  }
  for (const s of SECTIONS) {
    const items = by(s.key)
    if (!items.length) continue
    if (s.key === 'chore') {
      out.push(
        '',
        '<details>',
        `<summary>Maintenance (${items.length}): documentation, tests, build and CI</summary>`,
        '',
        list(items, repo, false),
        '',
        '</details>'
      )
    } else {
      out.push('', `## ${s.title}`, '', list(items, repo, s.key === 'feat'))
    }
  }

  if (previous && repo) {
    out.push('', `**Full changelog:** https://github.com/${repo}/compare/${previous}...v${version}`)
  }

  if (files.length) {
    out.push('', '<details>', '<summary>SHA-256 checksums</summary>', '', '| File | SHA-256 |', '|---|---|')
    for (const f of files) out.push(`| \`${f.name}\` | \`${f.sha256}\` |`)
    out.push('', '</details>')
  }
  return `${out.join('\n')}\n`
}

/** Commits in previous..sha, newest first, without merges. */
export function readCommits(previous, sha) {
  if (!previous) return []
  const raw = execFileSync('git', ['log', '--no-merges', '--format=%H%x1f%s%x1f%b%x1e', `${previous}..${sha}`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  return raw
    .split('\x1e')
    .map((r) => r.replace(/^\n/, ''))
    .filter((r) => r.trim())
    .map((r) => {
      const [hash, subject, body] = r.split('\x1f')
      return { sha: hash.trim(), subject: subject ?? '', body: body ?? '' }
    })
}

export function hashFiles(dir) {
  return readdirSync(dir)
    .sort()
    .map((name) => join(dir, name))
    .filter((p) => statSync(p).isFile())
    .map((p) => ({
      name: p.slice(dir.length + 1),
      sha256: createHash('sha256').update(readFileSync(p)).digest('hex')
    }))
}

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function main() {
  const version = arg('--version')
  const sha = arg('--sha')
  if (!version || !sha) {
    console.error(
      'usage: release-notes.mjs --version X.Y.Z --sha COMMIT [--previous TAG] [--repo OWNER/REPO] [--artifacts DIR]'
    )
    process.exit(2)
  }
  const previous = arg('--previous') || STARTED_FROM.commit
  const dir = arg('--artifacts')
  process.stdout.write(
    releaseNotes({
      version,
      previous,
      sha,
      repo: arg('--repo'),
      platforms: arg('--platforms') ?? 'Windows',
      commits: readCommits(previous, sha),
      files: dir ? hashFiles(dir) : []
    })
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
