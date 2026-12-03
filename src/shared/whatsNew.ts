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
 * release, as semver has it.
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
  return x[4] < y[4] ? -1 : 1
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
    .filter((line) => !/^PMF Ops \S+ for .+, built from /.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
