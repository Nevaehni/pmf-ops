import type { PromptState } from './clickToMove'

/**
 * The command on the line where Enter was just pressed, read off the screen.
 *
 * Read from what the terminal shows rather than from the keys typed, so a
 * command recalled with the up arrow or finished with Tab is recorded as it
 * ran. Pure, and knowing nothing about xterm: the caller hands rows in.
 *
 * Returns null whenever this is not a shell prompt the user typed at:
 *   - the alternate screen (vim, less, top): keys there are not commands;
 *   - a command is running (OSC 133 C without D): the input is going to that
 *     program, which is where passwords are typed;
 *   - no OSC 133 marks and no recognisable prompt on the line.
 * A command starting with a space is left out, as shells do with
 * HISTCONTROL=ignorespace.
 */
export interface ScreenRows {
  /** Untrimmed text of an absolute row, and whether it continues the row above. */
  row(n: number): { text: string; wrapped: boolean } | null
}

/** A prompt ending in $ # % > ❯ or », then a space. Lazy: the first one wins. */
const PROMPT = /^(.{0,200}?[$#%>❯»])\s(.*)$/

export function commandAtCursor(
  rows: ScreenRows,
  cursorRow: number,
  prompt: PromptState,
  cols: number,
  alternate: boolean
): string | null {
  if (alternate || prompt.running) return null

  let start = cursorRow
  while (start > 0 && rows.row(start)?.wrapped) start--
  let end = cursorRow
  while (rows.row(end + 1)?.wrapped) end++
  const parts: string[] = []
  for (let r = start; r <= end; r++) parts.push(rows.row(r)?.text ?? '')
  const line = parts.join('').replace(/\s+$/, '')

  let raw: string | null = null
  if (
    prompt.inputRow !== null &&
    prompt.inputCol !== null &&
    prompt.cols === cols &&
    prompt.inputRow >= start &&
    prompt.inputRow <= end
  ) {
    raw = line.slice((prompt.inputRow - start) * cols + prompt.inputCol)
  } else {
    const m = PROMPT.exec(line)
    if (m) raw = m[2]
  }
  if (raw === null || raw.startsWith(' ')) return null
  const command = raw.trim()
  return command.length > 0 ? command : null
}

type Listener = (target: string) => void
const listeners = new Set<Listener>()

/** Called after a command is kept, so an open History view can refresh. */
export function onCommandRecorded(cb: Listener): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** Hand one command to main, which redacts and keeps it. Returns its id,
 *  for attaching its output once it has finished. */
export function recordCommand(target: string, command: string, cwd?: string): string {
  const id = crypto.randomUUID()
  const api = window.opsmaxx?.commandHistory
  if (!api) return id
  void api
    .add({ id, at: Date.now(), target, command, ...(cwd ? { cwd } : {}) })
    .then((kept) => {
      if (kept) for (const l of listeners) l(target)
    })
    .catch(() => {})
  return id
}

/** Attach a recorded command's output. Main redacts and caps it. */
export function recordOutput(target: string, id: string, output: string): void {
  void window.opsmaxx?.commandHistory
    ?.setOutput(id, output)
    .then((kept) => {
      if (kept) for (const l of listeners) l(target)
    })
    .catch(() => {})
}

/** A prompt with nothing typed after it: the shell is waiting again. */
export function isBarePrompt(line: string): boolean {
  return /^.{0,200}[$#%>❯»]$/.test(line.trimEnd())
}
