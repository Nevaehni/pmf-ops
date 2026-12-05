// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { UsageRing } from '../src/renderer/src/components/chat/UsageRing'
import { resetCodexUsageForTests } from '../src/renderer/src/store/codexUsage'
import { scheduleCodexWarmup } from '../src/renderer/src/lib/codexWarmup'
import { useApp } from '../src/renderer/src/store/app'
import { useCodexChat } from '../src/renderer/src/store/codexChat'
import { readUsage, ringLimit, usageLevel, type ChatEvent, type ChatStatus, type ChatUsage } from '../src/shared/codexChat'

// Codex's usage, in the status bar, the Chat tab and the command helper: only
// what Codex reported, and nothing at all when it has reported nothing.

const listeners = new Set<(e: ChatEvent) => void>()
const emit = (e: ChatEvent): void => {
  for (const l of [...listeners]) l(e)
}

const reading = (primary: number, secondary: number): ChatUsage =>
  readUsage({
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: primary, windowDurationMins: 300, resetsAt: 1_900_000_000 },
      secondary: { usedPercent: secondary, windowDurationMins: 10080, resetsAt: 1_900_300_000 },
      planType: 'plus'
    }
  })

function bridge(status: ChatStatus, usage: ChatUsage | null, extra: Record<string, unknown> = {}): void {
  stubBridge({
    codexChat: {
      status: async () => ({ status, mode: 'ask' }),
      usage: async () => usage,
      onEvent: (fn: (e: ChatEvent) => void) => {
        listeners.add(fn)
        return () => void listeners.delete(fn)
      },
      ...extra
    }
  } as never)
}

beforeEach(() => {
  listeners.clear()
  resetCodexUsageForTests()
})
afterEach(() => cleanup())

describe('which limit the ring shows, and in what colour', () => {
  it('prefers the codex limit, and turns amber at 70% and red at 90%', () => {
    const u: ChatUsage = {
      allowed: true,
      limits: [
        { ...ringLimit(reading(1, 1))!, id: 'other' },
        { ...ringLimit(reading(42, 18))!, id: 'codex' }
      ]
    }
    expect(ringLimit(u)?.primary?.usedPercent).toBe(42)
    expect(ringLimit(null)).toBeNull()
    expect([usageLevel(69), usageLevel(70), usageLevel(89), usageLevel(90)]).toEqual(['ok', 'warn', 'warn', 'danger'])
  })
})

describe('the usage bars', () => {
  it('shows nothing while Codex is not running and has never reported', async () => {
    bridge({ state: 'stopped' }, null)
    const { container } = render(<UsageRing />)
    await act(async () => {})
    expect(container.querySelector('.usage-meter')).toBeNull()
  })

  it('shows the 5-hour bar above the weekly one, a card on hover, and follows a new reading', async () => {
    bridge({ state: 'ready', sessionId: 's' }, reading(42, 18))
    render(<UsageRing />)
    const meter = await screen.findByRole('button', { name: /Codex usage/ })
    expect(meter.getAttribute('aria-label')).toMatch(/5-hour: 42% used, resets .*Weekly: 18% used, resets/)
    const bars = meter.querySelectorAll<HTMLElement>('.usage-meter-bar > span')
    expect([...bars].map((b) => b.style.width)).toEqual(['42%', '18%'])
    expect(meter.textContent).toBe('42%')
    expect(meter.querySelector('.lvl-warn, .lvl-danger')).toBeNull()

    act(() => meter.focus())
    const card = await screen.findByRole('dialog', { name: 'Codex usage' })
    expect(card.textContent).toMatch(/plus plan/)
    expect(card.textContent).toMatch(/5-hour42% used/)
    expect(card.textContent).toMatch(/Weekly18% used/)
    act(() => meter.blur())
    expect(screen.queryByRole('dialog', { name: 'Codex usage' })).toBeNull()

    act(() => emit({ kind: 'usage', usage: reading(93, 71) }))
    expect(meter.textContent).toBe('93%')
    expect(meter.querySelector('.lvl-danger')).not.toBeNull()
    expect(meter.querySelector('.lvl-warn')).not.toBeNull()
  })

  it('has one bar for a plan with a weekly limit only', async () => {
    const weekly = readUsage({
      rateLimits: { limitId: 'codex', primary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: 1_900_000_000 }, secondary: null }
    })
    bridge({ state: 'ready', sessionId: 's' }, weekly)
    render(<UsageRing />)
    const meter = await screen.findByRole('button', { name: /Codex usage/ })
    expect(meter.querySelectorAll('.usage-meter-bar')).toHaveLength(1)
    expect(meter.getAttribute('aria-label')).toMatch(/Weekly: 30% used/)
    expect(meter.getAttribute('aria-label')).not.toMatch(/5-hour/)
  })

  it('is grey while the first reading is on its way, and gone if none comes', async () => {
    let answer: (u: ChatUsage | null) => void = () => {}
    bridge({ state: 'ready', sessionId: 's' }, null, {
      usage: () => new Promise<ChatUsage | null>((r) => (answer = r))
    })
    const { container } = render(<UsageRing />)
    await act(async () => {})
    expect(container.querySelector('.usage-meter.unread')).not.toBeNull()
    expect(container.querySelector('.usage-meter-num')).toBeNull()
    await act(async () => answer(null))
    expect(container.querySelector('.usage-meter')).toBeNull()
  })
})

describe('starting Codex in the background', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const run = async (canWarm: boolean, setting?: boolean): Promise<ReturnType<typeof vi.fn>> => {
    const init = vi.fn(async () => {})
    useCodexChat.setState({ init } as never)
    useApp.setState((s) => ({ settings: { ...s.settings, codexWarmup: setting } }))
    const canWarmUp = vi.fn(async () => canWarm)
    bridge({ state: 'stopped' }, null, { canWarmUp })
    const stop = scheduleCodexWarmup(5000)
    await vi.advanceTimersByTimeAsync(4999)
    expect(canWarmUp).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    stop()
    return init
  }

  it('starts the Chat five seconds after launch when main says it would help', async () => {
    expect(await run(true)).toHaveBeenCalledTimes(1)
  })

  it('does not when Codex is missing, the MCP server is off, or it is already running', async () => {
    expect(await run(false)).not.toHaveBeenCalled()
  })

  it('does not when the setting is off', async () => {
    expect(await run(true, false)).not.toHaveBeenCalled()
  })
})
