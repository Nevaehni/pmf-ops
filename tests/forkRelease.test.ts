import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { load } from 'js-yaml'
import { nextForkVersion, publishTarget } from '../scripts/fork-version.mjs'
import { RELEASES_PAGE, RELEASE_OWNER, RELEASE_REPO } from '../src/shared/releaseSource'

/**
 * This fork's own releases: "the updater must check the fork, and a workflow
 * should build new versions on its own".
 *
 * Three things have to stay true for that to work, and each fails silently:
 * every release must be a higher version than the last (or the updater never
 * offers it), the build must look for updates in the repository it is
 * published to (or it updates from somewhere else), and the workflow must not
 * run upstream (where release.yml is the release process).
 */

const SLUG = `${RELEASE_OWNER}/${RELEASE_REPO}`
describe('the version a fork release ships as', () => {
  it('starts PMF Ops at 0.1.0, apart from upstream’s numbers', () => {
    expect(nextForkVersion({ released: [], tags: [] })).toEqual({ version: '0.1.0', previous: null })
  })

  it('goes one patch past the newest release, whatever order they are listed in', () => {
    const released = ['v0.1.0', 'v0.1.2', 'v0.1.1']
    expect(nextForkVersion({ released, tags: released })).toEqual({ version: '0.1.3', previous: 'v0.1.2' })
  })

  it('skips a tag that exists without a release', () => {
    expect(nextForkVersion({ released: [], tags: ['v0.1.0', 'v0.1.1'] }).version).toBe('0.1.2')
  })

  it('ignores prerelease tags, which are not on the channel these builds use', () => {
    expect(nextForkVersion({ released: ['v0.7.0-beta.1'], tags: [] }).version).toBe('0.1.0')
  })
})

describe('where a build looks for its updates', () => {
  it('is the same repository in electron-builder.yml, dev-app-update.yml and the app', () => {
    const builder = readFileSync('electron-builder.yml', 'utf8')
    expect(publishTarget(builder)).toBe(SLUG)
    // The workflow reads it with a pattern; a real parser must agree.
    const parsed = load(builder) as { publish: { provider: string; owner: string; repo: string } }
    expect(parsed.publish.provider).toBe('github')
    expect(`${parsed.publish.owner}/${parsed.publish.repo}`).toBe(SLUG)

    const dev = load(readFileSync('dev-app-update.yml', 'utf8')) as { provider: string; owner: string; repo: string }
    expect(dev.provider).toBe('github')
    expect(`${dev.owner}/${dev.repo}`).toBe(SLUG)

    expect(RELEASES_PAGE).toBe(`https://github.com/${SLUG}/releases/latest`)
  })

  it('is where the updater sends a build that cannot install an update itself', () => {
    const src = readFileSync('src/main/services/updater.ts', 'utf8')
    expect(src).toMatch(/shell\.openExternal\(RELEASES_PAGE\)/)
    expect(src).not.toMatch(/github\.com\/[\w.-]+\/[\w.-]+\/releases/)
  })

  it('is checked by the command the workflow runs, which fails on any other repository', () => {
    const run = (slug: string): number => {
      try {
        execFileSync(process.execPath, ['scripts/fork-version.mjs', '--check-publish', slug], { stdio: 'pipe' })
        return 0
      } catch (e) {
        return (e as { status: number }).status
      }
    }
    expect(run(SLUG)).toBe(0)
    expect(run(SLUG.toLowerCase())).toBe(0)
    expect(run('OpsMaxx/OpsMaxx')).toBe(1)
  })
})

interface Step {
  name?: string
  uses?: string
  run?: string
  if?: string
  with?: Record<string, unknown>
}
interface Job {
  if?: string
  needs?: string | string[]
  steps?: Step[]
}

describe('the fork release workflow', () => {
  const wf = load(readFileSync('.github/workflows/fork-release.yml', 'utf8')) as {
    on: { workflow_run?: { workflows: string[]; branches: string[] } }
    jobs: Record<string, Job>
  }
  const ci = load(readFileSync('.github/workflows/ci.yml', 'utf8')) as { name: string }
  const steps = (job: string): Step[] => wf.jobs[job].steps ?? []

  it('never runs in upstream’s repository, where release.yml is the release process', () => {
    expect(wf.jobs.plan.if).toMatch(/github\.repository != 'OpsMaxx\/OpsMaxx'/)
    for (const name of ['build', 'release']) expect(wf.jobs[name].needs).toContain('plan')
  })

  it('releases only after CI passed on a push to main', () => {
    // By name: renaming CI would otherwise stop every release without a word.
    expect(wf.on.workflow_run?.workflows).toEqual([ci.name])
    expect(wf.on.workflow_run?.branches).toEqual(['main'])
    expect(wf.jobs.plan.if).toMatch(/conclusion == 'success'/)
    expect(wf.jobs.plan.if).toMatch(/workflow_run\.event == 'push'/)
  })

  it('checks where builds will update from before deciding anything', () => {
    expect(steps('plan').findIndex((s) => /--check-publish/.test(s.run ?? ''))).toBeLessThan(
      steps('plan').findIndex((s) => /--released/.test(s.run ?? ''))
    )
  })

  it('uploads the manifests the updater reads, and the OpenVPN source the licence requires', () => {
    const paths = steps('build')
      .map((s) => String(s.with?.path ?? ''))
      .join('\n')
    expect(paths).toMatch(/release\/latest\*\.yml/)
    expect(paths).toMatch(/\.openvpn-src\/\*\.tar\.gz/)
  })

  it('makes a release public only after every file is attached', () => {
    const upload = steps('release').findIndex((s) => (s.uses ?? '').includes('action-gh-release'))
    const publish = steps('release').findIndex((s) => /--draft=false/.test(s.run ?? ''))
    expect(steps('release')[upload].with?.draft).toBe(true)
    expect(publish).toBeGreaterThan(upload)
  })
})

describe('CI in the fork', () => {
  const ci = load(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
    concurrency?: { group: string; 'cancel-in-progress': unknown }
    jobs: Record<string, Job & { strategy?: { matrix?: { os?: string[]; exclude?: Record<string, string>[] } } }>
  }
  const UPSTREAM_ONLY = "github.repository == 'OpsMaxx/OpsMaxx'"

  it('cancels a run that a newer push has made moot, outside upstream', () => {
    expect(ci.concurrency?.group).toMatch(/github\.ref/)
    expect(String(ci.concurrency?.['cancel-in-progress'])).toMatch(/github\.repository != 'OpsMaxx\/OpsMaxx'/)
  })

  it('packs no macOS build, which it does not ship, while upstream still does', () => {
    const matrix = ci.jobs.pack.strategy?.matrix
    expect(matrix?.os).toContain('macos-latest')
    expect(matrix?.exclude).toContainEqual({ os: 'macos-latest', fork: 'true' })
  })

  it('leaves upstream’s winget check to upstream', () => {
    expect(ci.jobs.winget.if).toBe(UPSTREAM_ONLY)
  })

  it('cross-compiles the sidecar only for what it ships', () => {
    const step = (ci.jobs.check.steps ?? []).find((s) => /build:sidecar/.test(s.run ?? ''))
    expect(step?.run).toContain('win32-x64 linux-x64')
    expect(step?.run).toContain('"$GITHUB_REPOSITORY" = "OpsMaxx/OpsMaxx"')
  })
})
