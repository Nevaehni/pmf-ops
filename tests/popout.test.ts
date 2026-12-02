import { describe, expect, it } from 'vitest'
import { POPOUT_MIN, clampRect } from '../src/renderer/src/store/popout'

describe('a popped-out terminal stays reachable', () => {
  it('keeps its header on screen after the window shrinks', () => {
    const r = clampRect({ x: 1800, y: 1200, w: 640, h: 380 }, 1024, 700)
    expect(r.x + r.w).toBeLessThanOrEqual(1024)
    expect(r.y).toBeLessThanOrEqual(700 - 32)
  })

  it('never goes below its minimum size or off the top-left', () => {
    expect(clampRect({ x: -50, y: -10, w: 10, h: 10 }, 1280, 800)).toEqual({ x: 0, y: 0, ...{ w: POPOUT_MIN.w, h: POPOUT_MIN.h } })
  })
})
