import { useBugReport } from '../store/bugReport'

// A bug report is a .zip the person saves and sends to the maintainer
// themselves (by mail, chat, whatever they use). The app links to no issue
// tracker: the code repository is private, and a report describes this
// installation, so it goes to a person rather than to a public page.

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
