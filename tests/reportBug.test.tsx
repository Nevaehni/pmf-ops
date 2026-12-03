// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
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

// The bug report is a floating panel: describe it, record it happening, and
// Prepare report saves a .zip the person sends to the maintainer. No GitHub
// account or token is involved, and nothing is sent from the app.
//
// What is asserted here is the CONSENT and the HONESTY as well as the effect:
// nothing is written until the person presses Prepare report and picks a place
// in the save dialog, and what the panel then says about the file is what
// actually happened to it. And the layout: recording must not move, hide or
// empty any field (it used to swap the whole form out on Stop, description
// included).

type SaveResult =
  | { ok: true; path: string; name: string; title: string; version: string; os: 'Windows' | 'macOS' | 'Linux' }
  | { ok: false; cancelled: true }
  | { ok: false; error: string }

type DraftResult = { ok: true; draft: string } | { ok: false; error: string }

const SAVED: SaveResult = {
  ok: true,
  path: '/Users/x/Downloads/pmf-ops-bug-report-2026-12-03-1412.zip',
  name: 'pmf-ops-bug-report-2026-12-03-1412.zip',
  title: 'Tunnels vanish after unlocking the vault',
  version: '0.36.12',
  os: 'macOS'
}

/** The debug slice the panel uses, with every call recorded. `bytes` is what
 *  the trace on disk weighs while nothing is recording. */
function stub(opts: { save?: SaveResult; draft?: DraftResult; bytes?: number; noSave?: boolean } = {}): {
  saveFn: ReturnType<typeof vi.fn>
  draftFn: ReturnType<typeof vi.fn>
  revealFn: ReturnType<typeof vi.fn>
  deleteFn: ReturnType<typeof vi.fn>
  open: ReturnType<typeof vi.fn>
} {
  const saveFn = vi.fn().mockResolvedValue(opts.save ?? SAVED)
  const draftFn = vi.fn().mockResolvedValue({ ...(opts.draft ?? { ok: true, draft: 'Summary\nThe tunnel list is empty after unlock.' }), bundle: {} })
  const revealFn = vi.fn().mockResolvedValue(true)
  const deleteFn = vi.fn().mockResolvedValue(undefined)
  const status = vi.fn(() => {
    const enabled = useApp.getState().settings.debugLogEnabled === true
    return Promise.resolve({ enabled, startedAt: enabled ? '2026-12-03T14:00:00.000Z' : null, events: 7, bytes: enabled ? 900 : (opts.bytes ?? 0), truncated: false, dropped: 0 })
  })
  stubBridge({
    debug: {
      ...(opts.noSave ? {} : { saveBundle: saveFn }),
      revealBundle: revealFn,
      aiDraft: draftFn,
      delete: deleteFn,
      status,
      action: vi.fn(),
      event: vi.fn()
    }
  })
  const open = vi.fn().mockReturnValue(null)
  vi.spyOn(window, 'open').mockImplementation(open as unknown as typeof window.open)
  return { saveFn, draftFn, revealFn, deleteFn, open }
}

const messages = (): string[] => useToasts.getState().toasts.map((t) => t.message)

beforeEach(() => {
  vi.restoreAllMocks()
  useToasts.getState().clear()
  useApp.getState().setModal(null)
  useApp.getState().setSettings({ debugLogEnabled: false })
  useBugReport.getState().reset()
  useBugReport.setState({ recorded: null, recordingSince: null })
  useBugReport.getState().hide()
  useBugReport.getState().setMinimized(false)
  useBugReport.getState().setUseAi(false)
  useBugReport.getState().setIncludeRecording(true)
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
    const { saveFn, open } = stub()
    render(<StatusBar />)

    await userEvent.click(button())

    await waitFor(() => expect(useBugReport.getState().open).toBe(true))
    // Not a modal: the app behind it stays usable while the person reproduces.
    expect(useApp.getState().modal).toBeNull()
    expect(saveFn).not.toHaveBeenCalled()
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

const describeBox = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: /What does not work/ }) as HTMLTextAreaElement
const expectedBox = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: /What did you expect/ }) as HTMLTextAreaElement
const strip = (): HTMLElement => document.querySelector('.bug-rec') as HTMLElement
const prepareButton = (): HTMLElement => screen.getByRole('button', { name: /Prepare report/ })

