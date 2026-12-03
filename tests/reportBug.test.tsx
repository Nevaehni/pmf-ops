// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { ActivityBar } from '../src/renderer/src/components/layout/ActivityBar'
import { StatusBar } from '../src/renderer/src/components/layout/StatusBar'
import { useBugReport } from '../src/renderer/src/store/bugReport'
import { CommandPalette } from '../src/renderer/src/components/palette/CommandPalette'
import { BugReportPanel } from '../src/renderer/src/components/common/BugReportPanel'
import { ISSUES_BASE, ISSUE_TEMPLATE, issueUrl } from '../src/renderer/src/lib/reportBug'
import { useApp } from '../src/renderer/src/store/app'
import { useToasts } from '../src/renderer/src/store/toast'

// Then it became a dialog that covered the app and would not go on without a
// description, even after a recording had captured everything. It is now a
// floating panel: record, do the thing, Stop, Create issue.
//
// Reporting a bug was seven steps across two applications, and step one was
// knowing to look in Settings > Advanced. Then it became one silent click that
// wrote a file into the downloads folder nobody had agreed to and claimed the
// file had been saved whenever nothing had thrown -- including every time the
// user cancelled the save dialog.
//
// So what is asserted here is the CONSENT and the HONESTY, not just the effect:
// nothing is written and no browser opens until the user has had the text on
// screen and pressed the button under it, and what the app then says about the
// file is what actually happened to it.

const TRACE = [
  JSON.stringify({ t: '2026-01-01T10:00:00.000Z', event: 'ui', a: 'nav', to: 'tunnels' }),
  JSON.stringify({ t: '2026-01-01T10:00:01.000Z', event: 'ui', a: 'click', target: 'button "Unlock"', where: 'tunnels' }),
  JSON.stringify({ t: '2026-01-01T10:00:02.000Z', event: 'ipc', ch: 'tunnels:list', ok: false, ms: 12, error: 'vault is locked' })
]

const BUNDLE = {
  text: 'PMF Ops bug report\nversion: 0.36.12\n\n[trace]\n  {"event":"ipc"}\n',
  version: '0.36.12',
  os: 'macOS' as const,
  events: 3,
  truncated: false,
  trace: TRACE,
  recording: false
}

type SaveResult =
  | { ok: true; path: string }
  | { ok: false; cancelled: true }
  | { ok: false; error: string }

type DraftResult = ({ ok: true; draft: string } | { ok: false; error: string }) & { bundle: typeof BUNDLE }

type IssueResult =
  | { ok: true; url: string; number: number | null; gistUrl: string | null }
  | { ok: false; reason: 'no-gh' | 'signed-out' | 'failed'; error: string }

/** The debug slice the panel uses, with every half recorded.
 *
 *  `build: null` stands for a report that cannot be collected: an old preload
 *  with no `build` method, or a collector in main that threw. */
function stub(
  opts: {
    save?: SaveResult
    build?: typeof BUNDLE | null
    draft?: DraftResult
    issue?: IssueResult
  } = {}
): {
  saveFn: ReturnType<typeof vi.fn>
  buildFn: ReturnType<typeof vi.fn>
  draftFn: ReturnType<typeof vi.fn>
  issueFn: ReturnType<typeof vi.fn>
  open: ReturnType<typeof vi.fn>
} {
  const build = opts.build === undefined ? BUNDLE : opts.build
  const buildFn = vi.fn().mockResolvedValue(build)
  const saveFn = vi.fn().mockResolvedValue(opts.save ?? { ok: true, path: '/Users/x/Downloads/pmf-ops-bug-report-2026-01-01.txt' })
  const draftFn = vi.fn().mockResolvedValue(opts.draft ?? { ok: true, draft: 'Summary\nThe tunnel list is empty after unlock.', bundle: BUNDLE })
  const issueFn = vi
    .fn()
    .mockResolvedValue(opts.issue ?? { ok: true, url: 'https://github.com/Nevaehni/pmf-ops/issues/42', number: 42, gistUrl: null })
  stubBridge({
    debug: {
      ...(build === null ? { build: vi.fn().mockRejectedValue(new Error('collector threw')) } : { build: buildFn }),
      save: saveFn,
      aiDraft: draftFn,
      createIssue: issueFn,
      status: vi.fn().mockResolvedValue({ enabled: true, events: 7 }),
      action: vi.fn(),
      event: vi.fn()
    }
  })
  const open = vi.fn().mockReturnValue(null)
  vi.spyOn(window, 'open').mockImplementation(open as unknown as typeof window.open)
  return { saveFn, buildFn, draftFn, issueFn, open }
}

