import { describe, it, expect, beforeEach, vi } from 'vitest'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { NO_PROMPT } from '../src/renderer/src/lib/clickToMove'
import { commandAtCursor, type ScreenRows } from '../src/renderer/src/lib/commandCapture'
import { redactCommandLine, sanitizeCommandEntry } from '../src/shared/commandHistory'

const keyring = { available: true, backend: null as string | null }
vi.mock('../src/main/services/secretsBackend', () => ({
  secretsAvailable: () => keyring.available,
  secretsWritable: () => keyring.available && keyring.backend !== 'basic_text',
  secretsBackend: () => keyring.backend
}))

const {
  appendCommand,
  clearCommandHistory,
  listCommands,
  resetCommandHistoryForTests,
  setCommandHistoryLimit,
  setCommandOutput
} = await import(
  '../src/main/services/commandHistory'
)

safeStorage.encryptString = (s: string) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a))
safeStorage.decryptString = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8')

const FILE = join(app.getPath('userData'), 'pmf-ops-command-history.jsonl')

/** A screen from plain lines; a line starting with "+" continues the one above. */
function screen(lines: string[], cols = 40): ScreenRows {
  return {
    row: (n) => {
      const l = lines[n]
      if (l === undefined) return null
      const wrapped = l.startsWith('+')
      return { text: (wrapped ? l.slice(1) : l).padEnd(cols, ' '), wrapped }
    }
  }
}

describe('reading the command off the screen', () => {
  it('takes the text after a common prompt', () => {
    expect(commandAtCursor(screen(['ada@web:~$ ls -la /var/log']), 0, NO_PROMPT, 40, false)).toBe('ls -la /var/log')
    expect(commandAtCursor(screen(['[root@db ~]# systemctl status nginx']), 0, NO_PROMPT, 40, false)).toBe(
      'systemctl status nginx'
    )
  })

  it('joins a command that wrapped onto the next row', () => {
    // Exactly 40 columns, so the command runs straight on into the next row.
    const rows = screen(['$ echo ' + 'a'.repeat(33), '+bbbb'], 40)
    expect(commandAtCursor(rows, 1, NO_PROMPT, 40, false)).toBe('echo ' + 'a'.repeat(33) + 'bbbb')
  })

  it('uses the OSC 133 input position when there is one', () => {
    const prompt = { inputRow: 0, inputCol: 6, running: false, cols: 40 }
    expect(commandAtCursor(screen(['weird>git status']), 0, prompt, 40, false)).toBe('git status')
  })

  it('records nothing in a full-screen app, while a program reads input, or at a password prompt', () => {
    expect(commandAtCursor(screen(['$ :wq']), 0, NO_PROMPT, 40, true)).toBeNull()
    expect(commandAtCursor(screen(['$ secret']), 0, { ...NO_PROMPT, running: true }, 40, false)).toBeNull()
    expect(commandAtCursor(screen(['[sudo] password for ada: ']), 0, NO_PROMPT, 40, false)).toBeNull()
    expect(commandAtCursor(screen(["ada@web's password: "]), 0, NO_PROMPT, 40, false)).toBeNull()
  })

  it('leaves out a command that starts with a space', () => {
    expect(commandAtCursor(screen(['$  export TOKEN=x']), 0, NO_PROMPT, 40, false)).toBeNull()
  })
})

describe('redaction', () => {
  it('removes credentials typed as flags', () => {
    expect(redactCommandLine('mysql --password=hunter2 db')).toBe('mysql --password=[REDACTED] db')
    expect(redactCommandLine('sshpass -p hunter2 ssh box')).toBe('sshpass -p [REDACTED] ssh box')
    expect(redactCommandLine('curl -u ada:hunter2 https://x')).toBe('curl -u ada:[REDACTED] https://x')
  })

  it('refuses an entry with a target that is not a connection', () => {
    expect(sanitizeCommandEntry({ id: 'abcdef12', at: 1, target: '../etc', command: 'ls' })).toBeNull()
  })
})

