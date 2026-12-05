#!/usr/bin/env node
// The version the next PMF Ops release ships as, and a check that a build will
// look for its updates in the repository it is being published to.
//
// Used by .github/workflows/fork-release.yml, which publishes a release for
// every push to main and a beta for every push to dev. package.json's version
// is not used for releases; the version is chosen here instead:
//
//   - 0.1.0 for the first release;
//   - after that, one patch above the newest release, so every release is
//     newer than the one before it and the updater offers it;
//   - skipping any version whose tag already exists, so a release is never
//     attached to a commit a tag already names.
//
// Releases are plain x.y.z, and only plain x.y.z counts towards them: a beta
// never moves the next release's number.
//
// A beta is the next release's number with -beta.N after it: 0.1.6-beta.1,
// then 0.1.6-beta.2, and once 0.1.6 is released, 0.1.7-beta.1. The suffix is
// what puts it on electron-updater's beta channel, and what marks it as a beta
// in the status bar. Every beta is newer than the release before it and older
// than the release it leads to, so a beta user is offered that release too.
//
//   node scripts/fork-version.mjs --released released.txt --tags tags.txt
//     prints {"version":"0.1.1","previous":"v0.1.0"}; `previous` is the tag
//     of the newest release, or null before the first one.
//
//   node scripts/fork-version.mjs --beta --released released.txt --tags tags.txt
//     prints {"version":"0.1.1-beta.1","previous":"v0.1.0"}; `previous` is the
//     tag of the newest release or beta, whichever is newer.
//
//   node scripts/fork-version.mjs --check-publish OWNER/REPO
//     exits 1 unless electron-builder.yml publishes to OWNER/REPO.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const PLAIN = /^v?(\d+)\.(\d+)\.(\d+)$/
const BETA = /^v?(\d+)\.(\d+)\.(\d+)-beta\.(\d+)$/

/** [major, minor, patch], or null for anything that is not plain x.y.z. */
export function parse(v) {
  const m = PLAIN.exec(String(v ?? '').trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

const fmt = (p) => p.join('.')
const bump = (p) => [p[0], p[1], p[2] + 1]
export function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

/** PMF Ops' first release. */
export const FIRST_VERSION = '0.1.0'

/**
 * @param {{ released: string[], tags: string[] }} input
 *   released: this repository's release tags; tags: every tag in it.
 * @returns {{ version: string, previous: string | null }}
 */
export function nextForkVersion({ released, tags }) {
  const shipped = released
    .map((tag) => ({ tag: String(tag).trim(), v: parse(tag) }))
    .filter((r) => r.v)
    .sort((x, y) => compare(x.v, y.v))
  const newest = shipped.at(-1) ?? null
  let next = newest ? bump(newest.v) : parse(FIRST_VERSION)
  const taken = new Set(tags.map(parse).filter(Boolean).map(fmt))
  while (taken.has(fmt(next))) next = bump(next)
  return { version: fmt(next), previous: newest ? newest.tag : null }
}

/**
 * [major, minor, patch, beta], with beta Infinity for a release, or null for
 * anything that is neither x.y.z nor x.y.z-beta.N. Ordered so that
 * 0.1.5 < 0.1.6-beta.1 < 0.1.6-beta.2 < 0.1.6, as semver orders them.
 */
function parseAny(v) {
  const s = String(v ?? '').trim()
  const plain = parse(s)
  if (plain) return [...plain, Infinity]
  const m = BETA.exec(s)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : null
}

/**
 * The next beta: the number the next release will have, with -beta.N after
 * it, N one past the highest beta of that number released or tagged.
 *
 * @param {{ released: string[], tags: string[] }} input  as nextForkVersion
 * @returns {{ version: string, previous: string | null }}
 *   previous: the newest release or beta, which is what this one follows.
 */
export function nextBetaVersion({ released, tags }) {
  const base = nextForkVersion({ released, tags }).version
  let n = 0
  for (const tag of [...released, ...tags]) {
    const m = BETA.exec(String(tag).trim())
    if (m && `${m[1]}.${m[2]}.${m[3]}` === base) n = Math.max(n, Number(m[4]))
  }
  const newest =
    released
      .map((tag) => ({ tag: String(tag).trim(), v: parseAny(tag) }))
      .filter((r) => r.v)
      .sort((x, y) => {
        for (let i = 0; i < 4; i++) if (x.v[i] !== y.v[i]) return x.v[i] < y.v[i] ? -1 : 1
        return 0
      })
      .at(-1) ?? null
  return { version: `${base}-beta.${n + 1}`, previous: newest ? newest.tag : null }
}

/**
 * owner/repo from electron-builder.yml's top-level `publish` block, or null.
 * Read with a pattern rather than a YAML parser because the job that runs it
 * has not installed anything, and the block is three flat keys.
 */
export function publishTarget(yml) {
  const block = /^publish:\s*\n((?:[ \t]+.*\n?)+)/m.exec(String(yml))
  if (!block) return null
  const owner = /^\s+owner:\s*['"]?([^'"\s#]+)/m.exec(block[1])
  const repo = /^\s+repo:\s*['"]?([^'"\s#]+)/m.exec(block[1])
  return owner && repo ? `${owner[1]}/${repo[1]}` : null
}

const lines = (file) =>
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function main() {
  const expected = arg('--check-publish')
  if (expected !== undefined) {
    const actual = publishTarget(readFileSync('electron-builder.yml', 'utf8'))
    // GitHub compares owner and repository names without regard to case.
    if (!actual || actual.toLowerCase() !== expected.toLowerCase()) {
      console.error(
        `electron-builder.yml publishes to ${actual ?? 'nothing'}, but this is ${expected}. ` +
          'Builds released here would look for their updates there. Change `publish` in ' +
          'electron-builder.yml, dev-app-update.yml and src/shared/releaseSource.ts together.'
      )
      process.exit(1)
    }
    console.log(`publish target ${actual} matches this repository`)
    return
  }
  const released = arg('--released') ? lines(arg('--released')) : []
  const tags = arg('--tags') ? lines(arg('--tags')) : []
  const next = process.argv.includes('--beta') ? nextBetaVersion : nextForkVersion
  console.log(JSON.stringify(next({ released, tags })))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
