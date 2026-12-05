import { describe, expect, it } from 'vitest'
import {
  CommandBlocks,
  blockState,
  commandText,
  formatDuration,
  outputRows,
  type BlockMarker
} from '../src/renderer/src/lib/commandBlocks'
import { parseOsc133 } from '../src/shared/shellIntegration'
import { explainPrompt, parseExplanation, EXPLAIN_MAX_OUTPUT } from '../src/main/services/aiCommand'
import { formatTerminalCommands } from '../src/main/services/mcpServer'

/**
 * Commands as blocks, from the marks a real zsh or bash sends. The order is
 * the shells' own: precmd sends D for the last command and then A for the next
 * prompt, PS1 ends in B, and preexec (or PS0) sends C.
 */

/** A fake terminal: a cursor row, and markers that can be trimmed away. */
function harness() {
  let row = 0
  let col = 0
  let clock = 1000
  const markers: { line: number; isDisposed: boolean; dispose(): void }[] = []
  const tracker = new CommandBlocks(
    () => {
      const m = { line: row, isDisposed: false, dispose: () => (m.isDisposed = true) }
      markers.push(m)
      return m as BlockMarker
    },
    () => col,
    () => clock
  )
  const send = (payload: string): void => {
    const mark = parseOsc133(payload)
    if (mark) tracker.apply(mark)
  }
  return {
    tracker,
    send,
    at: (r: number, c = 0) => {
      row = r
      col = c
    },
    tick: (ms: number) => (clock += ms),
    /** The scrollback lost its first `n` rows. */
    trim: (n: number) => {
      for (const m of markers) {
        m.line -= n
        if (m.line < 0) m.isDisposed = true
      }
    }
  }
}

/** One prompt, one command, its output, and the next prompt: `$ ls` printing two rows. */
function runOne(h: ReturnType<typeof harness>, top: number, exit: number, ms: number): void {
  h.at(top)
  h.send('A')
  h.at(top, 2)
  h.send('B')
  h.at(top + 1)
  h.send('C')
  h.tick(ms)
  h.at(top + 3)
  h.send(`D;${exit}`)
}

