import { describe, expect, it, vi } from 'vitest'
import { ISSUE_REPO, createIssue, type GhRun } from '../src/main/services/bugIssue'
import { ISSUE_BODY_LIMIT } from '../src/shared/bugTimeline'
import { RELEASE_OWNER, RELEASE_REPO } from '../src/shared/releaseSource'

// Filing a report goes through the person's own GitHub CLI: no token passes
// through PMF Ops. What is pinned: it says which of "not installed" and "signed
// out" it is, it posts to this repository only, and what it posts is the body
// the person previewed, or a link to all of it when that does not fit.

type Call = { args: string[]; input: string | null }

function fakeGh(answers: Partial<Record<'auth' | 'gist' | 'issue', Awaited<ReturnType<GhRun>>>>): { gh: GhRun; calls: Call[] } {
  const calls: Call[] = []
  const ok = (stdout = ''): Awaited<ReturnType<GhRun>> => ({ code: 0, stdout, stderr: '', missing: false })
  const gh: GhRun = vi.fn(async (args: string[], input: string | null) => {
    calls.push({ args, input })
    if (args[0] === 'auth') return answers.auth ?? ok()
    if (args[1] === 'gists') return answers.gist ?? ok(JSON.stringify({ html_url: 'https://gist.github.com/me/abc' }))
    return answers.issue ?? ok(JSON.stringify({ html_url: `https://github.com/${ISSUE_REPO}/issues/7`, number: 7 }))
  })
  return { gh, calls }
}

const REQ = { title: '  Tunnels\nvanish ', body: 'the body', fullReport: 'the body' }

describe('createIssue', () => {
  it('files in this repository, as a bug, with the body as previewed', async () => {
    const { gh, calls } = fakeGh({})
    const r = await createIssue(REQ, gh)
    expect(r).toEqual({ ok: true, url: `https://github.com/${ISSUE_REPO}/issues/7`, number: 7, gistUrl: null })
    const post = calls.find((c) => c.args[0] === 'api' && c.args[1] !== 'gists')
    expect(post?.args.slice(0, 2)).toEqual(['api', `repos/${ISSUE_REPO}/issues`])
    expect(JSON.parse(post?.input ?? '{}')).toEqual({ title: 'Tunnels vanish', body: 'the body', labels: ['bug'] })
    expect(calls.some((c) => c.args[1] === 'gists')).toBe(false)
  })

  it('is the repository updates come from', () => {
    expect(ISSUE_REPO).toBe(`${RELEASE_OWNER}/${RELEASE_REPO}`)
  })

  it('says the CLI is missing, and posts nothing', async () => {
    const { gh, calls } = fakeGh({ auth: { code: null, stdout: '', stderr: 'spawn gh ENOENT', missing: true } })
    expect(await createIssue(REQ, gh)).toMatchObject({ ok: false, reason: 'no-gh' })
    expect(calls).toHaveLength(1)
  })

  it('says the CLI is signed out, and posts nothing', async () => {
    const { gh, calls } = fakeGh({ auth: { code: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts.', missing: false } })
    expect(await createIssue(REQ, gh)).toMatchObject({ ok: false, reason: 'signed-out', error: 'You are not logged into any GitHub hosts.' })
    expect(calls).toHaveLength(1)
  })

  it('puts a report too long for an issue in a SECRET gist and links it', async () => {
    const { gh, calls } = fakeGh({})
    const r = await createIssue({ ...REQ, fullReport: 'x'.repeat(ISSUE_BODY_LIMIT), rebuild: (url) => `cut body, all of it at ${url}` }, gh)
    expect(r).toMatchObject({ ok: true, gistUrl: 'https://gist.github.com/me/abc' })
    const gist = JSON.parse(calls.find((c) => c.args[1] === 'gists')?.input ?? '{}') as { public: boolean }
    expect(gist.public).toBe(false)
    const issue = JSON.parse(calls.at(-1)?.input ?? '{}') as { body: string }
    expect(issue.body).toBe('cut body, all of it at https://gist.github.com/me/abc')
  })

  it('still files the cut body when the gist cannot be made', async () => {
    const { gh, calls } = fakeGh({ gist: { code: 1, stdout: '', stderr: 'gist scope missing', missing: false } })
    const r = await createIssue({ ...REQ, body: 'y'.repeat(ISSUE_BODY_LIMIT + 5000), fullReport: 'x'.repeat(ISSUE_BODY_LIMIT) }, gh)
    expect(r).toMatchObject({ ok: true, gistUrl: null })
    expect((JSON.parse(calls.at(-1)?.input ?? '{}') as { body: string }).body.length).toBeLessThanOrEqual(ISSUE_BODY_LIMIT)
  })

  it('passes GitHub’s refusal on in its own words', async () => {
    const { gh } = fakeGh({ issue: { code: 1, stdout: JSON.stringify({ message: 'Issues are disabled for this repo' }), stderr: 'HTTP 410', missing: false } })
    expect(await createIssue(REQ, gh)).toMatchObject({ ok: false, reason: 'failed', error: 'Issues are disabled for this repo' })
  })

  it('does not claim success for a link to anywhere else', async () => {
    const { gh } = fakeGh({ issue: { code: 0, stdout: JSON.stringify({ html_url: 'https://evil.example/issues/1' }), stderr: '', missing: false } })
    expect(await createIssue(REQ, gh)).toMatchObject({ ok: false, reason: 'failed' })
  })
})
