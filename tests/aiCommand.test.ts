import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/services/localExec', () => ({ resolveLoginPath: async () => process.env.PATH ?? '' }))
const { SYSTEM_PROMPT, argsFor, cleanChoice, cleanReply, parseClaudeModels, parseCodexModels, promptFor, suggestCommand } = await import(
  '../src/main/services/aiCommand'
)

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

describe('the model and reasoning effort', () => {
  it('reach the command line only in a safe shape', () => {
    expect(cleanChoice({ model: 'claude-opus-5-5', effort: 'high' })).toEqual({ model: 'claude-opus-5-5', effort: 'high' })
    expect(cleanChoice({ model: 'x" & calc', effort: 'ultra' })).toEqual({})
  })

  it('are passed as each CLI expects', () => {
    const claude = argsFor('claude', '/tmp/r', SYSTEM_PROMPT, { model: 'sonnet', effort: 'low' }).args
    expect(claude[claude.indexOf('--model') + 1]).toBe('sonnet')
    expect(claude[claude.indexOf('--effort') + 1]).toBe('low')
    const codex = argsFor('codex', '/tmp/r', SYSTEM_PROMPT, { model: 'gpt-5-codex', effort: 'high' }).args
    expect(codex[codex.indexOf('--model') + 1]).toBe('gpt-5-codex')
    expect(codex).toContain('model_reasoning_effort=high')
    expect(argsFor('claude', '/tmp/r').args).not.toContain('--model')
  })

  it("reads Claude Code's model list, leaving out its 'default' alias", () => {
    const models = parseClaudeModels({
      models: [
        { value: 'default', displayName: 'Default' },
        { value: 'opus', displayName: 'Opus', description: 'Best', supportedEffortLevels: ['low', 'high'] },
        { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5' }
      ]
    })
    expect(models.map((m) => m.id)).toEqual(['opus', 'claude-haiku-4-5'])
    expect(models[0].efforts).toEqual(['low', 'high'])
    expect(models[1].efforts).toEqual([])
  })

  it("reads Codex's model list in the shapes it has used", () => {
    const models = parseCodexModels({
      data: [
        {
          model: 'gpt-5-codex',
          displayName: 'GPT-5 Codex',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
          defaultReasoningEffort: 'high'
        },
        { id: 'o4-mini', supported_reasoning_efforts: ['medium'] }
      ]
    })
    expect(models).toEqual([
      { id: 'gpt-5-codex', name: 'GPT-5 Codex', efforts: ['low', 'high'], defaultEffort: 'high' },
      { id: 'o4-mini', name: 'o4-mini', efforts: ['medium'] }
    ])
  })
})
