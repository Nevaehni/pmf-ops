import { describe, expect, it } from 'vitest'
import { cleanReleaseNotes, compareVersions, releasesBetween } from '../src/shared/whatsNew'
import { parseReleases } from '../src/main/services/releaseNotes'
import { releaseNotes as releaseNotesFor } from '../scripts/release-notes.mjs'
import { releasePage } from '../src/shared/releaseSource'

describe('comparing versions', () => {
  it('orders by number, not by text, with a prerelease before its release', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0)
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.9')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.2')).toBe(0)
    expect(compareVersions('1.0.0-beta', '1.0.0-beta.1')).toBeLessThan(0)
    expect(compareVersions('1.0.0-alpha.3', '1.0.0-beta.1')).toBeLessThan(0)
    expect(compareVersions('nonsense', '1.0.0')).toBe(0)
  })
})

describe('which releases an update shows', () => {
  const all = ['0.1.0', '0.1.1', '0.1.2', '0.1.3', '0.1.4'].map((version) => ({ version }))

  it('every one after the old version up to the new one, newest first', () => {
    expect(releasesBetween(all, '0.1.1', '0.1.3').map((r) => r.version)).toEqual(['0.1.3', '0.1.2'])
  })

  it('only the current one when there is no old version', () => {
    expect(releasesBetween(all, null, '0.1.2').map((r) => r.version)).toEqual(['0.1.2'])
  })
})

describe('release notes as the app shows them', () => {
  const body = [
    'PMF Ops 0.1.4 for Windows, built from `abc123def456` on this fork\'s `main`.',
    '',
    'Since 0.1.3: 1 new feature.',
    '',
    '## New features',
    '',
    '- Choose how often live metrics are read',
    '',
    '<details>',
    '<summary>SHA-256 checksums</summary>',
    '',
    '| File | SHA-256 |',
    '</details>'
  ].join('\n')

  it('leave out the build line and the checksums, and keep what changed', () => {
    const shown = cleanReleaseNotes(body)
    expect(shown).not.toMatch(/built from|SHA-256|<details>/)
    expect(shown).toContain('## New features')
    expect(shown.startsWith('Since 0.1.3')).toBe(true)
  })

  it("leave out the line a beta's notes start with, which is for people downloading it by hand", () => {
    const notes = releaseNotesFor({
      version: '0.1.4-beta.2',
      previous: 'v0.1.4-beta.1',
      sha: 'b'.repeat(40),
      commits: [{ sha: 'a'.repeat(40), subject: 'feat: try this', body: '' }],
      files: [{ name: 'App-setup.exe', sha256: 'c'.repeat(64) }]
    })
    const shown = cleanReleaseNotes(notes)
    expect(shown).not.toMatch(/built from|beta update channel|SHA-256/)
    expect(shown.startsWith('Since v0.1.4-beta.1: 1 new feature.')).toBe(true)
  })

  it('are read from published, versioned releases only, and link to github.com only', () => {
    const parsed = parseReleases([
      { tag_name: 'v0.1.4', name: 'v0.1.4', body, html_url: 'https://github.com/x/y/releases/tag/v0.1.4', published_at: '2026-12-01T00:00:00Z' },
      { tag_name: 'v0.1.5', draft: true },
      { tag_name: 'nightly' },
      { tag_name: 'v0.1.3', html_url: 'javascript:alert(1)' }
    ])
    expect(parsed.map((r) => r.version)).toEqual(['0.1.4', '0.1.3'])
    expect(parsed[1].url).toBe(releasePage('0.1.3'))
    expect(parsed[0].body).not.toContain('<details>')
    expect(parseReleases({ message: 'rate limited' })).toEqual([])
  })
})