/** Every label and control in the form, in order: the layout, as text. */
function layout(): string[] {
  const body = document.querySelector('.bug-panel-body') as HTMLElement
  const out: string[] = []
  for (const el of body.querySelectorAll('.bug-label, textarea, .bug-rec, .bug-contents li, .bug-never')) {
    out.push(el.matches('textarea') ? `textarea:${(el as HTMLTextAreaElement).placeholder}` : el.matches('.bug-rec') ? 'strip' : el.matches('.bug-contents li') ? 'row' : (el.textContent ?? ''))
  }
  const foot = document.querySelector('.bug-panel-foot') as HTMLElement
  out.push(...[...foot.querySelectorAll('button')].map((b) => `button:${b.textContent?.trim()}`))
  return out
}

describe('the form', () => {
  beforeEach(() => useBugReport.getState().show())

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

  it('asks for no GitHub token, account or CLI', () => {
    stub()
    render(<BugReportPanel />)
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/gh auth|GitHub CLI|sign in|personal access/i)
    expect(document.querySelector('input[type="password"]')).toBeNull()
    expect(text).toMatch(/Nothing is sent from the app/)
  })

  it('has Cancel to the left of the primary action, as every dialog does', () => {
    stub()
    render(<BugReportPanel />)
    const buttons = [...(document.querySelector('.bug-panel-foot') as HTMLElement).querySelectorAll('button')]
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Cancel', 'Prepare report…'])
    expect(buttons[1].className).toMatch(/primary/)
  })

  it('says what goes into the bundle, and that secrets never do', () => {
    stub()
    render(<BugReportPanel />)
    const box = document.querySelector('.bug-contents') as HTMLElement
    expect(within(box).getByText(/What goes into the bundle/)).toBeTruthy()
    expect(box.textContent).toMatch(/app version, OS and platform/)
    expect(box.textContent).toMatch(/Never included: vault contents, passwords, keys or tokens/)
    // Nothing recorded yet: the recording row is there, off, and the strip above
    // it says why. It does not change size when a recording appears.
    const rec = within(box).getByRole('checkbox', { name: /Recorded steps/ }) as HTMLInputElement
    expect(rec.disabled).toBe(true)
    expect(strip().textContent).toMatch(/Not recorded yet/)
  })
})

