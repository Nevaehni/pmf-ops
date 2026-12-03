import { describe, it, expect, vi } from 'vitest'
import {
  CHAT_COMMANDS_TTL_MS,
  CHAT_BUILTINS,
  applyCommand,
  availableBuiltins,
  codexVersion,
  effectiveUnsupported,
  isBuiltinMethod,
  commandTrigger,
  filterCommands,
  needsRefresh,
  readCodexSkills,
  readCommandCacheFile,
  readUnsupportedFile,
  removeTrigger,
  type ChatCommand,
  type ChatCommandCache,
  type ChatCommandsSnapshot
} from '../src/shared/chatCommands'
import { ChatCommandCatalog } from '../src/main/services/chatCommands'
import type { ChatCallResult } from '../src/shared/codexChat'

// The chat's "/" menu: the provider's own commands, read from it, cached per
// version, refreshed in the background, and never made up.

// skills/list as codex app-server 0.173 answers it.
const SKILLS = {
  data: [
    {
      cwd: '/chat',
      errors: [{ path: '/home/me/.codex/skills/broken/SKILL.md', message: 'missing name' }],
      skills: [
        {
          name: 'skill-creator',
          description: 'Guide for creating effective skills.\nLonger text.',
          shortDescription: 'Create or update a skill',
          path: '/codex/skills/.system/skill-creator/SKILL.md',
          scope: 'system',
          enabled: true,
          pluginId: null
        },
        {
          name: 'incident-report',
          description: 'Write an incident report',
          interface: { displayName: 'Incident report', shortDescription: 'An incident report in the team format' },
          path: '/home/me/.codex/skills/incident-report/SKILL.md',
          scope: 'user',
          enabled: true
        },
        { name: 'old-thing', description: 'Turned off', path: '/x/SKILL.md', scope: 'user', enabled: false },
        { name: 'bad name with spaces', description: 'x', path: '/y/SKILL.md', scope: 'user', enabled: true }
      ]
    },
    // The same skill seen from a second root is listed once.
    { cwd: '/other', errors: [], skills: [{ name: 'skill-creator', description: 'dup', path: '/z', scope: 'system', enabled: true }] }
  ]
}

const cmd = (name: string, description = '', title = name): ChatCommand => ({ name, title, description, insert: `$${name} `, scope: null })

describe('reading the provider', () => {
  it('lists Codex skills that are on, once each, with the short description and the way Codex names them', () => {
    expect(readCodexSkills(SKILLS)).toEqual([
      { name: 'skill-creator', title: 'skill-creator', description: 'Create or update a skill', insert: '$skill-creator ', scope: 'system' },
      { name: 'incident-report', title: 'Incident report', description: 'An incident report in the team format', insert: '$incident-report ', scope: 'user' }
    ])
  })

  it('takes the first line of a long description, and reads nothing from something else', () => {
    expect(readCodexSkills({ data: [{ skills: [{ name: 'a', description: 'one\ntwo' }] }] })[0].description).toBe('one')
    expect(readCodexSkills(null)).toEqual([])
    expect(readCodexSkills({ data: 'x' })).toEqual([])
    expect(readCodexSkills({ data: [{ skills: [null, 3, { name: 4 }] }] })).toEqual([])
  })

  it("reads Codex's version from the user agent initialize answers with", () => {
    expect(codexVersion('pmf-ops/0.173.0 (Linux 6.1; x86_64) xterm')).toBe('0.173.0')
    expect(codexVersion('codex_cli_rs/0.174.0-alpha.2 (Mac OS 15.1)')).toBe('0.174.0-alpha.2')
    expect(codexVersion('pmf-ops')).toBeNull()
    expect(codexVersion(undefined)).toBeNull()
  })
})

