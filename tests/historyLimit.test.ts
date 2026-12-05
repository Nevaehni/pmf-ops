import { describe, expect, it } from 'vitest'
import {
  DEFAULT_HISTORY_LIMIT,
  historyLimitOf,
  keepNewestPerKey,
  withinBudget
} from '../src/shared/historyLimit'
import { historyLimitSetting } from '../src/renderer/src/lib/historyLimit'

describe('the history limit', () => {
  it('is 200 unless the user set another', () => {
    expect(DEFAULT_HISTORY_LIMIT).toBe(200)
    expect(historyLimitSetting({})).toBe(200)
    expect(historyLimitSetting({ historyLimit: 1000 })).toBe(1000)
    // A value that is not a limit reads as the default, not as zero.
    expect(historyLimitSetting({ historyLimit: 3 })).toBe(200)
  })

  it('accepts whole numbers from 20 to 5,000 only', () => {
    expect(historyLimitOf(20)).toBe(20)
    expect(historyLimitOf(5000)).toBe(5000)
    expect(historyLimitOf(19)).toBeNull()
    expect(historyLimitOf(5001)).toBeNull()
    expect(historyLimitOf(Number.NaN)).toBeNull()
    expect(historyLimitOf('200')).toBeNull()
  })
})

describe('keeping the newest per connection', () => {
  it('drops the oldest of each key and keeps the order', () => {
    const list = ['a3', 'b2', 'a2', 'a1', 'b1'].map((id) => ({ id, key: id[0] }))
    expect(keepNewestPerKey(list, (e) => e.key, 2).map((e) => e.id)).toEqual(['a3', 'b2', 'a2', 'b1'])
  })
})

describe('the size budget', () => {
  type E = { id: number; out?: string; dropped?: true }
  const size = (e: E): number => JSON.stringify(e).length
  const slim = (e: E): E => (e.out === undefined ? e : { id: e.id, dropped: true })

  it('drops the output of the oldest entries first, and never an entry', () => {
    const list: E[] = [3, 2, 1].map((id) => ({ id, out: 'x'.repeat(100) }))
    const budget = size(list[0]) * 2 + size({ id: 1, dropped: true })
    const kept = withinBudget(list, size, slim, budget)
    expect(kept.map((e) => e.id)).toEqual([3, 2, 1])
    expect(kept[2]).toEqual({ id: 1, dropped: true })
    expect(kept[0].out).toBeDefined()
  })

  it('leaves a list under budget alone', () => {
    const list: E[] = [{ id: 1, out: 'x' }]
    expect(withinBudget(list, size, slim, 1000)).toEqual(list)
  })
})