describe('recording does not change the form', () => {
  beforeEach(() => useBugReport.getState().show())

  it('keeps the description visible, editable and filled before, during and after a recording', async () => {
    stub()
    render(<BugReportPanel />)
    const before = layout()

    await userEvent.type(describeBox(), 'Tunnels vanish')
    await userEvent.type(expectedBox(), 'They stay')
    expect(strip().dataset.state).toBe('none')

    await userEvent.click(within(strip()).getByRole('button', { name: /Start recording/ }))
    await waitFor(() => expect(strip().dataset.state).toBe('recording'))
    expect(useApp.getState().settings.debugLogEnabled).toBe(true)
    expect(describeBox().value).toBe('Tunnels vanish')
    expect(describeBox().disabled).toBe(false)
    await userEvent.type(describeBox(), ' after unlock')
    expect(layout()).toEqual(before)

    await userEvent.click(within(strip()).getByRole('button', { name: /^Stop$/ }))
    await waitFor(() => expect(strip().dataset.state).toBe('recorded'))
    expect(useApp.getState().settings.debugLogEnabled).toBe(false)
    // The bug this replaces: Stop swapped the form for a review screen and the
    // description was gone.
    expect(describeBox().value).toBe('Tunnels vanish after unlock')
    expect(expectedBox().value).toBe('They stay')
    expect(describeBox().disabled).toBe(false)
    await userEvent.type(describeBox(), '!')
    expect(useBugReport.getState().description).toBe('Tunnels vanish after unlock!')
    expect(layout()).toEqual(before)
  })

  it('shows a red dot, the timer and Stop while recording, then a chip with Re-record and Discard', async () => {
    const { deleteFn } = stub()
    render(<BugReportPanel />)
    await userEvent.click(within(strip()).getByRole('button', { name: /Start recording/ }))

    await waitFor(() => expect(strip().textContent).toMatch(/Recording 0:0\d · 7 events/))
    expect(strip().querySelector('.bug-rec-dot')).toBeTruthy()
    // Only one Stop: the strip's. Nothing else on the form became a Stop button.
    expect(screen.getAllByRole('button', { name: /^Stop$/ })).toHaveLength(1)

    await userEvent.click(within(strip()).getByRole('button', { name: /^Stop$/ }))
    await waitFor(() => expect(strip().textContent).toMatch(/Recording · 7 events · 0:0\d/))
    expect(within(strip()).getByRole('button', { name: /Re-record/ })).toBeTruthy()
    // And the recording row in the checklist is on.
    expect((screen.getByRole('checkbox', { name: /Recorded steps/ }) as HTMLInputElement).checked).toBe(true)

    await userEvent.click(within(strip()).getByRole('button', { name: /Discard/ }))
    await waitFor(() => expect(strip().dataset.state).toBe('none'))
    expect(deleteFn).toHaveBeenCalled()
  })

  it('Re-record throws the old recording away and starts a new one', async () => {
    const { deleteFn } = stub()
    useBugReport.setState({ recorded: { events: 12, ms: 5000 } })
    render(<BugReportPanel />)
    expect(strip().textContent).toMatch(/Recording · 12 events · 0:05/)

    await userEvent.click(within(strip()).getByRole('button', { name: /Re-record/ }))

    await waitFor(() => expect(strip().dataset.state).toBe('recording'))
    expect(deleteFn).toHaveBeenCalled()
    expect(useApp.getState().settings.debugLogEnabled).toBe(true)
  })

  it('finds a recording left on disk from earlier', async () => {
    stub({ bytes: 4096 })
    useBugReport.getState().hide()
    useBugReport.getState().show()
    render(<BugReportPanel />)
    await waitFor(() => expect(strip().dataset.state).toBe('recorded'))
    expect(strip().textContent).toMatch(/7 events/)
  })
})