describe('when the list is read again', () => {
  const cache = (over: Partial<ChatCommandCache> = {}): ChatCommandCache => ({
    provider: 'codex',
    version: '0.173.0',
    fetchedAt: 1_000,
    commands: [],
    ...over
  })

  it('with no list, when the TTL has passed, and when it is invalidated', () => {
    expect(needsRefresh(null, { now: 1_000, version: '0.173.0' })).toBe(true)
    expect(needsRefresh(cache(), { now: 1_000 + CHAT_COMMANDS_TTL_MS - 1, version: '0.173.0' })).toBe(false)
    expect(needsRefresh(cache(), { now: 1_000 + CHAT_COMMANDS_TTL_MS, version: '0.173.0' })).toBe(true)
    expect(needsRefresh(cache(), { now: 1_001, version: '0.173.0', invalidated: true })).toBe(true)
  })

  it('when the provider is another version, but not merely because its version is unknown', () => {
    expect(needsRefresh(cache(), { now: 1_001, version: '0.174.0' })).toBe(true)
    expect(needsRefresh(cache(), { now: 1_001, version: null })).toBe(false)
    expect(needsRefresh(cache({ version: null }), { now: 1_001, version: '0.173.0' })).toBe(true)
  })

  it('when the clock went backwards past it', () => {
    expect(needsRefresh(cache(), { now: 500, version: '0.173.0' })).toBe(true)
  })

  it('reads a cache file defensively', () => {
    expect(readCommandCacheFile(null)).toEqual({})
    expect(readCommandCacheFile({ codex: { fetchedAt: 'x', commands: [] } })).toEqual({})
    expect(
      readCommandCacheFile({ codex: { version: '1.0.0', fetchedAt: 5, commands: [cmd('a'), { name: 'b c', insert: 'x' }, { name: 'd' }] } })
    ).toEqual({ codex: { provider: 'codex', version: '1.0.0', fetchedAt: 5, commands: [cmd('a')] } })
  })
})

describe('the menu', () => {
  it('filters by what was typed: names that start with it, then names and titles, then descriptions', () => {
    const list = [cmd('review', 'Look at a diff'), cmd('pr-review', 'Review a pull request'), cmd('deploy', 'Ship it after review'), cmd('rename')]
    expect(filterCommands(list, '').map((c) => c.name)).toEqual(['review', 'pr-review', 'deploy', 'rename'])
    expect(filterCommands(list, 'REV').map((c) => c.name)).toEqual(['review', 'pr-review', 'deploy'])
    expect(filterCommands(list, 'pull').map((c) => c.name)).toEqual(['pr-review'])
    expect(filterCommands(list, 'zzz')).toEqual([])
  })

  it('opens on "/" at the start of the message and on "$" at the start of a word', () => {
    expect(commandTrigger('/', 1)).toEqual({ start: 0, query: '', trigger: '/' })
    expect(commandTrigger('/inc', 4)).toEqual({ start: 0, query: 'inc', trigger: '/' })
    expect(commandTrigger('check this $inc', 15)).toEqual({ start: 11, query: 'inc', trigger: '$' })
    // Not in the middle of a message, not after a space, not inside a word.
    expect(commandTrigger('a /inc', 6)).toBeNull()
    expect(commandTrigger('/inc ', 5)).toBeNull()
    expect(commandTrigger('price$5', 7)).toBeNull()
    // Follows the caret, not the end of the text.
    expect(commandTrigger('/inc more', 4)).toEqual({ start: 0, query: 'inc', trigger: '/' })
  })

  it('puts the command in place of what was typed, and the caret after it', () => {
    const c = cmd('incident-report')
    expect(applyCommand('/inc', 4, 0, c)).toEqual({ text: '$incident-report ', caret: 17 })
    expect(applyCommand('see $inc now', 8, 4, c)).toEqual({ text: 'see $incident-report now', caret: 21 })
    expect(applyCommand('/in for db-02', 2, 0, c)).toEqual({ text: '$incident-report for db-02', caret: 17 })
  })
})

