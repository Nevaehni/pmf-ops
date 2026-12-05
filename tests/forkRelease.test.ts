import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { load } from 'js-yaml'
import { nextBetaVersion, nextForkVersion, publishTarget } from '../scripts/fork-version.mjs'
import { RELEASES_PAGE, RELEASE_OWNER, RELEASE_REPO } from '../src/shared/releaseSource'

/**
 * This fork's own releases: "the updater must check the fork, and a workflow
 * should build new versions on its own".
 *
 * Three things have to stay true for that to work, and each fails silently:
 * every release must be a higher version than the last (or the updater never
 * offers it), the build must look for updates in the repository it is
 * published to (or it updates from somewhere else), and the plan must come
 * before any build or release.
 */

const SLUG = `${RELEASE_OWNER}/${RELEASE_REPO}`
describe('the version a fork release ships as', () => {
  it('starts PMF Ops at 0.1.0', () => {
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

  it('follows the newest release, not a beta after it', () => {
    const released = ['v0.1.5', 'v0.1.6-beta.1', 'v0.1.6-beta.2']
    expect(nextForkVersion({ released, tags: released })).toEqual({ version: '0.1.6', previous: 'v0.1.5' })
  })
})

describe('the version a beta from dev ships as', () => {
  it('is the next release with -beta.1 after it', () => {
    expect(nextBetaVersion({ released: [], tags: [] })).toEqual({ version: '0.1.0-beta.1', previous: null })
    const released = ['v0.1.4', 'v0.1.5']
    expect(nextBetaVersion({ released, tags: released })).toEqual({ version: '0.1.6-beta.1', previous: 'v0.1.5' })
  })

  it('counts up past every beta of that release, released or only tagged, and follows the newest', () => {
    const released = ['v0.1.5', 'v0.1.6-beta.2', 'v0.1.6-beta.10', 'v0.1.6-beta.9']
    expect(nextBetaVersion({ released, tags: [...released, 'v0.1.6-beta.11'] })).toEqual({
      version: '0.1.6-beta.12',
      previous: 'v0.1.6-beta.10'
    })
  })

  it('moves on to the release after once its release is out', () => {
    const released = ['v0.1.5', 'v0.1.6-beta.3', 'v0.1.6']
    expect(nextBetaVersion({ released, tags: released })).toEqual({ version: '0.1.7-beta.1', previous: 'v0.1.6' })
  })

  it('skips a release number whose tag exists, as a release would', () => {
    expect(nextBetaVersion({ released: ['v0.1.5'], tags: ['v0.1.5', 'v0.1.6'] }).version).toBe('0.1.7-beta.1')
  })

  it('is chosen by the command the workflow runs with --beta', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fork-version-'))
    try {
      writeFileSync(join(dir, 'released.txt'), 'v0.1.5\nv0.1.6-beta.1\n')
      writeFileSync(join(dir, 'tags.txt'), 'v0.1.5\nv0.1.6-beta.1\n')
      const run = (...extra: string[]): unknown =>
        JSON.parse(
          execFileSync(
            process.execPath,
            ['scripts/fork-version.mjs', ...extra, '--released', join(dir, 'released.txt'), '--tags', join(dir, 'tags.txt')],
            { encoding: 'utf8' }
          )
        )
      expect(run('--beta')).toEqual({ version: '0.1.6-beta.2', previous: 'v0.1.6-beta.1' })
      expect(run()).toEqual({ version: '0.1.6', previous: 'v0.1.5' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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
    expect(run('someone-else/pmf-ops')).toBe(1)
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
    on: { push?: { branches: string[] }; workflow_run?: unknown }
    jobs: Record<string, Job>
  }
  const steps = (job: string): Step[] => wf.jobs[job].steps ?? []

  it('plans before it builds or releases anything', () => {
    for (const name of ['build', 'release']) expect(wf.jobs[name].needs).toContain('plan')
  })

  it('releases from a push to main and betas from a push to dev, within this one workflow', () => {
    // Not a separate workflow it waits on.
    expect(wf.on.push?.branches).toEqual(['main', 'dev'])
    expect(wf.on.workflow_run).toBeUndefined()
  })

  it('takes the channel from the branch, and refuses any other branch', () => {
    const choose = steps('plan').find((s) => s.name === 'Choose the channel from the branch')
    expect(choose?.run).toMatch(/main\) echo "channel=stable"/)
    expect(choose?.run).toMatch(/dev\) echo "channel=beta"/)
    expect(choose?.run).toMatch(/\*\) echo "::error::[^\n]*"; exit 1/)
    // Before anything is decided.
    expect(steps('plan').indexOf(choose!)).toBe(1)
    const decide = steps('plan').find((s) => /--released/.test(s.run ?? ''))
    expect(decide?.run).toMatch(/beta=--beta/)
    expect(decide?.run).toMatch(/origin\/\$BRANCH/)
  })

  it('runs main and dev side by side, so a beta never takes the place of a waiting release', () => {
    const raw = load(readFileSync('.github/workflows/fork-release.yml', 'utf8')) as { concurrency: { group: string } }
    expect(raw.concurrency.group).toContain('${{ github.ref_name }}')
  })

  it('publishes a beta as a prerelease, never latest, and does not mirror it', () => {
    const release = steps('release')
    const upload = release.find((s) => (s.uses ?? '').includes('action-gh-release') && s.with?.repository)
    expect(upload?.with?.prerelease).toBe("${{ env.CHANNEL == 'beta' }}")
    const mirror = release.find((s) => (s.uses ?? '').includes('action-gh-release') && !s.with?.repository)
    expect(mirror?.if).toContain("env.CHANNEL == 'stable'")
    const publish = release.find((s) => /--draft=false/.test(s.run ?? ''))
    expect(publish?.run).toMatch(/if \[ "\$CHANNEL" = beta \]; then\n\s+[^\n]*--prerelease --latest=false\n\s+exit 0/)
  })

  it('stops a beta that a release overtook while it was built, before tagging or uploading it', () => {
    const release = steps('release')
    const check = release.findIndex((s) => s.name === 'Check that no release overtook this beta')
    expect(release[check].if).toBe("env.CHANNEL == 'beta'")
    expect(release[check].run).toMatch(/--exclude-pre-releases/)
    expect(check).toBeLessThan(release.findIndex((s) => /git tag/.test(s.run ?? '')))
    expect(check).toBeLessThan(release.findIndex((s) => (s.uses ?? '').includes('action-gh-release')))
  })

  it('gives a beta the manifest the beta channel asks for', () => {
    const name = steps('build').find((s) => s.name === 'Name the update manifest for the beta channel')
    expect(name?.if).toBe("needs.plan.outputs.channel == 'beta'")
    expect(name?.run).toMatch(/cp "\$f" "release\/beta/)
    const paths = steps('build')
      .map((s) => String(s.with?.path ?? ''))
      .join('\n')
    expect(paths).toMatch(/release\/beta\*\.yml/)
  })

  it('builds and releases only, with no test job in the way', () => {
    // The suite runs locally before merging (CLAUDE.md, Releases). A test job
    // here held every release behind a full Linux run.
    expect(wf.jobs.test).toBeUndefined()
    for (const name of ['build', 'release']) expect(wf.jobs[name].needs).not.toContain('test')
  })

  it('publishes to the repository builds update from, not the one it runs in', () => {
    const raw = load(readFileSync('.github/workflows/fork-release.yml', 'utf8')) as { env?: Record<string, string> }
    expect(raw.env?.RELEASE_REPO).toBe(SLUG)
    const check = steps('plan').find((s) => /--check-publish/.test(s.run ?? ''))
    expect(check?.run).toMatch(/--check-publish "\$RELEASE_REPO"/)
    const upload = steps('release').find((s) => (s.uses ?? '').includes('action-gh-release'))
    expect(upload?.with?.repository).toBe('${{ env.RELEASE_REPO }}')
    expect(upload?.with?.token).toBe('${{ secrets.RELEASES_TOKEN }}')
  })

  it('keeps the code repository out of the releases, so it can be private', () => {
    // The updater reads releases anonymously: SLUG is not the code repository.
    expect(SLUG).not.toBe('Nevaehni/pmf-ops')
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

describe('continuous integration', () => {
  it('has no workflow of its own', () => {
    expect(existsSync('.github/workflows/ci.yml')).toBe(false)
    expect(existsSync('.github/workflows/release.yml')).toBe(false)
  })
})
