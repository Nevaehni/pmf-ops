// How often the live metrics (the strip under a session, the Monitor tab and
// the fleet cards) sample a server. It was a fixed 2 s. A person watching a
// load test wants a quarter of a second; one leaving a laptop on a metered link
// wants minutes. The loop waits for each sample before scheduling the next
// (useServerMetrics), so a short interval on a slow link samples as fast as the
// link allows rather than queueing work on the connection the terminal uses.

export const LIVE_MIN_MS = 250
export const LIVE_MAX_MS = 120 * 60_000
export const LIVE_DEFAULT_MS = 2000

/** The choices offered in the menus; any value in range can be typed. */
export const LIVE_PRESETS_MS: readonly number[] = [
  250, 500, 1000, 2000, 5000, 10_000, 30_000, 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 120 * 60_000
]

/** A saved value made usable: absent, junk or out of range comes back in range. */
export function liveIntervalMs(saved: unknown): number {
  if (typeof saved !== 'number' || !Number.isFinite(saved)) return LIVE_DEFAULT_MS
  return Math.min(LIVE_MAX_MS, Math.max(LIVE_MIN_MS, Math.round(saved)))
}

/** "0.25 s", "2 s", "90 s", "5 min", "1 h 30 min", "2 h". */
export function formatInterval(ms: number): string {
  if (ms < 60_000) {
    const s = ms / 1000
    return `${Number.isInteger(s) ? s : Number(s.toFixed(2))} s`
  }
  if (ms % 60_000 !== 0) return `${Math.round(ms / 1000)} s`
  const min = ms / 60_000
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const rest = min % 60
  return rest ? `${h} h ${rest} min` : `${h} h`
}

/**
 * What a person typed, as milliseconds, or null when it is not an interval or
 * not in range. A bare number is seconds. Accepts ms, s, sec, m, min, h, hr,
 * with or without a space, and a comma for the decimal point.
 */
export function parseInterval(text: string): number | null {
  // One or more parts, so what formatInterval writes ("1 h 30 min") reads back.
  // A bare number is seconds; only the last part may leave its unit off.
  const part = /(\d+(?:[.,]\d+)?)\s*(ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)?/giy
  const src = text.trim()
  if (!src) return null
  let ms = 0
  let at = 0
  while (at < src.length) {
    part.lastIndex = at
    const m = part.exec(src)
    if (!m) return null
    at = part.lastIndex
    while (src[at] === ' ') at++
    if (!m[2] && at < src.length) return null
    const n = Number(m[1].replace(',', '.'))
    const unit = (m[2] ?? 's').toLowerCase()
    ms += n * (unit === 'ms' ? 1 : unit.startsWith('h') ? 3_600_000 : unit.startsWith('m') ? 60_000 : 1000)
  }
  ms = Math.round(ms)
  return ms >= LIVE_MIN_MS && ms <= LIVE_MAX_MS ? ms : null
}
