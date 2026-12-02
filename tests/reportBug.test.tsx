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
import { ReportBugModal } from '../src/renderer/src/components/common/ReportBugModal'
import { ISSUES_BASE, ISSUE_TEMPLATE, issueUrl } from '../src/renderer/src/lib/reportBug'
import { useApp } from '../src/renderer/src/store/app'
import { useToasts } from '../src/renderer/src/store/toast'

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

const BUNDLE = {
  text: 'PMF Ops bug report\nversion: 0.36.12\n\n[trace]\n  {"event":"ipc"}\n',
  version: '0.36.12',
  os: 'macOS' as const,
  events: 1,
  truncated: false
}

type SaveResult =
  | { ok: true; path: string }
  | { ok: false; cancelled: true }
  | { ok: false; error: string }

type DraftResult = ({ ok: true; draft: string } | { ok: false; error: string }) & { bundle: typeof BUNDLE }

/** The debug slice the dialog uses, with every half recorded.
 *
 *  `build: null` stands for a report that cannot be collected: an old preload
 *  with no `build` method, or a collector in main that threw. */
function stub(
  save: SaveResult = { ok: true, path: '/Users/x/Downloads/pmf-ops-bug-report-2026-01-01.txt' },
  build: typeof BUNDLE | null = BUNDLE,
  draft: DraftResult = { ok: true, draft: 'Summary\nThe tunnel list is empty after unlock.', bundle: BUNDLE }
): {
  saveFn: ReturnType<typeof vi.fn>
  buildFn: ReturnType<typeof vi.fn>
  draftFn: ReturnType<typeof vi.fn>
  open: ReturnType<typeof vi.fn>
} {
  const buildFn = vi.fn().mockResolvedValue(build)
  const saveFn = vi.fn().mockResolvedValue(save)
  const draftFn = vi.fn().mockResolvedValue(draft)
  stubBridge({
    debug: {
      ...(build === null ? { build: vi.fn().mockRejectedValue(new Error('collector threw')) } : { build: buildFn }),
      save: saveFn,
      aiDraft: draftFn,
      event: vi.fn()
    }
  })
  const open = vi.fn().mockReturnValue(null)
  vi.spyOn(window, 'open').mockImplementation(open as unknown as typeof window.open)
  return { saveFn, buildFn, draftFn, open }
}

const messages = (): string[] => useToasts.getState().toasts.map((t) => t.message)

beforeEach(() => {
  vi.restoreAllMocks()
  useToasts.getState().clear()
  useApp.getState().setModal(null)
  useApp.getState().setSettings({ debugLogEnabled: false })
  useBugReport.getState().reset()
})

