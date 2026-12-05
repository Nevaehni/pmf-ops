/**
 * How much history is kept: one number the user sets (Settings → Terminal →
 * Entries to keep), applied per connection to the terminal's command history
 * and to database query history, and in total to the clipboard history.
 *
 * When a new entry would go over it, the oldest is removed in the same step:
 * a history never refuses the newest entry, and never grows past the number.
 * Raising it keeps more from then on; it does not bring back what was removed.
 */

export const DEFAULT_HISTORY_LIMIT = 200
export const MIN_HISTORY_LIMIT = 20
export const MAX_HISTORY_LIMIT = 5000

/**
 * The most one history file may hold. A count alone does not bound the disk
 * when entries carry command output or query results; past this, the output
 * of the oldest entries goes first, and the entries themselves stay.
 */
export const HISTORY_FILE_BUDGET_BYTES = 50 * 1024 * 1024

/** A limit as stored, or null when the value is not one. */
export function historyLimitOf(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const n = Math.round(v)
  return n >= MIN_HISTORY_LIMIT && n <= MAX_HISTORY_LIMIT ? n : null
}

/**
 * At most `limit` entries for each key, keeping the newest. `list` is newest
 * first, and stays in that order.
 */
export function keepNewestPerKey<T>(list: readonly T[], keyOf: (e: T) => string, limit: number): T[] {
  const seen = new Map<string, number>()
  const out: T[] = []
  for (const e of list) {
    const k = keyOf(e)
    const n = seen.get(k) ?? 0
    if (n >= limit) continue
    seen.set(k, n + 1)
    out.push(e)
  }
  return out
}

/**
 * Within `budget` bytes, dropping the bulky part (output, a result) of the
 * oldest entries first. `list` is newest first; `size` is an entry's size as
 * stored and `slim` the entry without its bulky part. Entries are never
 * dropped here: only the count removes an entry.
 */
export function withinBudget<T>(
  list: readonly T[],
  size: (e: T) => number,
  slim: (e: T) => T,
  budget = HISTORY_FILE_BUDGET_BYTES
): T[] {
  let total = 0
  for (const e of list) total += size(e)
  if (total <= budget) return [...list]
  const out = [...list]
  for (let i = out.length - 1; i >= 0 && total > budget; i--) {
    const slimmed = slim(out[i])
    if (slimmed === out[i]) continue
    total -= size(out[i]) - size(slimmed)
    out[i] = slimmed
  }
  return out
}
