import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/services/localExec', () => ({ resolveLoginPath: async () => process.env.PATH ?? '' }))
const { SYSTEM_PROMPT, argsFor, cleanReply, promptFor, suggestCommand } = await import('../src/main/services/aiCommand')

/**
 * The AI command helper runs the user's own CLI. What matters here: nothing
 * the user typed reaches a command line, the model gets no tools, and only a
 * command comes back.
 */
describe('how the CLI is started', () => {
  it('gives Claude Code no tools, no MCP servers and no saved session', () => {
    const { program, args } = argsFor('claude', '/tmp/x')
    expect(program).toBe('claude')
    expect(args).toEqual(expect.arrayContaining(['-p', '--strict-mcp-config', '--no-session-persistence']))
    expect(args[args.indexOf('--tools') + 1]).toBe('')
  })

  it('runs Codex read-only and reads its last message from a file', () => {
    const { args } = argsFor('codex', '/tmp/reply.txt')
    expect(args.slice(0, 1)).toEqual(['exec'])
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only')
    expect(args[args.indexOf('--output-last-message') + 1]).toBe('/tmp/reply.txt')
    expect(args.at(-1)).toBe('-')
  })

  it('keeps the request off the command line: it goes on stdin', () => {
    const request = 'list files"; rm -rf ~ & echo "'
    for (const engine of ['claude', 'codex'] as const) {
      expect(argsFor(engine, '/tmp/r').args.join(' ')).not.toContain('rm -rf')
    }
    expect(promptFor({ engine: 'claude', request, os: 'Ubuntu' })).toContain(request)
    // Safe inside cmd.exe double quotes, where & | < > ^ are literal and only
    // a quote or a %VAR% expansion could change it.
    expect(SYSTEM_PROMPT).not.toMatch(/["%]/)
  })
})

describe('what comes back', () => {
  it('takes the command out of fences, prompts and backticks', () => {
    expect(cleanReply('```bash\n$ du -sh * | sort -h\n```')).toBe('du -sh * | sort -h')
    expect(cleanReply('`ls -la`')).toBe('ls -la')
    expect(cleanReply('  df -h  \n')).toBe('df -h')
  })

  it('asks for a request before running anything', async () => {
    expect(await suggestCommand({ engine: 'claude', request: '   ' })).toEqual({ ok: false, error: expect.any(String) })
  })
})
