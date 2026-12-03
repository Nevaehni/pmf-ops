import { describe, expect, it } from 'vitest'
import { releaseNotes } from '../scripts/release-notes.mjs'
import { cleanReleaseNotes, parseReleaseNotes, sectionCount } from '../src/shared/whatsNew'

const sha = (ch: string): string => ch.repeat(40)
const repo = 'Nevaehni/pmf-ops'

/** Notes as the release workflow writes them, then as the app receives them. */
function written(commits: { sha: string; subject: string; body: string }[]): string {
  return cleanReleaseNotes(
    releaseNotes({ version: '0.1.3', previous: 'v0.1.2', sha: sha('f'), repo, commits, files: [{ name: 'a.exe', sha256: '00' }] })
  )
}

describe('reading release notes into sections and entries', () => {
  it('reads what scripts/release-notes.mjs writes, title and description apart', () => {
    const parsed = parseReleaseNotes(
      written([
        {
          sha: sha('a'),
          subject: 'feat(vpn): Edit an OpenVPN profile in one click',
          body: 'Edit configuration lists:\n\n- the servers as rows\n- the whole `.ovpn` file'
        },
        { sha: sha('b'), subject: 'feat: Warn when Caps Lock is on', body: 'The prompts now say "Caps Lock is on" under the field.' },
        { sha: sha('c'), subject: 'fix: no more [value] in the message', body: '' },
        { sha: sha('d'), subject: 'refactor: faster tree', body: '' },
        { sha: sha('e'), subject: 'docs: readme', body: '' }
      ])
    )
    expect(parsed).not.toBeNull()
    expect(parsed!.sections.map((s) => s.kind)).toEqual(['feat', 'fix', 'improve'])
    const [vpn, caps] = parsed!.sections[0].items
    expect(vpn).toMatchObject({
      scope: 'VPN',
      title: 'Edit an OpenVPN profile in one click',
      sha: 'aaaaaaa',
      url: `https://github.com/${repo}/commit/${sha('a')}`,
      description: null,
      bullets: ['the servers as rows', 'the whole `.ovpn` file']
    })
    expect(caps.description).toBe('The prompts now say "Caps Lock is on" under the field.')
    // Escaped markdown comes back as the text the commit had.
    expect(parsed!.sections[1].items[0].title).toBe('No more [value] in the message')
    expect(parsed!.changelogUrl).toBe(`https://github.com/${repo}/compare/v0.1.2...v0.1.3`)
  })

  it('counts entries past the per-section cap', () => {
    const commits = Array.from({ length: 85 }, (_, i) => ({ sha: sha('a'), subject: `fix: thing ${i}`, body: '' }))
    const fixes = parseReleaseNotes(written(commits))!.sections[0]
    expect(fixes.items).toHaveLength(80)
    expect(fixes.more).toBe(5)
    expect(sectionCount(fixes)).toBe(85)
  })

  it('reads breaking changes as their own section', () => {
    const parsed = parseReleaseNotes(written([{ sha: sha('a'), subject: 'feat!: new data format', body: '' }]))
    expect(parsed!.sections.map((s) => s.kind)).toEqual(['breaking', 'feat'])
  })

  it('leaves notes it does not recognise to the markdown renderer', () => {
    expect(parseReleaseNotes('Just a paragraph somebody wrote by hand.')).toBeNull()
    expect(parseReleaseNotes('## Highlights\n\n- Something')).toBeNull()
    expect(parseReleaseNotes('## New features\n\n- Faster\n\n| a | b |')).toBeNull()
    expect(parseReleaseNotes('')).toBeNull()
  })
})
