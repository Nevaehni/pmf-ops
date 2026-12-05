import { open } from 'node:fs/promises'

/** Bytes read per poll at most, so a runaway log cannot stall the main process. */
const MAX_READ = 64 * 1024

export interface LogTail {
  /** The last complete line read, or null before the first. */
  lastLine(): string | null
  /** Reads what is left, then stops. */
  stop(): Promise<void>
}

/**
 * Follow a log file another process is writing, line by line.
 *
 * For openvpn on Windows, which the Interactive Service starts with its
 * console output sent to NUL: `--log <file>` is the only place its own words
 * go before its management channel starts talking, and a start that stalls
 * before then is exactly when they are needed. Polled rather than watched,
 * because the file may not exist yet when this starts and fs.watch on Windows
 * misses writes from another process.
 */
export function tailLog(path: string, onLine: (line: string) => void, pollMs = 500): LogTail {
  let offset = 0
  let partial = ''
  let last: string | null = null
  let stopped = false
  let running: Promise<void> = Promise.resolve()

  const readMore = async (): Promise<void> => {
    let fh
    try {
      fh = await open(path, 'r')
    } catch {
      return // not written yet
    }
    try {
      const { size } = await fh.stat()
      if (size < offset) {
        // Rewritten from the start: openvpn truncates on open.
        offset = 0
        partial = ''
      }
      while (offset < size) {
        const len = Math.min(MAX_READ, size - offset)
        const buf = Buffer.alloc(len)
        const { bytesRead } = await fh.read(buf, 0, len, offset)
        if (bytesRead === 0) break
        offset += bytesRead
        const text = partial + buf.subarray(0, bytesRead).toString('utf8')
        const lines = text.split(/\r?\n/)
        partial = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          last = line
          onLine(line)
        }
        if (len === MAX_READ) break
      }
    } finally {
      await fh.close()
    }
  }

  const tick = (): void => {
    if (stopped) return
    running = readMore()
      .catch(() => undefined)
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, pollMs)
      })
  }
  let timer: ReturnType<typeof setTimeout> = setTimeout(tick, 0)

  return {
    lastLine: () => last,
    stop: async () => {
      stopped = true
      clearTimeout(timer)
      await running
      await readMore().catch(() => undefined)
      if (partial.trim()) {
        last = partial
        onLine(partial)
        partial = ''
      }
    }
  }
}
