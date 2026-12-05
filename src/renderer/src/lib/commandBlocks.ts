import type { Terminal } from '@xterm/xterm'
import type { PromptMark } from '../../../shared/shellIntegration'
import { rowsText } from './terminalRegistry'

/**
 * Commands as blocks: where each command's prompt, input and output are in the
 * scrollback, what it exited with and how long it took.
 *
 * Built from the OSC 133 marks the shell sends (see shared/shellIntegration.ts):
 *
 *   A  prompt starts       -> a new block
 *   B  input starts        -> where the typed command begins
 *   C  command starts      -> where its output begins, and the clock starts
 *   D;n  command finished  -> where its output ends, and the exit status
 *
 * A shell that sends no marks gets no blocks, and everything built on them
 * stays hidden rather than guessing from the screen.
 *
 * Positions are xterm markers, not row numbers: a row number goes wrong the
 * moment the scrollback is trimmed, and a marker moves with its line and is
 * disposed when the line falls off the top. Markers come in through `mark`, so
 * this file knows nothing about xterm and is tested without a terminal.
 */

/** The part of xterm's IMarker this needs. */
export interface BlockMarker {
  readonly line: number
  readonly isDisposed: boolean
  dispose(): void
}

export interface CommandBlock {
  id: number
  /** The prompt's first row (A), or the input row when the shell sent no A. */
  prompt: BlockMarker
  /** Where typing starts (B), and the column on that row. */
  input?: { marker: BlockMarker; col: number }
  /** The first row of output (C). Absent until the command runs. */
  output?: BlockMarker
  /** The row the shell was on when it reported the end (D): one past the output. */
  end?: BlockMarker
  /** Null when the shell finished without saying how. Absent while running. */
  exit?: number | null
  startedAt?: number
  endedAt?: number
}

export type BlockState = 'prompt' | 'running' | 'ok' | 'failed' | 'done'

export function blockState(b: CommandBlock): BlockState {
  if (!b.output) return 'prompt'
  if (b.endedAt === undefined) return 'running'
  if (b.exit === null || b.exit === undefined) return 'done'
  return b.exit === 0 ? 'ok' : 'failed'
}

/** Kept per terminal; older blocks are forgotten, as their lines will have been. */
const MAX_BLOCKS = 1000

export class CommandBlocks {
  private blocks: CommandBlock[] = []
  private nextId = 1
  private listeners = new Set<() => void>()
  /** The command the person stepped to with previous/next; none means "the newest". */
  private selectedId: number | undefined

  constructor(
    /** A marker at the cursor's current row; undefined when the terminal cannot make one. */
    private readonly mark: () => BlockMarker | undefined,
    /** The cursor's column, for where typing starts on the input row. */
    private readonly cursorCol: () => number,
    private readonly now: () => number = Date.now
  ) {}

  /** Fold one mark in. Returns the block it touched, if any. */
  apply(m: PromptMark): CommandBlock | undefined {
    const current = this.blocks[this.blocks.length - 1]
    switch (m.kind) {
      case 'prompt-start': {
        // A prompt that never ran a command (Enter on an empty line, Ctrl+C)
        // is replaced rather than kept: it has nothing to show.
        if (current && !current.output) this.drop(current)
        return this.open()
      }
      case 'input-start': {
        const block = current && !current.output ? current : this.open()
        const marker = this.mark()
        if (marker) block.input = { marker, col: this.cursorCol() }
        this.changed()
        return block
      }
      case 'command-start': {
        // fish sends C and D but no prompt marks, so a command can start with
        // no block open for it. It gets one, without a known input row.
        const block = current && !current.output ? current : this.open()
        const marker = this.mark()
        if (!marker) return block
        block.output = marker
        block.startedAt = this.now()
        // A new command brings the person back to the bottom, as typing does.
        this.selectedId = undefined
        this.changed()
        return block
      }
      case 'command-done': {
        // zsh and bash report D before every prompt, the first one included,
        // so a D with no command running belongs to nothing.
        if (!current?.output || current.endedAt !== undefined) return undefined
        current.end = this.mark()
        current.exit = m.exit
        current.endedAt = this.now()
        this.changed()
        return current
      }
    }
  }

  private open(): CommandBlock {
    const prompt = this.mark()
    const block: CommandBlock = { id: this.nextId++, prompt: prompt ?? DEAD }
    this.blocks.push(block)
    if (this.blocks.length > MAX_BLOCKS) for (const b of this.blocks.splice(0, this.blocks.length - MAX_BLOCKS)) dispose(b)
    this.changed()
    return block
  }

  private drop(b: CommandBlock): void {
    dispose(b)
    this.blocks = this.blocks.filter((x) => x !== b)
  }

  /** Every block whose prompt is still in the scrollback, oldest first. */
  all(): CommandBlock[] {
    this.blocks = this.blocks.filter((b) => !b.prompt.isDisposed)
    return this.blocks
  }

  /** Commands that have run or are running: the ones worth showing. */
  commands(): CommandBlock[] {
    return this.all().filter((b) => b.output && !b.output.isDisposed)
  }

