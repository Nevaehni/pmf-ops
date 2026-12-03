import { describe, expect, it } from 'vitest'
import { LIVE_DEFAULT_MS, LIVE_MAX_MS, LIVE_MIN_MS, LIVE_PRESETS_MS, formatInterval, liveIntervalMs, parseInterval } from '../src/shared/liveInterval'

// The live metrics were read every 2 s, fixed. Now 0.25 s to 120 min.

describe('the live metrics interval', () => {
  it('is 2 s until changed, and always in range', () => {
    expect(liveIntervalMs(undefined)).toBe(LIVE_DEFAULT_MS)
    expect(LIVE_DEFAULT_MS).toBe(2000)
    expect(liveIntervalMs('fast')).toBe(2000)
    expect(liveIntervalMs(10)).toBe(LIVE_MIN_MS)
    expect(liveIntervalMs(10 * LIVE_MAX_MS)).toBe(LIVE_MAX_MS)
    expect(liveIntervalMs(Number.NaN)).toBe(2000)
    expect(LIVE_MIN_MS).toBe(250)
    expect(LIVE_MAX_MS).toBe(7_200_000)
  })

  it('offers presets from the minimum to the maximum, in order', () => {
    expect(LIVE_PRESETS_MS[0]).toBe(LIVE_MIN_MS)
    expect(LIVE_PRESETS_MS.at(-1)).toBe(LIVE_MAX_MS)
    expect([...LIVE_PRESETS_MS].sort((a, b) => a - b)).toEqual(LIVE_PRESETS_MS)
    expect(LIVE_PRESETS_MS).toContain(LIVE_DEFAULT_MS)
  })

  it('reads as people write it', () => {
    expect(formatInterval(250)).toBe('0.25 s')
    expect(formatInterval(2000)).toBe('2 s')
    expect(formatInterval(90_000)).toBe('90 s')
    expect(formatInterval(5 * 60_000)).toBe('5 min')
    expect(formatInterval(90 * 60_000)).toBe('1 h 30 min')
    expect(formatInterval(120 * 60_000)).toBe('2 h')
  })

  it('takes what people type, and refuses what is out of range or not an interval', () => {
    expect(parseInterval('0.25s')).toBe(250)
    expect(parseInterval('0,5 s')).toBe(500)
    expect(parseInterval('500ms')).toBe(500)
    expect(parseInterval('90')).toBe(90_000)
    expect(parseInterval('5m')).toBe(300_000)
    expect(parseInterval('2 h')).toBe(7_200_000)
    expect(parseInterval('100ms')).toBeNull()
    expect(parseInterval('3h')).toBeNull()
    expect(parseInterval('soon')).toBeNull()
    expect(parseInterval('')).toBeNull()
    expect(parseInterval('1h 30m')).toBe(90 * 60_000)
    expect(parseInterval('1 30')).toBeNull()
    for (const ms of [...LIVE_PRESETS_MS, 90 * 60_000, 750]) expect(parseInterval(formatInterval(ms))).toBe(ms)
  })
})

