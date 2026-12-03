import { app, dialog, shell, BrowserWindow } from 'electron'
import { basename, join } from 'node:path'
import { release } from 'node:os'
import { existsSync, writeFileSync } from 'node:fs'
import { diagnosticsText } from './diagnostics'
import type { DiagnosticsProbes } from './diagnostics'
import { debugStatus, readDebugTrace } from './debugLog'
import { bugBundleFileName, bugBundleRequest, bugBundleTitle, bugBundleZip } from './bugBundle'
import { mt } from './locale'
import type { BundleSaveResult, DebugBundle, ReportOs } from '../../shared/debug'

// The report a bug reporter attaches: what this install IS, from
// services/diagnostics.ts, plus what it DID, from services/debugLog.ts.
//
// WHAT IS NOT IN HERE, AND WHY
//
// Not the four audit JSONLs. `pmf-ops-ai-audit.jsonl` holds which tool an agent
// called against which workspace and which server, `pmf-ops-job-approvals.jsonl`
// which command a human authorised on which host, `pmf-ops-local-sessions.jsonl`
// which shells ran here and from which directory, and
// `pmf-ops-credproxy-audit.jsonl` which credential was forwarded to which
// third-party host. For "the tunnel panel renders empty" all four are noise, and
// they are the rows SECURITY.md offers as the record of what an AI agent did on
// somebody's servers. A debug report should carry what the reproduction
// produced, not the estate's history. If one of them ever turns out to be needed
// it belongs behind its own checkbox, off by default, labelled with what it
// attaches — not folded in here where nobody chose it.
//
// Keeping them out also keeps this module's import closure trivial, which is
// what lets tests/diagnosticsImports.test.ts guard it: this file is now the
// thing that leaves the machine, so it inherits that guard.
//
// SAVED, NEVER COPIED OR SENT. The diagnostics block may go to a clipboard
// because it is safe by construction. This may not: it carries hostnames and
// error text, and docs/05-engineering/development/architecture-and-rules.md already draws exactly this line for long logs — an
// attachment is inert, while pasted text renders as Markdown and is read by
// automation. So the bug report is a .zip the person saves (`saveBugBundle`,
// built by services/bugBundle.ts) and sends to the maintainer themselves. The
// app never transmits it and needs no GitHub account or token to make it.

export function reportOs(): ReportOs {
  if (process.platform === 'win32') return 'Windows'
  if (process.platform === 'darwin') return 'macOS'
  return 'Linux'
}

export function buildDebugBundle(probes: DiagnosticsProbes): DebugBundle {
  const status = debugStatus()
  const trace = readDebugTrace()

  const head = [
    'PMF Ops bug report',
    `generated: ${new Date().toISOString()}`,
    status.startedAt === null
      ? 'debug trace: none: debug mode was not on for this report'
      : `debug trace: from ${status.startedAt}, ${trace.length} events`,
    ...(status.truncated ? ['                cut at the 8 MB cap. Earliest events kept'] : []),
    ...(status.dropped > 0 ? [`                ${status.dropped} lines could not be written`] : []),
    ''
  ]

  const body = [
    diagnosticsText(probes, null).trimEnd(),
    '',
    '[trace]',
    // Indented by two spaces for `formatDiagnostics`'s reason: a line-based
    // reader has to be able to tell a continuation from a field, and a JSON
    // line that began with `[` would otherwise read as a section heading.
    ...(trace.length === 0 ? ['  (empty)'] : trace.map((l) => `  ${l}`))
  ]

  return {
    text: `${[...head, ...body].join('\n')}\n`,
    version: app.getVersion(),
    os: reportOs(),
    events: trace.length,
    truncated: status.truncated,
    trace,
    recording: status.enabled
  }
}

/** Where the last bundle was saved, for Show in folder. Main keeps it, so the
 *  renderer can reveal its own file and no other path. */
let lastSaved: string | null = null

/**
 * Build the bug report bundle (services/bugBundle.ts), ask where to save it,
 * write it, and report what actually happened.
 *
 * The shape is `backupExport`'s (services/backup.ts), and so is the reason for
 * it: an earlier save path built a Blob, clicked a detached anchor and claimed
 * success whenever nothing threw, so a user who cancelled the save dialog was
 * still told the file had been saved. A real dialog and a real
 * `writeFileSync` have a real answer, which is the only kind the panel repeats.
 *
 * 0600 for the same reason the four audit logs are: it holds hostnames.
 */
export async function saveBugBundle(raw: unknown, probes: DiagnosticsProbes): Promise<BundleSaveResult> {
  const now = new Date()
  const input = {
    request: bugBundleRequest(raw),
    version: app.getVersion(),
    os: reportOs(),
    platform: `${process.platform} ${process.arch} ${release()}`,
    generatedAt: now,
    diagnostics: diagnosticsText(probes, null),
    trace: readDebugTrace(),
    traceTruncated: debugStatus().truncated
  }
  let zip: Buffer
  try {
    zip = bugBundleZip(input)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const chosen = await dialog.showSaveDialog(win, {
    title: mt('main.debugBundle.saveDialogTitle'),
    defaultPath: join(app.getPath('downloads'), bugBundleFileName(now)),
    filters: [{ name: mt('main.debugBundle.zipFiles'), extensions: ['zip'] }]
  })
  if (chosen.canceled || !chosen.filePath) return { ok: false, cancelled: true }
  try {
    writeFileSync(chosen.filePath, zip, { mode: 0o600 })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  lastSaved = chosen.filePath
  return {
    ok: true,
    path: chosen.filePath,
    name: basename(chosen.filePath),
    title: bugBundleTitle(input),
    version: input.version,
    os: input.os
  }
}

/** Show the last saved bundle in the file manager. False when there is none. */
export function revealBugBundle(): boolean {
  if (!lastSaved || !existsSync(lastSaved)) return false
  shell.showItemInFolder(lastSaved)
  return true
}