describe("PMF Ops's own commands", () => {
  it('offers /usage and /compact until the running Codex refuses one, filtered by what was typed', () => {
    expect(availableBuiltins([], '').map((b) => b.name)).toEqual(['usage', 'compact'])
    expect(availableBuiltins([], 'us').map((b) => b.name)).toEqual(['usage'])
    expect(availableBuiltins([], 'model')).toEqual([])
    expect(availableBuiltins(['account/rateLimits/read'], '').map((b) => b.name)).toEqual(['compact'])
    expect(CHAT_BUILTINS.map((b) => b.method)).toEqual(['account/rateLimits/read', 'thread/compact/start'])
    expect(isBuiltinMethod('thread/compact/start')).toBe(true)
    expect(isBuiltinMethod('turn/start')).toBe(false)
  })

  it('remembers a refusal for that Codex version only', () => {
    const stored = { version: '0.150.0', methods: ['thread/compact/start'] }
    expect(effectiveUnsupported(stored, '0.150.0')).toEqual(['thread/compact/start'])
    // Codex was updated: it gets to try again.
    expect(effectiveUnsupported(stored, '0.173.0')).toEqual([])
    // The version is not known yet: the refusal stands.
    expect(effectiveUnsupported(stored, null)).toEqual(['thread/compact/start'])
    expect(effectiveUnsupported(null, '0.173.0')).toEqual([])
  })

  it('reads refusals from the cache file, keeping only the built-ins\' methods', () => {
    expect(
      readUnsupportedFile({ unsupported: { codex: { version: '0.150.0', methods: ['thread/compact/start', 'command/exec', 7, 'thread/compact/start'] } } }, 'codex')
    ).toEqual({ version: '0.150.0', methods: ['thread/compact/start'] })
    expect(readUnsupportedFile({ unsupported: { codex: { methods: ['command/exec'] } } }, 'codex')).toBeNull()
    expect(readUnsupportedFile({}, 'codex')).toBeNull()
  })

  it('takes the typed command out of the message when one runs', () => {
    expect(removeTrigger('/us', 3, 0)).toEqual({ text: '', caret: 0 })
    expect(removeTrigger('/usage then this', 3, 0)).toEqual({ text: 'then this', caret: 0 })
  })
})

