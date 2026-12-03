import { describe, expect, it } from 'vitest'
import {
  bugBundleFileName,
  bugBundleRequest,
  bugBundleTitle,
  bugBundleZip,
  redactTraceLine,
  type BugBundleInput
} from '../src/main/services/bugBundle'
import { zipFiles } from '../src/main/services/zipWriter'
import { readZip } from './setup/readZip'

// The bug report is a .zip the person saves and sends to the maintainer. What
// is pinned here is what goes into it, and what never does: no secret survives
// into any file, whether it came from the recording, the person's own words or
// the AI's summary, and the recording is left out when they say so.

const at = (s: number): string => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString()
const line = (s: number, fields: Record<string, unknown>): string => JSON.stringify({ t: at(s), ...fields })

const TRACE = [
  line(0, { event: 'session-start', version: '1.2.3', platform: 'win32', arch: 'x64' }),
  line(1, { event: 'ui', a: 'nav', to: 'tunnels' }),
  line(2, { event: 'ui', a: 'click', target: 'button "Unlock"', where: 'tunnels' }),
  line(3, { event: 'ui', a: 'input', target: 'field "Master password"', hidden: true, length: 14 }),
  // A secret that reached an error message, which the writer should have caught
  // and this catches again: in a JSON value, it must not break the line either.
  line(4, { event: 'ipc', ch: 'tunnels:list', ok: false, ms: 12, error: 'vault refused: API_KEY=sk-live-0123456789abcdef' }),
  line(5, { event: 'console', level: 'error', message: 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz' }),
  line(6, { event: 'session-stop' })
]

const PEM = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----'

function input(over: Partial<BugBundleInput> = {}, req: Partial<BugBundleInput['request']> = {}): BugBundleInput {
  return {
    request: {
      title: '',
      description: 'The tunnel list stays empty after unlocking the vault',
      expected: 'My three tunnels are listed',
      draft: null,
      include: { recording: true },
      ...req
    },
    version: '1.2.3',
    os: 'Windows',
    platform: 'win32 x64 10.0.22631',
    generatedAt: new Date(Date.UTC(2026, 11, 3, 14, 12)),
    diagnostics: 'PMF Ops diagnostics\nversion: 1.2.3\n[counts]\nservers: 4\n',
    trace: TRACE,
    traceTruncated: false,
    ...over
  }
}

const files = (i: BugBundleInput): Map<string, string> =>
  new Map([...readZip(bugBundleZip(i))].map(([k, v]) => [k, v.toString('utf8')]))

describe('the zip writer', () => {
  it('writes an archive any unzip can read back, byte for byte', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 255])
    const text = 'héllo wörld\n'.repeat(500)
    const back = readZip(zipFiles([{ name: 'a.txt', data: text }, { name: 'dir/b.png', data: png }, { name: 'empty.txt', data: '' }]))
    expect([...back.keys()]).toEqual(['a.txt', 'dir/b.png', 'empty.txt'])
    expect(back.get('a.txt')?.toString('utf8')).toBe(text)
    expect(back.get('dir/b.png')?.equals(png)).toBe(true)
    expect(back.get('empty.txt')?.length).toBe(0)
  })

  it('compresses text', () => {
    const text = 'the same line again\n'.repeat(2000)
    expect(zipFiles([{ name: 'a.txt', data: text }]).length).toBeLessThan(text.length / 10)
  })

  it('refuses names that would escape the folder it is extracted into, and duplicates', () => {
    expect(() => zipFiles([{ name: '../evil.txt', data: 'x' }])).toThrow()
    expect(() => zipFiles([{ name: 'a.txt', data: 'x' }, { name: 'a.txt', data: 'y' }])).toThrow()
  })
})