describe('the stored history', () => {
  beforeEach(() => {
    keyring.available = true
    keyring.backend = null
    rmSync(FILE, { force: true })
    resetCommandHistoryForTests()
  })

  const add = (command: string, target = 'server:s1', at = Date.now()): ReturnType<typeof appendCommand> =>
    appendCommand({ id: `id-${Math.random().toString(36).slice(2, 10)}`, at, target, command })

  it('keeps commands sealed and redacted, newest first, per connection', () => {
    add('ls', 'server:s1', Date.now() - 2000)
    add('export API_TOKEN=abc123 && deploy')
    add('whoami', 'local:zsh')
    const s1 = listCommands({ targets: ['server:s1'] })
    expect(s1.map((e) => e.command)).toEqual(['export API_TOKEN=[REDACTED] && deploy', 'ls'])
    const disk = readFileSync(FILE, 'utf8')
    expect(disk).not.toContain('deploy')
    expect(disk).not.toContain('abc123')
  })

  it('writes nothing to disk without a real keyring', () => {
    keyring.backend = 'basic_text'
    add('ls')
    expect(listCommands({})).toHaveLength(1)
    expect(existsSync(FILE)).toBe(false)
  })

  it('clears one connection, or everything', () => {
    add('ls', 'server:s1')
    add('pwd', 'server:s2')
    clearCommandHistory('server:s1')
    expect(listCommands({}).map((e) => e.target)).toEqual(['server:s2'])
    clearCommandHistory()
    expect(listCommands({})).toHaveLength(0)
    expect(existsSync(FILE)).toBe(false)
  })

  it('keeps output redacted and sealed, and reads it back after a restart', () => {
    const e = add('env')!
    expect(setCommandOutput(e.id, 'HOME=/root\nAPI_TOKEN=abc123secret')).toBe(true)
    expect(readFileSync(FILE, 'utf8')).not.toContain('HOME=/root')
    resetCommandHistoryForTests()
    const [back] = listCommands({})
    expect(back.id).toBe(e.id)
    expect(back.output).toContain('HOME=/root')
    expect(back.output).not.toContain('abc123secret')
    expect(listCommands({})).toHaveLength(1)
  })

  it('does not keep commands that only tidy or leave the terminal', () => {
    expect(add('clear')).toBeNull()
    expect(add('  exit ')).toBeNull()
    expect(add('logout')).toBeNull()
    // With arguments it is a real command, and so is anything else.
    expect(add('exit 1')).not.toBeNull()
    expect(add('clearance-report')).not.toBeNull()
    expect(listCommands({}).map((e) => e.command).sort()).toEqual(['clearance-report', 'exit 1'])
  })

  it('ignores output for a command it never recorded', () => {
    expect(setCommandOutput('nope-not-an-id', 'x')).toBe(false)
  })
})

describe('the number of commands kept', () => {
  beforeEach(() => {
    keyring.available = true
    keyring.backend = null
    rmSync(FILE, { force: true })
    resetCommandHistoryForTests()
  })

  let clock = Date.now() - 60_000
  const add = (command: string, target = 'server:s1'): ReturnType<typeof appendCommand> =>
    appendCommand({ id: `id-${Math.random().toString(36).slice(2, 10)}`, at: ++clock, target, command })

  it('keeps every command until the window has said what the limit is', () => {
    for (let i = 0; i < 30; i++) add(`echo ${i}`)
    expect(listCommands({ limit: 1000 })).toHaveLength(30)
  })

  it('removes the oldest of a connection when a new one would go over the limit', () => {
    expect(setCommandHistoryLimit(20)).toBe(true)
    for (let i = 0; i < 21; i++) add(`echo ${i}`)
    const kept = listCommands({ targets: ['server:s1'], limit: 1000 }).map((e) => e.command)
    expect(kept).toHaveLength(20)
    expect(kept[0]).toBe('echo 20')
    expect(kept).not.toContain('echo 0')
  })

  it('counts each connection on its own', () => {
    setCommandHistoryLimit(20)
    for (let i = 0; i < 25; i++) add(`echo ${i}`, 'server:busy')
    add('uptime', 'server:quiet')
    expect(listCommands({ targets: ['server:busy'], limit: 1000 })).toHaveLength(20)
    expect(listCommands({ targets: ['server:quiet'] }).map((e) => e.command)).toEqual(['uptime'])
  })

  it('trims at once when the limit is lowered, on disk as well', () => {
    for (let i = 0; i < 40; i++) add(`echo ${i}`)
    setCommandHistoryLimit(20)
    expect(listCommands({ limit: 1000 })).toHaveLength(20)
    resetCommandHistoryForTests()
    expect(listCommands({ limit: 1000 })).toHaveLength(20)
  })

  it('refuses a limit outside the range, and changes nothing', () => {
    expect(setCommandHistoryLimit(5)).toBe(false)
    expect(setCommandHistoryLimit(1e6)).toBe(false)
    expect(setCommandHistoryLimit('200')).toBe(false)
    for (let i = 0; i < 30; i++) add(`echo ${i}`)
    expect(listCommands({ limit: 1000 })).toHaveLength(30)
  })
})