describe('Prepare report saves a .zip', () => {
  beforeEach(() => useBugReport.getState().show())

  it('stops the recording, builds the bundle with what was typed, and says what to do next', async () => {
    const { saveFn, draftFn, revealFn, open } = stub()
    useApp.getState().setSettings({ debugLogEnabled: true })
    useBugReport.setState({ recordingSince: Date.now() - 3000 })
    render(<BugReportPanel />)
    await userEvent.type(describeBox(), 'Tunnels vanish after unlocking the vault')
    await userEvent.type(expectedBox(), 'They stay')

    await userEvent.click(prepareButton())

    await waitFor(() => expect(saveFn).toHaveBeenCalledTimes(1))
    expect(useApp.getState().settings.debugLogEnabled).toBe(false)
    expect(saveFn.mock.calls[0][0]).toEqual({
      title: '',
      description: 'Tunnels vanish after unlocking the vault',
      expected: 'They stay',
      draft: null,
      include: { recording: true }
    })
    // The AI is opt-in.
    expect(draftFn).not.toHaveBeenCalled()

    await waitFor(() => expect(document.body.textContent).toContain('Report saved'))
    expect(document.body.textContent).toContain('pmf-ops-bug-report-2026-12-03-1412.zip')
    expect(document.body.textContent).toContain('Send this file to the maintainer.')

    await userEvent.click(screen.getByRole('button', { name: /Show in folder/ }))
    expect(revealFn).toHaveBeenCalled()

    // Token-free: GitHub's own form in the browser, prefilled, no body.
    await userEvent.click(screen.getByRole('button', { name: /Open a new issue on GitHub/ }))
    const url = new URL(open.mock.calls[0][0] as string)
    expect(url.origin + url.pathname).toBe(ISSUES_BASE)
    expect(url.searchParams.get('title')).toBe(SAVED.ok ? SAVED.title : '')
    expect(url.searchParams.get('version')).toBe('0.36.12')
    expect(url.searchParams.get('body')).toBeNull()
  })

  it('Back to report keeps everything; Done clears it and closes', async () => {
    stub()
    render(<BugReportPanel />)
    await userEvent.type(describeBox(), 'Tunnels vanish')
    await userEvent.click(prepareButton())
    await waitFor(() => expect(document.body.textContent).toContain('Report saved'))

    await userEvent.click(screen.getByRole('button', { name: /Back to report/ }))
    expect(describeBox().value).toBe('Tunnels vanish')

    await userEvent.click(prepareButton())
    await waitFor(() => expect(document.body.textContent).toContain('Report saved'))
    await userEvent.click(screen.getByRole('button', { name: /^Done$/ }))
    expect(useBugReport.getState().open).toBe(false)
    expect(useBugReport.getState().description).toBe('')
  })

  it('leaves the recording out when it is unticked', async () => {
    const { saveFn } = stub()
    useBugReport.setState({ recorded: { events: 3, ms: 1000 } })
    render(<BugReportPanel />)
    await userEvent.click(screen.getByRole('checkbox', { name: /Recorded steps/ }))
    await userEvent.click(prepareButton())
    await waitFor(() => expect(saveFn).toHaveBeenCalled())
    expect(saveFn.mock.calls[0][0]).toMatchObject({ include: { recording: false } })
  })

  it('says CANCELLED when the save dialog is cancelled, and keeps the form as it was', async () => {
    stub({ save: { ok: false, cancelled: true } })
    render(<BugReportPanel />)
    await userEvent.type(describeBox(), 'Tunnels vanish')

    await userEvent.click(prepareButton())

    await waitFor(() => expect(messages()[0]).toMatch(/cancelled/i))
    expect(document.body.textContent).not.toContain('Report saved')
    expect(describeBox().value).toBe('Tunnels vanish')
  })

  it('says why when the write fails, in the footer', async () => {
    stub({ save: { ok: false, error: 'EACCES: permission denied' } })
    render(<BugReportPanel />)

    await userEvent.click(prepareButton())

    await waitFor(() => expect((document.querySelector('.bug-panel-foot') as HTMLElement).textContent).toMatch(/EACCES/))
    expect(document.body.textContent).not.toContain('Report saved')
  })

  it('says so when the app cannot build a report at all', async () => {
    stub({ noSave: true })
    render(<BugReportPanel />)
    await userEvent.click(prepareButton())
    await waitFor(() => expect(document.body.textContent).toMatch(/could not be built/i))
  })

  it('has the person’s own AI write a summary only when they ask for it', async () => {
    const { draftFn, saveFn } = stub()
    useBugReport.getState().setUseAi(true)
    render(<BugReportPanel />)
    await userEvent.type(describeBox(), 'Tunnels vanish')
    await userEvent.type(expectedBox(), 'They stay')

    await userEvent.click(prepareButton())

    await waitFor(() => expect(saveFn).toHaveBeenCalled())
    expect(draftFn).toHaveBeenCalledWith({ engine: 'claude', description: 'Tunnels vanish\n\nExpected instead: They stay' })
    expect(saveFn.mock.calls[0][0]).toMatchObject({ draft: 'Summary\nThe tunnel list is empty after unlock.' })
  })

  it('still saves the report when the AI cannot write its summary, and says so', async () => {
    const { saveFn } = stub({ draft: { ok: false, error: 'Claude Code was not found.' } })
    useBugReport.getState().setUseAi(true)
    render(<BugReportPanel />)
    await userEvent.click(prepareButton())

    await waitFor(() => expect(document.body.textContent).toContain('Report saved'))
    expect(saveFn.mock.calls[0][0]).toMatchObject({ draft: null })
    expect(document.body.textContent).toMatch(/Claude Code was not found/)
  })
})

describe('the store', () => {
  it('keeps the description through start, stop, discard and a cancelled save', async () => {
    stub({ save: { ok: false, cancelled: true } })
    const s = useBugReport.getState
    s().setDescription('Tunnels vanish')
    s().startRecording()
    expect(s().description).toBe('Tunnels vanish')
    await act(() => s().stopRecording())
    expect(s().recorded).toEqual({ events: 7, ms: expect.any(Number) })
    expect(s().description).toBe('Tunnels vanish')
    await act(() => s().prepare())
    expect(s().phase).toBe('editing')
    expect(s().description).toBe('Tunnels vanish')
    await act(() => s().discardRecording())
    expect(s().recorded).toBeNull()
    expect(s().description).toBe('Tunnels vanish')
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