const messages = (): string[] => useToasts.getState().toasts.map((t) => t.message)

beforeEach(() => {
  vi.restoreAllMocks()
  useToasts.getState().clear()
  useApp.getState().setModal(null)
  useApp.getState().setSettings({ debugLogEnabled: false })
  useBugReport.getState().reset()
  useBugReport.getState().hide()
  useBugReport.getState().setMinimized(false)
  useBugReport.getState().setUseAi(false)
})

describe('the bug button opens the report panel', () => {
  const button = (): HTMLElement => screen.getByRole('button', { name: /^Report a bug/ })

  it('is in the status bar, not on the rail', () => {
    stub()
    render(<StatusBar />)
    expect(button()).toBeTruthy()
    cleanup()
    render(<ActivityBar />)
    expect(screen.queryByRole('button', { name: /^Report a bug/ })).toBeNull()
  })

  it('says it is recording while debug mode is on, on the control that opens it', () => {
    stub()
    useApp.getState().setSettings({ debugLogEnabled: true })
    render(<StatusBar />)
    // A capture running silently is the failure mode this indicator exists for,
    // and the sentence is on the button because a bare dot reads equally as
    // "recording" and as "something is broken".
    expect(button().getAttribute('title')).toMatch(/recording/i)
  })

  it('opens the panel, not a dialog, and writes nothing on the press itself', async () => {
    const { saveFn, issueFn, open } = stub()
    render(<StatusBar />)

    await userEvent.click(button())

    await waitFor(() => expect(useBugReport.getState().open).toBe(true))
    // Not a modal: the app behind it stays usable while the person reproduces.
    expect(useApp.getState().modal).toBeNull()
    expect(saveFn).not.toHaveBeenCalled()
    expect(issueFn).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('the palette reaches the same panel', async () => {
    stub()
    const { container } = render(<CommandPalette />)
    const hit = [...container.querySelectorAll('.palette-item')].find(
      (el) => el.querySelector('.p-title')?.textContent === 'Report a bug'
    )
    expect(hit, 'the palette has no "Report a bug" entry').toBeTruthy()

    await userEvent.click(hit as HTMLElement)

    await waitFor(() => expect(useBugReport.getState().open).toBe(true))
  })
})

describe('record, do the thing, stop: nothing has to be typed', () => {
  beforeEach(() => useBugReport.getState().show())

  const createButton = (): HTMLElement => screen.getByRole('button', { name: /Create issue/ })

  it('is a region that floats, with close and minimise, not a dialog', async () => {
    stub()
    render(<BugReportPanel />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('region', { name: /Report a bug/ })).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: /Minimi[sz]e/ }))
    expect(useBugReport.getState().minimized).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: /^Close$/ }))
    expect(useBugReport.getState().open).toBe(false)
  })

  it('starts the recording from here, without sending anyone to Settings', async () => {
    stub()
    render(<BugReportPanel />)

    await userEvent.click(screen.getByRole('button', { name: /Start recording/ }))

    await waitFor(() => expect(useApp.getState().settings.debugLogEnabled).toBe(true))
    expect(useApp.getState().modal).toBeNull()
    // The panel stays open while the person reproduces.
    expect(useBugReport.getState().open).toBe(true)
  })

  it('stops the recording and builds the report on Stop, with an empty description', async () => {
    const { buildFn, draftFn } = stub()
    useApp.getState().setSettings({ debugLogEnabled: true })
    render(<BugReportPanel />)

    const stop = screen.getAllByRole('button', { name: /Stop/ })[0]
    expect(stop.hasAttribute('disabled')).toBe(false)
    await userEvent.click(stop)

    await waitFor(() => expect(createButton()).toBeTruthy())
    expect(useApp.getState().settings.debugLogEnabled).toBe(false)
    expect(buildFn).toHaveBeenCalled()
    // The AI is opt-in.
    expect(draftFn).not.toHaveBeenCalled()
    // A title is written from what the recording caught.
    expect(useBugReport.getState().title).toMatch(/vault is locked/)
    expect(document.body.textContent).toMatch(/1 error/)
  })

  it('shows the exact issue body before anything is posted, and says it is public', async () => {
    const { issueFn } = stub()
    useBugReport.getState().setDescription('Tunnels vanish after unlocking the vault')
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('button', { name: /Prepare/ }))
    await waitFor(() => expect(createButton()).toBeTruthy())

    await userEvent.click(screen.getByRole('button', { name: /Preview/ }))

    const said = document.body.textContent ?? ''
    expect(said).toContain('Tunnels vanish after unlocking the vault')
    expect(said).toContain('clicked button "Unlock"')
    expect(said).toContain('tunnels:list FAILED')
    expect(said).toMatch(/public/i)
    expect(issueFn).not.toHaveBeenCalled()
  })

  it('files the issue on Create issue and links to it', async () => {
    const { issueFn, saveFn } = stub()
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('button', { name: /Prepare/ }))
    await waitFor(() => expect(createButton()).toBeTruthy())

    await userEvent.click(createButton())

    await waitFor(() => expect(issueFn).toHaveBeenCalledTimes(1))
    expect(issueFn.mock.calls[0][0]).toMatchObject({ description: '', draft: null })
    expect((issueFn.mock.calls[0][0] as { title: string }).title).toMatch(/vault is locked/)
    await waitFor(() => expect(screen.getByRole('link', { name: /Open issue/ }).getAttribute('href')).toBe('https://github.com/Nevaehni/pmf-ops/issues/42'))
    expect(saveFn).not.toHaveBeenCalled()
  })

  it('drafts with the person’s own AI only when they ask for it', async () => {
    const { draftFn, issueFn } = stub()
    useBugReport.getState().setUseAi(true)
    useBugReport.getState().setDescription('Tunnels vanish')
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('button', { name: /Prepare/ }))
    await waitFor(() => expect(createButton()).toBeTruthy())
    expect(draftFn).toHaveBeenCalledWith({ engine: 'claude', description: 'Tunnels vanish' })

    await userEvent.click(createButton())
    await waitFor(() => expect(issueFn).toHaveBeenCalled())
    expect(issueFn.mock.calls[0][0]).toMatchObject({ draft: 'Summary\nThe tunnel list is empty after unlock.' })
  })

  it('still sends the diagnostics when the AI cannot draft', async () => {
    stub({ draft: { ok: false, error: 'Claude Code was not found.', bundle: BUNDLE } })
    useBugReport.getState().setUseAi(true)
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('button', { name: /Prepare/ }))

    await waitFor(() => expect(document.body.textContent).toMatch(/Claude Code was not found/))
    expect(createButton().hasAttribute('disabled')).toBe(false)
  })

  it('says how to sign in when the GitHub CLI is signed out, and offers the form instead', async () => {
    const { saveFn, open } = stub({ issue: { ok: false, reason: 'signed-out', error: 'not logged in' } })
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('button', { name: /Prepare/ }))
    await waitFor(() => expect(createButton()).toBeTruthy())
    await userEvent.click(createButton())

    await waitFor(() => expect(document.body.textContent).toContain('gh auth login'))

    await userEvent.click(screen.getByRole('button', { name: /Save .*open/i }))
    await waitFor(() => expect(saveFn).toHaveBeenCalled())
    const written = saveFn.mock.calls[0][0] as string
    expect(written).toContain(BUNDLE.text.split('\n')[0])
    expect(written).toContain('clicked button "Unlock"')
    const url = new URL(open.mock.calls[0][0] as string)
    expect(url.searchParams.get('title')).toMatch(/vault is locked/)
  })

  it('says CANCELLED when the user cancels the save dialog, and opens no browser', async () => {
    const { open } = stub({ save: { ok: false, cancelled: true } })
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('button', { name: /Prepare/ }))
    await waitFor(() => expect(createButton()).toBeTruthy())

    await userEvent.click(screen.getByRole('button', { name: /Save .*open/i }))

    await waitFor(() => expect(messages()[0]).toMatch(/cancelled/i))
    expect(open).not.toHaveBeenCalled()
  })

  it('says why when the write fails', async () => {
    const { open } = stub({ save: { ok: false, error: 'EACCES: permission denied' } })
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('button', { name: /Prepare/ }))
    await waitFor(() => expect(createButton()).toBeTruthy())

    await userEvent.click(screen.getByRole('button', { name: /Save .*open/i }))

    await waitFor(() => expect(messages()[0]).toMatch(/EACCES/))
    expect(open).not.toHaveBeenCalled()
  })

  it('cannot send when the report could not be collected', async () => {
    stub({ build: null })
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('button', { name: /Prepare/ }))

    await waitFor(() => expect(document.body.textContent).toMatch(/could not be collected/i))
    // There is deliberately no fallback text to send: a report that claims to
    // be one and is not is worse than none.
    expect(screen.queryByRole('button', { name: /Create issue/ })).toBeNull()
  })
})

