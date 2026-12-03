import { spawn } from 'node:child_process'
import { ISSUE_BODY_LIMIT } from '../../shared/bugTimeline'
import type { IssueResult } from '../../shared/debug'

// Filing a bug report as a GitHub issue, with the GitHub CLI the person
// already has and is signed in to. No token passes through PMF Ops and none is
// stored: `gh` holds its own sign-in, as Codex and Claude Code hold theirs.
//
// Without `gh`, or signed out, the answer says which, and the window falls
// back to saving the report and opening the issue form.
//
// When the report is longer than an issue body may be, the whole of it goes
// into a SECRET gist first and the issue links to it. A secret gist is not
// listed anywhere, but anybody with its link can read it, and the issue is
// public: the window says both before anything is sent.

export const ISSUE_REPO = 'Nevaehni/pmf-ops'
const TIMEOUT_MS = 60_000

export interface GhRun {
  (args: string[], input: string | null): Promise<{ code: number | null; stdout: string; stderr: string; missing: boolean }>
}

export function ghRunner(resolvePath: () => Promise<string>, program = 'gh'): GhRun {
  return async (args, input) => {
    const PATH = await resolvePath()
    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let settled = false
      const done = (v: { code: number | null; stdout: string; stderr: string; missing: boolean }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(v)
      }
      let child: ReturnType<typeof spawn>
      try {
        // Never a shell: every argument is passed as is, on every platform.
        // gh.exe is a real executable on Windows, so no cmd.exe is needed.
        child = spawn(program, args, { env: { ...process.env, PATH, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, windowsHide: true })
      } catch (err) {
        done({ code: null, stdout: '', stderr: (err as Error).message, missing: true })
        return
      }
      const timer = setTimeout(() => {
        child.kill()
        done({ code: null, stdout, stderr: `${stderr}\nGitHub did not answer in time.`, missing: false })
      }, TIMEOUT_MS)
      child.stdout?.on('data', (c: Buffer) => (stdout += c.toString('utf8')))
      child.stderr?.on('data', (c: Buffer) => (stderr += c.toString('utf8')))
      child.on('error', (err: NodeJS.ErrnoException) => done({ code: null, stdout, stderr: err.message, missing: err.code === 'ENOENT' }))
      child.on('close', (code) => done({ code, stdout, stderr, missing: false }))
      if (input !== null) child.stdin?.end(input)
      else child.stdin?.end()
    })
  }
}

const lastLine = (s: string): string =>
  s
    .trim()
    .split('\n')
    .filter(Boolean)
    .slice(-1)[0] ?? ''

export interface IssueRequest {
  title: string
  /** The body, built with issueBody(); used as is when it fits. */
  body: string
  /** The whole report, put in a secret gist when `body` was cut. */
  fullReport: string
  /** Builds the body again with the gist's link, when one was made. */
  rebuild?: (gistUrl: string) => string
}

export async function createIssue(req: IssueRequest, gh: GhRun): Promise<IssueResult> {
  const title = req.title.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Bug report'
  const auth = await gh(['auth', 'status', '--hostname', 'github.com'], null)
  if (auth.missing) return { ok: false, reason: 'no-gh', error: 'The GitHub CLI (gh) is not installed.' }
  if (auth.code !== 0) return { ok: false, reason: 'signed-out', error: lastLine(auth.stderr) || 'The GitHub CLI is not signed in.' }

  let body = req.body
  let gistUrl: string | null = null
  if (req.fullReport.length > ISSUE_BODY_LIMIT - 2000 || body.length > ISSUE_BODY_LIMIT) {
    const gist = await gh(
      ['api', 'gists', '--method', 'POST', '--input', '-'],
      JSON.stringify({ description: `PMF Ops bug report: ${title}`, public: false, files: { 'pmf-ops-bug-report.txt': { content: req.fullReport } } })
    )
    if (gist.code === 0) {
      try {
        const url = (JSON.parse(gist.stdout) as { html_url?: unknown }).html_url
        if (typeof url === 'string' && /^https:\/\/gist\.github\.com\//.test(url)) gistUrl = url
      } catch {
        /* no link: the cut body still goes */
      }
    }
    if (gistUrl && req.rebuild) body = req.rebuild(gistUrl)
  }
  if (body.length > ISSUE_BODY_LIMIT) body = `${body.slice(0, ISSUE_BODY_LIMIT - 40)}\n\n… cut to fit GitHub’s limit`

  const made = await gh(
    ['api', `repos/${ISSUE_REPO}/issues`, '--method', 'POST', '--input', '-'],
    JSON.stringify({ title, body, labels: ['bug'] })
  )
  if (made.code !== 0) {
    let message = lastLine(made.stderr)
    try {
      const m = (JSON.parse(made.stdout) as { message?: unknown }).message
      if (typeof m === 'string') message = m
    } catch {
      /* stderr it is */
    }
    return { ok: false, reason: 'failed', error: message || 'GitHub refused the issue.' }
  }
  try {
    const r = JSON.parse(made.stdout) as { html_url?: unknown; number?: unknown }
    if (typeof r.html_url === 'string' && r.html_url.startsWith(`https://github.com/${ISSUE_REPO}/issues/`)) {
      return { ok: true, url: r.html_url, number: typeof r.number === 'number' ? r.number : null, gistUrl }
    }
  } catch {
    /* below */
  }
  return { ok: false, reason: 'failed', error: 'GitHub did not say where the issue is.' }
}