describe('ChatCommandCatalog', () => {
  function catalog(opts: { file?: string | null; fetch?: () => Promise<ChatCallResult>; version?: string | null; ready?: boolean; now?: number }) {
    let file = opts.file ?? null
    let now = opts.now ?? 10_000
    const emitted: ChatCommandsSnapshot[] = []
    const fetch = vi.fn(opts.fetch ?? (async (): Promise<ChatCallResult> => ({ ok: true, result: SKILLS })))
    const c = new ChatCommandCatalog({
      provider: 'codex',
      readFile: () => file,
      writeFile: (t) => {
        file = t
      },
      fetch,
      parse: readCodexSkills,
      version: () => (opts.version === undefined ? '0.173.0' : opts.version),
      ready: () => opts.ready ?? true,
      emit: (s) => emitted.push(s),
      now: () => now
    })
    return { c, fetch, emitted, file: () => file, tick: (ms: number) => (now += ms) }
  }
  const cached = (fetchedAt: number, version = '0.173.0') =>
    JSON.stringify({ codex: { provider: 'codex', version, fetchedAt, commands: [cmd('from-cache', 'old')] } })

  it('shows the cached list at once, and does not ask again while it is fresh', async () => {
    const k = catalog({ file: cached(9_000) })
    expect(k.c.snapshot()).toMatchObject({ commands: [cmd('from-cache', 'old')], fetchedAt: 9_000, refreshing: false, error: null })
    await k.c.refreshIfStale()
    expect(k.fetch).not.toHaveBeenCalled()
  })

  it('reads it again after the TTL, saves it, and says so', async () => {
    const k = catalog({ file: cached(9_000) })
    k.tick(CHAT_COMMANDS_TTL_MS)
    const done = k.c.refreshIfStale()
    expect(k.c.snapshot().refreshing).toBe(true)
    // Still the old list while the new one is read.
    expect(k.c.snapshot().commands.map((x) => x.name)).toEqual(['from-cache'])
    await done
    expect(k.fetch).toHaveBeenCalledTimes(1)
    const snap = k.c.snapshot()
    expect(snap.commands.map((x) => x.name)).toEqual(['skill-creator', 'incident-report'])
    expect(snap.refreshing).toBe(false)
    expect(k.emitted.at(-1)).toEqual(snap)
    expect(JSON.parse(k.file()!)).toMatchObject({ codex: { version: '0.173.0', fetchedAt: 10_000 + CHAT_COMMANDS_TTL_MS } })
  })

  it('reads it again when Codex was updated, or says its skills changed', async () => {
    const k = catalog({ file: cached(9_500, '0.172.0') })
    await k.c.refreshIfStale()
    expect(k.fetch).toHaveBeenCalledTimes(1)
    await k.c.refreshIfStale()
    expect(k.fetch).toHaveBeenCalledTimes(1)
    k.c.invalidate()
    await k.c.refreshIfStale()
    expect(k.fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the last list when reading fails, and says why', async () => {
    const k = catalog({ file: cached(1), fetch: async () => ({ ok: false, error: 'Codex did not answer in time.' }) })
    k.tick(CHAT_COMMANDS_TTL_MS)
    await k.c.refreshIfStale()
    expect(k.c.snapshot()).toMatchObject({ commands: [cmd('from-cache', 'old')], fetchedAt: 1, error: 'Codex did not answer in time.' })
  })

  it('offers nothing, rather than a made-up list, with no cache and a failed read', async () => {
    const k = catalog({ fetch: async () => Promise.reject(new Error('gone')) })
    await k.c.refreshIfStale()
    expect(k.c.snapshot()).toMatchObject({ commands: [], fetchedAt: null, error: 'gone' })
    expect(k.file()).toBeNull()
  })

  it('stops offering a built-in this Codex refused, keeps the list beside it, and offers it again after an update', () => {
    const k = catalog({ file: cached(9_000) })
    expect(k.c.snapshot().unsupported).toEqual([])
    k.c.markUnsupported('account/rateLimits/read')
    // Not a built-in's method: nothing to record.
    k.c.markUnsupported('turn/start')
    expect(k.c.snapshot().unsupported).toEqual(['account/rateLimits/read'])
    expect(k.emitted).toHaveLength(1)
    expect(k.emitted[0].unsupported).toEqual(['account/rateLimits/read'])
    const saved = JSON.parse(k.file()!)
    expect(saved.unsupported).toEqual({ codex: { version: '0.173.0', methods: ['account/rateLimits/read'] } })
    expect(saved.codex.commands.map((x: ChatCommand) => x.name)).toEqual(['from-cache'])
    // The same Codex, next launch: still not offered.
    expect(catalog({ file: k.file() }).c.snapshot().unsupported).toEqual(['account/rateLimits/read'])
    // An updated Codex: offered again.
    expect(catalog({ file: k.file(), version: '0.174.0' }).c.snapshot().unsupported).toEqual([])
  })

  it('keeps the refusals when it saves a fresh list', async () => {
    const k = catalog({ file: cached(9_000) })
    k.c.markUnsupported('thread/compact/start')
    k.tick(CHAT_COMMANDS_TTL_MS)
    await k.c.refreshIfStale()
    expect(JSON.parse(k.file()!).unsupported.codex.methods).toEqual(['thread/compact/start'])
  })

  it('treats an unreadable cache file as none', () => {
    expect(catalog({ file: '{not json' }).c.snapshot()).toMatchObject({ commands: [], fetchedAt: null })
  })

  it('does not ask a provider that is not running, and asks once however often it is told to', async () => {
    const idle = catalog({ ready: false })
    await idle.c.refreshIfStale()
    expect(idle.fetch).not.toHaveBeenCalled()

    let release: (r: ChatCallResult) => void = () => {}
    const k = catalog({ fetch: () => new Promise((r) => (release = r)) })
    const a = k.c.refreshIfStale()
    const b = k.c.refreshIfStale(true)
    release({ ok: true, result: SKILLS })
    await Promise.all([a, b])
    expect(k.fetch).toHaveBeenCalledTimes(1)
  })
})
