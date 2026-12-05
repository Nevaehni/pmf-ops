import { describe, expect, it } from 'vitest'
import {
  STARTED_FROM,
  classify,
  clip,
  describe as describeBody,
  releaseNotes,
  scopeLabel
} from '../scripts/release-notes.mjs'

const c = (subject: string, body = '', sha = 'a'.repeat(40)): { sha: string; subject: string; body: string } => ({
  sha,
  subject,
  body
})

const notes = (commits: ReturnType<typeof c>[], previous: string | null = 'v1.0.0'): string =>
  releaseNotes({
    version: '1.0.1',
    previous,
    sha: 'b'.repeat(40),
    repo: 'Owner/repo',
    commits,
    files: [{ name: 'App-setup.exe', sha256: 'c'.repeat(64) }]
  })

describe('release notes', () => {
  it('says a beta is one, built from dev, and who is offered it', () => {
    const beta = releaseNotes({
      version: '1.0.1-beta.2',
      previous: 'v1.0.1-beta.1',
      sha: 'b'.repeat(40),
      commits: [c('feat: try this')],
      files: []
    })
    expect(beta).toMatch(/^PMF Ops 1\.0\.1-beta\.2 for Windows, built from `b{12}` on this fork's `dev`\./)
    expect(beta).toMatch(/only installs on the beta update channel are offered it/)
    expect(beta).toMatch(/Since v1\.0\.1-beta\.1: 1 new feature\./)

    const release = notes([c('feat: try this')])
    expect(release).toMatch(/on this fork's `main`\./)
    expect(release).not.toMatch(/beta/)
  })

  it('groups conventional commits into features, fixes, improvements and the rest', () => {
    const md = notes([
      c('feat(ai): choose the model', 'Lists the models the CLI offers.\n\nCo-Authored-By: X <x@y>'),
      c('fix(tray): restore the window'),
      c('perf: faster start'),
      c('docs: explain the release'),
      c('Record the merged branches')
    ])
    expect(md).toMatch(/Since v1\.0\.0: 1 new feature, 1 fix, 1 improvement, 1 other change\./)
    const order = ['## New features', '## Fixes', '## Improvements', '## Other changes', 'Maintenance (1)'].map((h) =>
      md.indexOf(h)
    )
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(md).toContain('- **AI:** Choose the model')
    expect(md).toContain('  Lists the models the CLI offers.')
    expect(md).not.toContain('Co-Authored-By')
    // Maintenance is folded.
    expect(md).toMatch(/<details>\n<summary>Maintenance \(1\)/)
    expect(md).toContain('https://github.com/Owner/repo/compare/v1.0.0...v1.0.1')
    expect(md).toContain('| `App-setup.exe` | `' + 'c'.repeat(64) + '` |')
  })

  it('puts breaking changes first and drops repeated subjects', () => {
    const md = notes([c('feat(api)!: drop the old route'), c('fix: one thing'), c('fix: one thing')])
    expect(md.indexOf('## Breaking changes')).toBeLessThan(md.indexOf('## New features'))
    expect(md.match(/One thing/g)).toHaveLength(1)
    expect(classify(c('fix: x', 'BREAKING CHANGE: config moved')).breaking).toBe(true)
  })

  it('keeps a body written as a list as a list, and cuts prose at a sentence', () => {
    expect(describeBody('- one\n  continued\n- two\n\nTrailer: x')).toEqual(['- one continued', '- two'])
    expect(describeBody('Palette and type:\n\n- navy\n- cyan')).toEqual(['- navy', '- cyan'])
    expect(describeBody('Co-Authored-By: X <x@y>')).toEqual([])
    expect(clip('First sentence here. ' + 'word '.repeat(100), 50)).toBe('First sentence here.')
  })

  it('cannot mention people or inject markup from a commit message', () => {
    const md = notes([c('feat: thanks @someone for <img src=x>')])
    expect(md).not.toMatch(/@someone/)
    expect(md).toContain('\\<img')
  })

  it('says what it is when there is no previous release or nothing changed', () => {
    expect(notes([], null)).toContain('The first release from this fork.')
    expect(notes([])).toContain('No changes since v1.0.0')
  })

  it('says what PMF Ops adds when compared with the upstream release it started from', () => {
    expect(notes([c('feat: one')], STARTED_FROM.commit)).toContain(
      'Everything in the first release: 1 new feature.'
    )
  })

  it('spells common scopes the usual way', () => {
    expect(scopeLabel('mcp')).toBe('MCP')
    expect(scopeLabel('ssh,vault')).toBe('SSH, Vault')
    expect(scopeLabel('fork-release')).toBe('Fork release')
  })
})
