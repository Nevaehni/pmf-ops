import { useBugReport } from '../store/bugReport'
import type { ReportOs } from '../../../shared/debug'

/**
 * The "Open a new issue on GitHub" link on the bug report's saved screen.
 *
 * Token-free on purpose: it opens GitHub's own issue form in the browser, where
 * the person is signed in or not as they choose, and drags the saved .zip in
 * themselves. PMF Ops never files anything and holds no GitHub credential.
 *
 * WHAT IS FORBIDDEN HERE, AND WHY
 *
 * Never a pre-filled `?body=`. The report describes this installation and what
 * it did, and a query string puts all of that in the browser's address bar, its
 * history and any proxy log on the way. GitHub also truncates long URLs. The
 * .zip has neither problem and no length limit, which is why it is an
 * attachment.
 *
 * `version` and `os` do travel in the URL: two short strings the app already
 * prints on its own Settings screen, bounded by construction (a semver and one
 * of three literals). The `title` may go too: one line, redacted in main and
 * capped at 200 characters. tests/reportBug.test.tsx pins the rule that follows
 * from that: `template`, `version`, `os` and `title` are the only keys
 * permitted.
 *
 * The URL is the TEMPLATE rather than `/issues/new/choose`: GitHub prefills an
 * issue form's fields by their `id`, and only on this path.
 *
 * The code repository's tracker, where the issue forms are. Releases are
 * published elsewhere (shared/releaseSource.ts); if this repository is made
 * private, the form is only reachable by its collaborators, and this link has
 * to move to a public tracker that carries the same bug_report.yml.
 */
export const ISSUES_BASE = 'https://github.com/Nevaehni/pmf-ops/issues/new'

/** The template filename, which is also what `?template=` names. */
export const ISSUE_TEMPLATE = 'bug_report.yml'

export function issueUrl(version: string, os: ReportOs, title?: string): string {
  const q = new URLSearchParams({ template: ISSUE_TEMPLATE, version, os })
  const tt = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  if (tt) q.set('title', tt)
  return `${ISSUES_BASE}?${q.toString()}`
}

/**
 * Open the report panel. Both entry points (the status bar's bug button and
 * the command palette) call THIS, so neither can drift from the other.
 *
 * Nothing is written on the press. The panel builds the .zip only on Prepare
 * report, and asks where to save it.
 */
export function reportBug(): void {
  useBugReport.getState().show()
}