  /** The newest command, finished or not. */
  last(): CommandBlock | undefined {
    const c = this.commands()
    return c[c.length - 1]
  }

  /** The nearest command whose prompt is above `line`, for "previous command". */
  before(line: number): CommandBlock | undefined {
    const c = this.commands()
    for (let i = c.length - 1; i >= 0; i--) if (c[i].prompt.line < line) return c[i]
    return undefined
  }

  /** The nearest command whose prompt is below `line`. */
  after(line: number): CommandBlock | undefined {
    return this.commands().find((b) => b.prompt.line > line)
  }

  /** The command stepped to, or the newest when none has been. */
  selected(): CommandBlock | undefined {
    return (this.selectedId !== undefined && this.byId(this.selectedId)) || this.last()
  }

  /** Back to "the newest", without moving anything. */
  clearSelection(): void {
    if (this.selectedId === undefined) return
    this.selectedId = undefined
    this.changed()
  }

  /** Whether a command was stepped to, rather than the newest being shown. */
  hasSelection(): boolean {
    return this.selectedId !== undefined && !!this.byId(this.selectedId)
  }

  /**
   * Step to the previous (-1) or next (+1) command. From nothing selected,
   * previous is the newest command. Next from the newest selects nothing,
   * which means "back to the bottom". Returns what is selected after the step.
   */
  step(dir: -1 | 1): CommandBlock | undefined {
    const c = this.commands()
    if (!c.length) return undefined
    const at = this.selectedId === undefined ? -1 : c.findIndex((b) => b.id === this.selectedId)
    let next: CommandBlock | undefined
    if (at === -1) next = dir < 0 ? c[c.length - 1] : undefined
    else next = c[Math.max(0, at + dir)] // past the end is undefined: back to the bottom
    this.selectedId = next?.id
    this.changed()
    return next
  }

  byId(id: number): CommandBlock | undefined {
    return this.commands().find((b) => b.id === id)
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private changed(): void {
    for (const fn of this.listeners) fn()
  }

  dispose(): void {
    for (const b of this.blocks) dispose(b)
    this.blocks = []
    this.listeners.clear()
  }
}

const DEAD: BlockMarker = { line: -1, isDisposed: true, dispose: () => undefined }

function dispose(b: CommandBlock): void {
  b.prompt.dispose()
  b.input?.marker.dispose()
  b.output?.dispose()
  b.end?.dispose()
}

/**
 * The rows that hold a block's output: from its C row to the row before its D,
 * or to `cursorRow` while it is still running. Null when the output has
 * scrolled away.
 */
export function outputRows(b: CommandBlock, cursorRow: number): { from: number; to: number } | null {
  if (!b.output || b.output.isDisposed) return null
  const from = b.output.line
  const to = b.end && !b.end.isDisposed ? b.end.line - 1 : cursorRow
  return to >= from ? { from, to } : { from, to: from - 1 }
}

/** How long a command took, as a person reads it: 120 ms, 4.2 s, 3 min 5 s. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
  const min = Math.floor(ms / 60_000)
  const sec = Math.round((ms % 60_000) / 1000)
  if (min < 60) return sec ? `${min} min ${sec} s` : `${min} min`
  const h = Math.floor(min / 60)
  return `${h} h ${min % 60} min`
}

/**
 * The command line as typed, from the screen: the input row from its column,
 * and any rows after it up to where the output starts. The shell's prompt is
 * not part of it, which is the reason B is recorded at all.
 */
export function commandText(
  b: CommandBlock,
  row: (line: number) => { text: string; wrapped: boolean } | undefined
): string {
  if (!b.input || b.input.marker.isDisposed) return ''
  const first = b.input.marker.line
  const last = b.output && !b.output.isDisposed ? b.output.line - 1 : first
  let out = ''
  for (let l = first; l <= Math.max(first, last); l++) {
    const r = row(l)
    if (!r) continue
    if (l === first) out = r.text.slice(b.input.col)
    // A wrapped row is the same line carried on; any other is a continuation
    // line the shell asked for (a trailing backslash, an open quote).
    else out += (r.wrapped ? '' : '\n') + r.text
  }
  return out.trim()
}

/** The command's text and output, read from the scrollback. */
export function blockText(term: Terminal, b: CommandBlock): { command: string; output: string } {
  const buf = term.buffer.normal
  const command = commandText(b, (l) => {
    const line = buf.getLine(l)
    return line ? { text: line.translateToString(true), wrapped: line.isWrapped } : undefined
  })
  const rows = outputRows(b, buf.baseY + buf.cursorY)
  const output = rows && rows.to >= rows.from ? rowsText(term, rows.from, rows.to) : ''
  return { command, output }
}

/**
 * Scroll to the previous or next command's prompt. Past the newest command,
 * back to the bottom, where typing is.
 */
export function stepCommand(term: Terminal, tracker: CommandBlocks, dir: -1 | 1): void {
  const b = tracker.step(dir)
  if (b) term.scrollToLine(Math.max(0, b.prompt.line))
  else term.scrollToBottom()
}