describe('what goes into the bundle', () => {
  it('has a readable report, the diagnostics and the debug log', () => {
    const f = files(input())
    expect([...f.keys()]).toEqual(['report.md', 'diagnostics.txt', 'debug-log.jsonl'])

    const report = f.get('report.md') ?? ''
    expect(report).toContain('The tunnel list stays empty after unlocking the vault')
    expect(report).toContain('## What I expected instead')
    expect(report).toContain('My three tunnels are listed')
    expect(report).toContain('**PMF Ops** 1.2.3')
    expect(report).toContain('**OS** Windows (win32 x64 10.0.22631)')
    expect(report).toContain('## Errors')
    expect(report).toContain('## Steps (recorded)')
    expect(report).toContain('clicked button "Unlock"')
    // The report names the other files, so whoever opens it knows what they are.
    expect(report).toContain('`debug-log.jsonl`')
    expect(report).toContain('`diagnostics.txt`')

    expect(f.get('diagnostics.txt')).toContain('servers: 4')
    expect(f.get('debug-log.jsonl')?.trim().split('\n')).toHaveLength(TRACE.length)
  })

  it('titles the report from the description when no title was given', () => {
    expect(files(input()).get('report.md')).toMatch(/^# The tunnel list stays empty/)
    expect(bugBundleTitle(input())).toBe('The tunnel list stays empty after unlocking the vault')
    // No words: from the last error, which is redacted like the rest.
    const t = bugBundleTitle(input({}, { description: '' }))
    expect(t).toMatch(/tunnels/)
    expect(t).not.toContain('sk-live')
  })

  it('says when nothing was recorded, and has no log file', () => {
    const f = files(input({ trace: [] }))
    expect([...f.keys()]).toEqual(['report.md', 'diagnostics.txt'])
    expect(f.get('report.md')).toContain('_Nothing was recorded._')
  })

  it('leaves the recording out when the person unticks it', () => {
    const f = files(input({}, { include: { recording: false } }))
    expect([...f.keys()]).toEqual(['report.md', 'diagnostics.txt'])
    const report = f.get('report.md') ?? ''
    expect(report).toContain('chose not to include the recording')
    expect(report).not.toContain('clicked button "Unlock"')
    expect(report).not.toContain('## Errors')
  })

  it('carries the AI summary when there is one', () => {
    expect(files(input({}, { draft: 'Unlocking does not reload tunnels.' })).get('report.md')).toContain(
      'Unlocking does not reload tunnels.'
    )
  })

  it('says when the recording was cut at the cap', () => {
    expect(files(input({ traceTruncated: true })).get('report.md')).toMatch(/cut at the 8 MB cap/)
  })
})

describe('what never goes into the bundle', () => {
  const secrets = ['sk-live-0123456789abcdef', 'abcdefghijklmnopqrstuvwxyz', 'b3BlbnNzaC1rZXktdjEAAAAA', 'hunter2-db-pass', 'AKIAABCDEFGHIJKLMNOP']

  it('redacts secrets wherever they came from', () => {
    const f = files(
      input(
        { diagnostics: 'version: 1.2.3\nnote: AKIAABCDEFGHIJKLMNOP\n' },
        {
          // Pasted into the description by mistake, and into the AI's summary.
          description: `It fails with DB_PASSWORD=hunter2-db-pass and this key:\n${PEM}`,
          draft: 'The token Bearer abcdefghijklmnopqrstuvwxyz was rejected.'
        }
      )
    )
    for (const [name, text] of f) {
      for (const s of secrets) expect(text, `${s} reached ${name}`).not.toContain(s)
    }
    expect(f.get('report.md')).toContain('[REDACTED]')
  })

  it('keeps each debug log line valid JSON after redacting it', () => {
    const log = files(input()).get('debug-log.jsonl') ?? ''
    for (const l of log.trim().split('\n')) expect(() => JSON.parse(l), l).not.toThrow()
    expect(log).toContain('API_KEY=[REDACTED]')
    expect(redactTraceLine('not json TOKEN=abc123456')).toBe('not json TOKEN=[REDACTED]')
  })

  it('records only the length of what was typed into a secret field', () => {
    const report = files(input()).get('report.md') ?? ''
    expect(report).toContain('typed 14 characters into field "Master password"')
  })
})

describe('the request from the window', () => {
  it('is shape-checked and capped', () => {
    const r = bugBundleRequest({ description: 'x'.repeat(50_000), expected: 7, draft: '   ', include: { recording: false } })
    expect(r.description.length).toBe(20_000)
    expect(r.expected).toBe('')
    expect(r.draft).toBeNull()
    expect(r.include.recording).toBe(false)
    expect(bugBundleRequest(null)).toEqual({ title: '', description: '', expected: '', draft: null, include: { recording: true } })
  })

  it('names the file by date and time', () => {
    expect(bugBundleFileName(new Date(2026, 11, 3, 9, 5))).toBe('pmf-ops-bug-report-2026-12-03-0905.zip')
  })
})
