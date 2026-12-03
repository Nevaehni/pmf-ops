import { describe, expect, it } from 'vitest'
import { errors, parseTrace, reportMarkdown, suggestTitle, timeline, type TraceEvent } from '../src/shared/bugTimeline'

// "Record, do the thing, Stop" has to be a report a maintainer can act on
// without asking what was clicked. These pin that the recording reads as what
// the person did and what the app answered, in a report anyone can read.

const at = (s: number): string => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString()
const ev = (s: number, fields: Record<string, unknown>): TraceEvent => ({ t: at(s), event: 'ui', ...fields }) as TraceEvent

const RECORDING: TraceEvent[] = [
  { t: at(0), event: 'session-start', version: '1.2.3', platform: 'win32', arch: 'x64' },
  ev(0, { a: 'nav', to: 'tunnels' }),
  ev(1, { a: 'click', target: 'button "Connect"', where: 'tunnels' }),
  { t: at(2), event: 'ipc', ch: 'tunnels:list', ok: true, ms: 5 },
  { t: at(3), event: 'ipc', ch: 'ssh:connect', ok: false, ms: 3012, error: 'Permission denied (publickey)' },
  ev(4, { a: 'toast', kind: 'error', message: 'Could not connect to web-1' }),
  ev(5, { a: 'input', target: 'field "Password"', hidden: true, length: 12 }),
  ev(6, { a: 'input', target: 'field "Host"', value: 'web-1' }),
  ev(7, { a: 'click', target: 'button "Retry"' }),
  ev(8, { a: 'click', target: 'button "Retry"' }),
  ev(9, { a: 'click', target: 'button "Retry"' })
]

describe('the timeline', () => {
  const lines = timeline(RECORDING)

  it('says what the person did and what failed, in order, with offsets', () => {
    const text = lines.join('\n')
    expect(text).toMatch(/\+0\.0s\s+recording started \(PMF Ops 1\.2\.3, win32 x64\)/)
    expect(text).toContain('clicked button "Connect" (in tunnels)')
    expect(text).toContain('app: ssh:connect FAILED after 3012ms: Permission denied (publickey)')
    expect(text).toContain('app said (error): "Could not connect to web-1"')
    expect(text).toContain('typed into field "Host": "web-1"')
    expect(text.indexOf('Connect')).toBeLessThan(text.indexOf('FAILED'))
  })

  it('leaves out fast calls that worked, and never shows a hidden field’s text', () => {
    const text = lines.join('\n')
    expect(text).not.toContain('tunnels:list')
    expect(text).toContain('typed 12 characters into field "Password"')
    expect(text).toContain('hidden')
  })

  it('folds a repeated step into one line with a count', () => {
    expect(lines.filter((l) => l.includes('Retry'))).toEqual([expect.stringMatching(/clicked button "Retry"\s+\(×3\)$/)])
  })

  it('keeps the start and the end of a very long recording', () => {
    const many = Array.from({ length: 1000 }, (_, i) => ev(i, { a: 'click', target: `button "b${i}"` }))
    const out = timeline(many)
    expect(out.length).toBeLessThanOrEqual(401)
    expect(out[0]).toContain('b0"')
    expect(out.at(-1)).toContain('b999"')
    expect(out.some((l) => l.includes('left out'))).toBe(true)
  })
})

describe('errors and the title', () => {
  it('pulls the errors out, once each', () => {
    const errs = errors([...RECORDING, { t: at(10), event: 'ipc', ch: 'ssh:connect', ok: false, ms: 3012, error: 'Permission denied (publickey)' }])
    expect(errs).toEqual(['app: ssh:connect FAILED after 3012ms: Permission denied (publickey)', 'app said (error): "Could not connect to web-1"'])
  })

  it('titles a report from the person’s words, else the last error and page, else the page', () => {
    expect(suggestTitle('Tunnels vanish\nmore', RECORDING)).toBe('Tunnels vanish')
    expect(suggestTitle('', RECORDING)).toBe('tunnels: app said (error): "Could not connect to web-1"')
    expect(suggestTitle('', [ev(0, { a: 'nav', to: 'Settings / backup' })])).toBe('Something went wrong in Settings / backup')
    expect(suggestTitle('', [])).toBe('Bug report')
  })

  it('reads a trace line by line, skipping a line cut at the cap', () => {
    expect(parseTrace([JSON.stringify(RECORDING[1]), '{"t":"x","event":', 'null', JSON.stringify({ event: 'ui' })])).toHaveLength(1)
  })
})

describe('the report', () => {
  const parts = { title: 'Tunnels vanish', description: '', version: '1.2.3', os: 'Windows', events: RECORDING, recording: 'included' as const }

  it('works without a description, and leads with what went wrong', () => {
    const md = reportMarkdown(parts)
    expect(md).toMatch(/^# Tunnels vanish\n/)
    expect(md).toContain('_Not described: the recorded steps below show it._')
    expect(md.indexOf('## What does not work')).toBeLessThan(md.indexOf('## Errors'))
    expect(md.indexOf('## Errors')).toBeLessThan(md.indexOf('## Steps'))
    expect(md).toContain('**PMF Ops** 1.2.3')
  })

  it('has expected-instead and the AI summary only when they were given', () => {
    expect(reportMarkdown(parts)).not.toContain('## What I expected instead')
    expect(reportMarkdown(parts)).not.toContain('## Summary')
    const md = reportMarkdown({ ...parts, expected: 'They stay', draft: 'A summary' })
    expect(md).toContain('## What I expected instead\nThey stay')
    expect(md).toContain('A summary')
  })

  it('says why there are no steps', () => {
    expect(reportMarkdown({ ...parts, events: [], recording: 'none' })).toContain('_Nothing was recorded._')
    expect(reportMarkdown({ ...parts, events: [], recording: 'excluded' })).toContain('chose not to include')
  })

  it('cannot be broken out of its code block by backticks in the trace', () => {
    const md = reportMarkdown({ ...parts, events: [ev(0, { a: 'click', target: 'button "a ```` b"' })] })
    expect(md).toContain('`````text')
  })
})