describe('the bug button opens the report dialog', () => {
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

  it('opens the dialog and writes nothing on the press itself', async () => {
    const { saveFn, open } = stub()
    render(<StatusBar />)

    await userEvent.click(button())

    await waitFor(() => expect(useApp.getState().modal).toBe('report-bug'))
    expect(saveFn).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('the palette reaches the same dialog', async () => {
    stub()
    const { container } = render(<CommandPalette />)
    const hit = [...container.querySelectorAll('.palette-item')].find(
      (el) => el.querySelector('.p-title')?.textContent === 'Report a bug'
    )
    expect(hit, 'the palette has no "Report a bug" entry').toBeTruthy()

    await userEvent.click(hit as HTMLElement)

    await waitFor(() => expect(useApp.getState().modal).toBe('report-bug'))
  })
})

describe('describe it, and your own AI gathers the rest', () => {
  // Rendered as the app renders it: open. A draft that finishes while the
  // dialog is closed says so with a toast; one that finishes in view does not.
  beforeEach(() => useApp.getState().setModal('report-bug'))

  const describeIt = async (): Promise<void> => {
    await userEvent.type(screen.getByRole('textbox'), 'Tunnels vanish after unlocking the vault')
  }
  const saveButton = (): HTMLElement => screen.getByRole('button', { name: /Save report/ })

  it('cannot send an empty description', () => {
    stub()
    render(<ReportBugModal />)
    expect(screen.getByRole('button', { name: /^Send$/ }).hasAttribute('disabled')).toBe(true)
  })

  it('drafts with the AI on Send, and writes and opens nothing while it does', async () => {
    const { draftFn, saveFn, open } = stub()
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /^Send$/ }))

    await waitFor(() =>
      expect(draftFn).toHaveBeenCalledWith({ engine: 'claude', description: 'Tunnels vanish after unlocking the vault' })
    )
    await waitFor(() => expect(saveButton()).toBeTruthy())
    expect(saveFn).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('shows the whole report, description, draft and trace, before anything is written', async () => {
    stub()
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /^Send$/ }))

    await waitFor(() => expect(screen.getByText(/\[trace\]/)).toBeTruthy())
    const said = document.body.textContent ?? ''
    expect(said).toContain('Tunnels vanish after unlocking the vault')
    expect(said).toContain('The tunnel list is empty after unlock.')
    // The preview is a gate: the trace carries error text, and an error names
    // the host it failed to reach.
    expect(said).toMatch(/hostnames cannot be/i)
  })

  it('opens the issue form only after the file is really written', async () => {
    const { saveFn, open } = stub()
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /^Send$/ }))
    await waitFor(() => expect(saveButton()).toBeTruthy())

    await userEvent.click(saveButton())

    await waitFor(() => expect(saveFn).toHaveBeenCalled())
    const written = saveFn.mock.calls[0][0] as string
    expect(written).toContain('Tunnels vanish after unlocking the vault')
    expect(written).toContain(BUNDLE.text)
    expect(open).toHaveBeenCalledWith(issueUrl(BUNDLE.version, BUNDLE.os), '_blank', 'noopener,noreferrer')
    await waitFor(() => expect(document.body.textContent).toContain('pmf-ops-bug-report-2026-01-01.txt'))
  })

  it('says CANCELLED when the user cancels the save dialog, and opens no browser', async () => {
    const { open } = stub({ ok: false, cancelled: true })
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /^Send$/ }))
    await waitFor(() => expect(saveButton()).toBeTruthy())

    await userEvent.click(saveButton())

    await waitFor(() => expect(messages()[0]).toMatch(/cancelled/i))
    expect(messages()[0]).toMatch(/not saved/i)
    expect(document.body.textContent).not.toMatch(/Saved to/)
    expect(open).not.toHaveBeenCalled()
  })

  it('says why when the write fails', async () => {
    const { open } = stub({ ok: false, error: 'EACCES: permission denied' })
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /^Send$/ }))
    await waitFor(() => expect(saveButton()).toBeTruthy())

    await userEvent.click(saveButton())

    await waitFor(() => expect(messages()[0]).toMatch(/EACCES/))
    expect(open).not.toHaveBeenCalled()
  })

  it('still sends the diagnostics when the AI cannot draft', async () => {
    stub(undefined, BUNDLE, { ok: false, error: 'Claude Code was not found.', bundle: BUNDLE })
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /^Send$/ }))

    await waitFor(() => expect(document.body.textContent).toMatch(/Claude Code was not found/))
    expect(saveButton().hasAttribute('disabled')).toBe(false)
    expect(document.body.textContent).toMatch(/\[trace\]/)
  })

  it('can skip the AI and send the diagnostics as they are', async () => {
    const { draftFn } = stub()
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /Send without AI/ }))

    await waitFor(() => expect(saveButton()).toBeTruthy())
    expect(draftFn).not.toHaveBeenCalled()
    expect(document.body.textContent).toMatch(/\[trace\]/)
  })

  it('cannot save when the report could not be collected', async () => {
    stub({ ok: true, path: '/x' }, null)
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /Send without AI/ }))

    await waitFor(() => expect(document.body.textContent).toMatch(/could not be collected/i))
    // There is deliberately no fallback text to save: a file that claims to be
    // a bug report and is not one is worse than no file.
    expect(screen.queryByRole('button', { name: /Save report/ })).toBeNull()
  })

  it('stops the capture on Send, so the reporter need not remember to', async () => {
    stub()
    useApp.getState().setSettings({ debugLogEnabled: true })
    render(<ReportBugModal />)
    await describeIt()
    await userEvent.click(screen.getByRole('button', { name: /^Send$/ }))

    await waitFor(() => expect(useApp.getState().settings.debugLogEnabled).toBe(false))
  })

  it('starts the recording from here, without sending anyone to Settings', async () => {
    stub()
    render(<ReportBugModal />)

    const start = screen.getByRole('button', { name: /Start recording/ })
    expect(document.body.textContent).not.toMatch(/Settings . Advanced . Debug mode/)

    await userEvent.click(start)

    await waitFor(() => expect(useApp.getState().settings.debugLogEnabled).toBe(true))
    expect(useApp.getState().modal).toBeNull()
    expect(messages()[0]).toMatch(/reproduce/i)
  })
})

describe('the issue URL carries the two short fields and nothing else', () => {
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

  it('permits only template, version and os', () => {
    expect([...url().searchParams.keys()].sort()).toEqual(['os', 'template', 'version'])
  })

  it('never carries a body, a title or a fragment', () => {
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
