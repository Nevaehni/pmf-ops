import { describe, it, expect, beforeEach, vi } from 'vitest'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { dialog, shell } from 'electron'
import { buildDebugBundle, reportOs, revealBugBundle, saveBugBundle } from '../src/main/services/debugBundle'
import { readZip } from './setup/readZip'
import {
  debugRecord,
  deleteDebugLog,
  resetDebugLogForTests,
  syncDebugLog
} from '../src/main/services/debugLog'
import { DIAGNOSTICS_HEADING } from '../src/shared/diagnostics'

// The report is the diagnostics block plus the trace, and the properties that
// matter are about the JOIN: the block is carried unchanged rather than
// reworded here, the trace is reported honestly including when it is empty or
// was cut, and the file that comes out says what actually happened to it.

const PROBES = {
  webhook: { enabled: false, hasUrl: false, notifyOnResolved: true },
  aiBridgeRunning: false
}

beforeEach(() => {
  resetDebugLogForTests()
  deleteDebugLog()
  vi.restoreAllMocks()
})

describe('what the report carries', () => {
  it('carries the diagnostics block unchanged', () => {
    const { text } = buildDebugBundle(PROBES)
    // Not reworded, not re-ordered, not filtered again. src/shared/diagnostics.ts
    // owns what that block says and this file may not have a second opinion.
    expect(text).toContain(DIAGNOSTICS_HEADING)
    expect(text).toContain('[config]')
    expect(text).toContain('[counts]')
  })

  it('says plainly when debug mode was never on', () => {
    const { text, events } = buildDebugBundle(PROBES)
    // Zero is the honest answer for a report filed without reproducing
    // anything, and it is the report the old button sent every single time.
    expect(events).toBe(0)
    expect(text).toContain('debug mode was not on')
    expect(text).toContain('(empty)')
  })

  it('carries the trace, indented so a JSON line cannot forge a section heading', () => {
    syncDebugLog({ settings: { debugLogEnabled: true } })
    debugRecord('ipc', { ch: 'ssh:connect', ms: 12, ok: false, error: 'ECONNREFUSED' })

    const { text, events } = buildDebugBundle(PROBES)

    expect(events).toBeGreaterThan(0)
    expect(text).toContain('[trace]')
    expect(text).toContain('  {')
    expect(text).toContain('ssh:connect')
    // A `key: value` reader has to be able to tell a continuation line from a
    // field, and a raw JSON line opening with `[` would read as a heading.
    for (const line of text.split('\n').filter((l) => l.startsWith('{'))) {
      expect(line, 'an unindented JSON line reached the report').toBe('')
    }
  })

  it('reports the version and OS the issue form will be prefilled with', () => {
    const { version, os } = buildDebugBundle(PROBES)
    expect(version).toBeTruthy()
    // One of the dropdown's own labels, verbatim, or GitHub selects nothing.
    expect(['Windows', 'macOS', 'Linux']).toContain(os)
    expect(os).toBe(reportOs())
  })

  it('does not carry the audit logs', () => {
    // pmf-ops-ai-audit.jsonl holds which tool an agent called against which
    // server, and pmf-ops-job-approvals.jsonl which command a human authorised
    // on which host. For "the tunnel panel renders empty" both are noise, and
    // they are the rows SECURITY.md offers as the record of what an AI did on
    // somebody's servers. Nobody chose to attach them, so they are not attached.
    const { text } = buildDebugBundle(PROBES)
    for (const section of ['[ai-audit]', '[local-sessions]', '[job-approvals]', '[credproxy-audit]'])
      expect(text).not.toContain(section)
  })
})

describe('what the save actually reports', () => {
  const target = join(tmpdir(), `pmf-ops-report-test-${process.pid}.zip`)
  const REQ = { title: '', description: 'Tunnels vanish', expected: '', draft: null, include: { recording: true } }

  it('writes the bundle as a zip and returns the path it wrote', async () => {
    rmSync(target, { force: true })
    syncDebugLog({ settings: { debugLogEnabled: true } })
    debugRecord('ipc', { ch: 'ssh:connect', ms: 12, ok: false, error: 'ECONNREFUSED' })
    syncDebugLog({ settings: { debugLogEnabled: false } })
    const ask = vi.spyOn(dialog, 'showSaveDialog').mockResolvedValue({ canceled: false, filePath: target })

    const res = await saveBugBundle(REQ, PROBES)

    expect(res).toMatchObject({ ok: true, path: target, name: basename(target), title: 'Tunnels vanish', os: reportOs() })
    // Offered as a .zip, named by date, in the downloads folder.
    const opts = ask.mock.calls[0].at(-1) as { defaultPath: string; filters: { extensions: string[] }[] }
    expect(opts.defaultPath).toMatch(/pmf-ops-bug-report-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/)
    expect(opts.filters[0].extensions).toEqual(['zip'])
    const files = readZip(readFileSync(target))
    expect([...files.keys()]).toEqual(['report.md', 'diagnostics.txt', 'debug-log.jsonl'])
    expect(files.get('report.md')?.toString('utf8')).toContain('Tunnels vanish')
    expect(files.get('diagnostics.txt')?.toString('utf8')).toContain(DIAGNOSTICS_HEADING)
    expect(files.get('debug-log.jsonl')?.toString('utf8')).toContain('ssh:connect')
  })

  it('writes it 0600, because it holds hostnames', async () => {
    if (process.platform === 'win32') return
    rmSync(target, { force: true })
    vi.spyOn(dialog, 'showSaveDialog').mockResolvedValue({ canceled: false, filePath: target })

    await saveBugBundle(REQ, PROBES)

    expect(statSync(target).mode & 0o777).toBe(0o600)
  })

  it('reports CANCELLED as cancelled, and writes nothing', async () => {
    rmSync(target, { force: true })
    vi.spyOn(dialog, 'showSaveDialog').mockResolvedValue({ canceled: true, filePath: '' })

    const res = await saveBugBundle(REQ, PROBES)

    // An earlier save path returned `true` whenever nothing threw, so a
    // cancelled save was reported to the user as a file in their downloads
    // folder that did not exist. A boolean could not tell the two apart; this
    // shape has to.
    expect(res).toEqual({ ok: false, cancelled: true })
    expect(existsSync(target)).toBe(false)
  })

  it('reports why when the write fails', async () => {
    vi.spyOn(dialog, 'showSaveDialog').mockResolvedValue({
      canceled: false,
      filePath: join(tmpdir(), 'no-such-directory-here', 'report.zip')
    })

    const res = await saveBugBundle(REQ, PROBES)

    expect(res.ok).toBe(false)
    expect(res.ok === false && 'error' in res ? res.error : '').toBeTruthy()
  })

  it('shows the saved file in its folder, and only that file', async () => {
    rmSync(target, { force: true })
    vi.spyOn(dialog, 'showSaveDialog').mockResolvedValue({ canceled: false, filePath: target })
    const reveal = vi.spyOn(shell, 'showItemInFolder')
    await saveBugBundle(REQ, PROBES)

    expect(revealBugBundle()).toBe(true)
    expect(reveal).toHaveBeenCalledWith(target)

    // Moved or deleted since: says so rather than opening a folder on nothing.
    rmSync(target, { force: true })
    expect(revealBugBundle()).toBe(false)
  })
})