describe('command blocks', () => {
  it('ignores the D a shell sends before its very first prompt', () => {
    const h = harness()
    h.send('D;0')
    expect(h.tracker.commands()).toEqual([])
  })

  it('records where a command was typed, where its output is, its exit and how long it took', () => {
    const h = harness()
    runOne(h, 0, 0, 1200)
    const [b] = h.tracker.commands()
    expect(blockState(b)).toBe('ok')
    expect(b.prompt.line).toBe(0)
    expect(b.input).toMatchObject({ col: 2 })
    expect(b.endedAt! - b.startedAt!).toBe(1200)
    expect(outputRows(b, 99)).toEqual({ from: 1, to: 2 })
  })

  it('tells a failure from a success, and a running command from both', () => {
    const h = harness()
    runOne(h, 0, 0, 10)
    runOne(h, 3, 127, 10)
    h.at(6)
    h.send('A')
    h.send('B')
    h.at(7)
    h.send('C')
    expect(h.tracker.commands().map(blockState)).toEqual(['ok', 'failed', 'running'])
    // Running: its output runs to wherever the cursor is now.
    expect(outputRows(h.tracker.last()!, 9)).toEqual({ from: 7, to: 9 })
  })

  it('does not keep a prompt where nothing was run (Enter on an empty line, Ctrl+C)', () => {
    const h = harness()
    h.send('A')
    h.send('B')
    h.at(1)
    h.send('A')
    h.send('B')
    expect(h.tracker.all()).toHaveLength(1)
    expect(h.tracker.commands()).toEqual([])
  })

  it('works for fish, which sends C and D but no prompt marks', () => {
    const h = harness()
    h.at(4)
    h.send('C')
    h.at(6)
    h.send('D;1')
    const [b] = h.tracker.commands()
    expect(blockState(b)).toBe('failed')
    expect(b.input).toBeUndefined()
  })

  it('steps back through commands and returns to the bottom past the newest', () => {
    const h = harness()
    runOne(h, 0, 0, 1)
    runOne(h, 3, 1, 1)
    runOne(h, 6, 0, 1)
    const ids = h.tracker.commands().map((b) => b.id)
    expect(h.tracker.step(-1)?.id).toBe(ids[2])
    expect(h.tracker.step(-1)?.id).toBe(ids[1])
    expect(h.tracker.step(-1)?.id).toBe(ids[0])
    // The oldest stays the oldest.
    expect(h.tracker.step(-1)?.id).toBe(ids[0])
    expect(h.tracker.step(1)?.id).toBe(ids[1])
    expect(h.tracker.step(1)?.id).toBe(ids[2])
    expect(h.tracker.step(1)).toBeUndefined()
    expect(h.tracker.hasSelection()).toBe(false)
  })

  it('goes back to the newest when a new command runs', () => {
    const h = harness()
    runOne(h, 0, 0, 1)
    runOne(h, 3, 0, 1)
    h.tracker.step(-1)
    h.tracker.step(-1)
    expect(h.tracker.hasSelection()).toBe(true)
    runOne(h, 6, 0, 1)
    expect(h.tracker.hasSelection()).toBe(false)
    expect(h.tracker.selected()?.prompt.line).toBe(6)
  })

  it('forgets commands whose prompt has scrolled out of the scrollback', () => {
    const h = harness()
    runOne(h, 0, 0, 1)
    runOne(h, 3, 0, 1)
    h.trim(2)
    expect(h.tracker.commands()).toHaveLength(1)
    expect(h.tracker.commands()[0].prompt.line).toBe(1)
  })

  it('reads the command without its prompt, joining wrapped rows and keeping continuation lines', () => {
    const h = harness()
    h.at(0)
    h.send('A')
    h.at(0, 7)
    h.send('B')
    h.at(3)
    h.send('C')
    const rows: Record<number, { text: string; wrapped: boolean }> = {
      0: { text: 'host:~$ echo "a very lo', wrapped: false },
      1: { text: 'ng line" && \\', wrapped: true },
      2: { text: '> echo next', wrapped: false }
    }
    expect(commandText(h.tracker.last()!, (l) => rows[l])).toBe('echo "a very long line" && \\\n> echo next')
  })

  it('says a duration the way a person reads it', () => {
    expect(formatDuration(87)).toBe('87 ms')
    expect(formatDuration(4210)).toBe('4.2 s')
    expect(formatDuration(42_000)).toBe('42 s')
    expect(formatDuration(185_000)).toBe('3 min 5 s')
    expect(formatDuration(3_900_000)).toBe('1 h 5 min')
  })
})

describe('why did this fail', () => {
  it('sends the command, the exit status and only the end of the output', () => {
    const long = `start\n${'x'.repeat(EXPLAIN_MAX_OUTPUT)}\nPermission denied`
    const p = explainPrompt({ command: 'cat /etc/shadow', exit: 1, output: long, cwd: '/root' })
    expect(p).toContain('Command: cat /etc/shadow')
    expect(p).toContain('Exit status: 1')
    expect(p).toContain('Current directory: /root')
    expect(p).toContain('Permission denied')
    expect(p).not.toContain('start')
  })

  it('splits the explanation from the suggested command, and drops "none"', () => {
    expect(parseExplanation('The file is not readable by this user.\nFIX: sudo cat /etc/shadow')).toEqual({
      explanation: 'The file is not readable by this user.',
      fix: 'sudo cat /etc/shadow'
    })
    expect(parseExplanation('A typo in the host name.\nFIX: none')).toEqual({ explanation: 'A typo in the host name.' })
    expect(parseExplanation('Missing package.\nFIX: `$ apt install jq`')).toEqual({ explanation: 'Missing package.', fix: 'apt install jq' })
  })
})

describe('read_terminal with commands', () => {
  it('lists each command with its status, time and output, redacted', () => {
    const out = formatTerminalCommands(
      [
        { command: 'curl -u admin:hunter2 https://x', exit: 22, running: false, ms: 1530, output: 'curl: (22) 401', truncated: false },
        { command: 'make', exit: null, running: true, ms: null, output: '', truncated: false }
      ],
      (t) => t.replace('hunter2', '[redacted]')
    )
    expect(out).toContain('$ curl -u admin:[redacted] https://x\n[exit 22, 1.5 s]\ncurl: (22) 401')
    expect(out).toContain('$ make\n[still running]\n(no output)')
  })

  it('says when the shell reports no commands, rather than that there are none', () => {
    expect(formatTerminalCommands(undefined, (t) => t)).toMatch(/does not report its commands/)
    expect(formatTerminalCommands([], (t) => t)).toBe('Commands: none reported yet.')
  })
})
