import { useEffect, useRef, useState } from 'react'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { useApp } from '../../store/app'
import { useCodexChat } from '../../store/codexChat'
import { useCodexUsage, watchCodexUsage } from '../../store/codexUsage'
import { Popover } from '../common/Popover'
import { ringLimit, usageLevel, type ChatUsage, type ChatUsageWindow } from '../../../../shared/codexChat'

type Translate = ReturnType<typeof useT>

const when = (resetsAt: number | null, now: Date): string | null => {
  if (!resetsAt) return null
  const d = new Date(resetsAt * 1000)
  const sameDay = d.toDateString() === now.toDateString()
  return d.toLocaleString(undefined, sameDay ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

/** A window's name from its length: "5-hour", "Weekly", or as long as it is. */
function windowName(t: Translate, w: ChatUsageWindow): string {
  const m = w.windowMinutes
  if (m === 10080) return t('chat.ring.weekly')
  if (m === 300) return t('chat.ring.fiveHour')
  if (!m || m <= 0) return t('chat.usage.windowUnknown')
  if (m % 10080 === 0) return t('chat.usage.windowWeeks', { count: m / 10080 })
  if (m % 1440 === 0) return t('chat.usage.windowDays', { count: m / 1440 })
  if (m % 60 === 0) return t('chat.usage.windowHours', { count: m / 60 })
  return t('chat.usage.windowMinutes', { count: m })
}

/**
 * The windows Codex reported, shortest first: the 5-hour one above the weekly
 * one. A plan without a 5-hour limit has the weekly window alone.
 */
export function usageWindows(usage: ChatUsage | null): ChatUsageWindow[] {
  const l = ringLimit(usage)
  if (!l) return []
  return [l.primary, l.secondary]
    .filter((w): w is ChatUsageWindow => w !== null)
    .sort((a, b) => (a.windowMinutes ?? 0) - (b.windowMinutes ?? 0))
}

/** The whole reading as one sentence, for a screen reader. */
export function usageText(t: Translate, usage: ChatUsage | null, now = new Date()): string {
  const windows = usageWindows(usage)
  if (!windows.length) return t('chat.ring.notRead')
  const parts = windows.map((w) => {
    const reset = when(w.resetsAt, now)
    return reset
      ? t('chat.ring.windowResets', { window: windowName(t, w), percent: w.usedPercent, when: reset })
      : t('chat.ring.window', { window: windowName(t, w), percent: w.usedPercent })
  })
  return `${t('chat.ring.title')}: ${parts.join('. ')}`
}

const SIZES = { sm: 'sm', md: 'md' } as const

/**
 * Codex's usage as short bars stacked on top of each other, one per window
 * (5-hour above weekly), each filled by how much is used: in Codex's ink,
 * amber from 70% and red from 90%. Hover, or focus, for the details; click for
 * the full usage card in Chat. Grey while the first reading is on its way, and
 * nothing at all when Codex is not running and has never reported.
 */
export function UsageRing({
  size = 'sm',
  className,
  onOpen
}: {
  size?: keyof typeof SIZES
  className?: string
  /** Instead of opening the Chat tab's usage card. */
  onOpen?: () => void
}): React.JSX.Element | null {
  const t = useT()
  const usage = useCodexUsage((s) => s.usage)
  const state = useCodexUsage((s) => s.state)
  const reading = useCodexUsage((s) => s.reading)
  const [card, setCard] = useState<DOMRect | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => watchCodexUsage(), [])
  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
  }, [])

  const windows = usageWindows(usage)
  if (!windows.length && !(state === 'ready' && reading)) return null

  const worst = windows.reduce((m, w) => Math.max(m, w.usedPercent), 0)
  const open = (): void => {
    setCard(null)
    if (onOpen) return onOpen()
    useApp.getState().setActivity('chat')
    void useCodexChat.getState().runBuiltin('usage')
  }
  const show = (el: HTMLElement): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => setCard(el.getBoundingClientRect()), 250)
  }
  const hide = (): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    setCard(null)
  }
  return (
    <>
      <button
        type="button"
        className={clsx('usage-meter', `usage-meter-${size}`, !windows.length && 'unread', className)}
        aria-label={usageText(t, usage)}
        onClick={open}
        onMouseEnter={(e) => show(e.currentTarget)}
        onMouseLeave={hide}
        onFocus={(e) => setCard(e.currentTarget.getBoundingClientRect())}
        onBlur={hide}
      >
        <span className="usage-meter-bars" aria-hidden>
          {(windows.length ? windows : [null]).map((w, i) => (
            <span key={i} className={clsx('usage-meter-bar', w && `lvl-${usageLevel(w.usedPercent)}`)}>
              <span style={{ width: `${w ? Math.max(w.usedPercent, w.usedPercent > 0 ? 4 : 0) : 0}%` }} />
            </span>
          ))}
        </span>
        {windows.length > 0 && <span className="usage-meter-num">{worst}%</span>}
      </button>
      <Popover anchor={card} open={card !== null} onClose={hide} placement="above" ariaLabel={t('chat.ring.title')}>
        <UsageCardSmall usage={usage} />
      </Popover>
    </>
  )
}

/** The hover card: each window as a labelled bar, when it resets, and the plan. */
function UsageCardSmall({ usage }: { usage: ChatUsage | null }): React.JSX.Element {
  const t = useT()
  const now = new Date()
  const windows = usageWindows(usage)
  const l = ringLimit(usage)
  const blocked = usage?.allowed === false || Boolean(l?.reached)
  return (
    <div className="usage-card">
      <div className="usage-card-head">
        <span>{t('chat.ring.title')}</span>
        {l?.plan && <span className="usage-card-plan">{t('chat.usage.plan', { plan: l.plan })}</span>}
      </div>
      {!windows.length && <div className="usage-card-note">{t('chat.ring.notRead')}</div>}
      {windows.map((w, i) => {
        const reset = when(w.resetsAt, now)
        return (
          <div key={i} className="usage-card-row">
            <div className="usage-card-line">
              <span>{windowName(t, w)}</span>
              <span className={clsx('usage-card-pct', `lvl-${usageLevel(w.usedPercent)}`)}>
                {t('chat.usage.used', { percent: w.usedPercent })}
              </span>
            </div>
            <span className={clsx('usage-card-bar', `lvl-${usageLevel(w.usedPercent)}`)}>
              <span style={{ width: `${w.usedPercent}%` }} />
            </span>
            {reset && <div className="usage-card-reset">{t('chat.ring.resets', { when: reset })}</div>}
          </div>
        )
      })}
      {l?.credits?.unlimited ? (
        <div className="usage-card-note">{t('chat.usage.creditsUnlimited')}</div>
      ) : l?.credits?.balance ? (
        <div className="usage-card-note">{t('chat.usage.credits', { balance: l.credits.balance })}</div>
      ) : null}
      {blocked && <div className="usage-card-note danger">{t('chat.usage.blocked')}</div>}
      <div className="usage-card-foot">{t('chat.ring.open')}</div>
    </div>
  )
}