describe('the issue URL carries the short fields and nothing else', () => {
  // This was "carries no query string at all", and the reasoning behind that is
  // unchanged and still binding: a pre-filled `?body=` puts the report in the
  // address bar, the browser's history and every proxy log on the way, and
  // GitHub truncates a long URL -- so the [config] section, the half four bugs
  // needed, is exactly the part that would vanish. The file has neither problem.
  //
  // What changed is narrower than it looks. `version` and `os` are two short
  // strings the app already prints on its own Settings screen, bounded by
  // construction -- a semver and one of three literals. The reason a BLOCK
  // cannot go in a URL is its length and its contents, and a version number has
  // neither property. So the rule is not "no query string", it is "these three
  // keys, and never the payload" -- which is what this pins.
  const url = (): URL => new URL(issueUrl('0.40.1', 'macOS'))

  it('permits only template, version, os and the title the person saw', () => {
    expect([...url().searchParams.keys()].sort()).toEqual(['os', 'template', 'version'])
    const titled = new URL(issueUrl('0.40.1', 'macOS', `  Tunnels\n vanish ${'x'.repeat(400)}`))
    expect([...titled.searchParams.keys()].sort()).toEqual(['os', 'template', 'title', 'version'])
    expect((titled.searchParams.get('title') ?? '').length).toBeLessThanOrEqual(200)
    expect(titled.searchParams.get('title')).toMatch(/^Tunnels vanish x/)
  })

  it('never carries a body or a fragment', () => {
    const u = url()
    expect(u.searchParams.get('body')).toBeNull()
    expect(u.searchParams.get('title')).toBeNull()
    expect(u.hash).toBe('')
  })

  it('stays short enough that GitHub cannot truncate anything that matters', () => {
    expect(issueUrl('0.40.1', 'macOS').length).toBeLessThan(300)
  })

  it('points at the bug template, not at the chooser', () => {
    // The chooser asked every reporter to first classify their own bug, which
    // is the question the button they pressed has already answered -- and it
    // takes no parameters, so prefilling anything requires this path.
    expect(url().pathname).toBe('/Nevaehni/pmf-ops/issues/new')
    expect(url().searchParams.get('template')).toBe(ISSUE_TEMPLATE)
    expect(ISSUES_BASE).toBe('https://github.com/Nevaehni/pmf-ops/issues/new')
  })

  it('prefills field ids the template actually has', () => {
    // GitHub matches a query parameter to an issue-form field by its `id` and
    // silently ignores one that matches nothing. Renaming a field in the
    // template would otherwise break the prefill with no signal anywhere.
    const yml = readFileSync('.github/ISSUE_TEMPLATE/bug_report.yml', 'utf8')
    for (const id of ['version', 'os']) expect(yml).toContain(`id: ${id}`)
    // And `os` is a dropdown, so the value has to be one of its option labels
    // verbatim or it selects nothing at all.
    for (const os of ['Windows', 'macOS', 'Linux']) expect(yml).toContain(os)
  })
})
