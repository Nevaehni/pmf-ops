import { useEffect } from 'react'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { useApp } from '../../store/app'
import { useCodexChat } from '../../store/codexChat'
import { useCodexUsage, watchCodexUsage } from '../../store/codexUsage'
import { ringLimit, usageLevel, type ChatUsage, type ChatUsageWindow } from '../../../../shared/codexChat'

type Translate = ReturnType<typeof useT>

const when = (resetsAt: number | null, now: Date): string | null => {
  if (!resetsAt) return null
  const d = new Date(resetsAt * 1000)
  const sameDay = d.toDateString() === now.toDateString()
  return d.toLocaleString(undefined, sameDay ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

/**
 * "Codex: 5-hour window 42% used, resets 16:40. Weekly window 18% used,
 * resets Tue 09:00." Plus the plan, credits and a block, when Codex says so.
 */
export function usageText(t: Translate, usage: ChatUsage | null, now = new Date()): string {
  const l = ringLimit(usage)
  if (!l) return t('chat.ring.notRead')
  const line = (w: ChatUsageWindow | null, key: 'chat.ring.fiveHour' | 'chat.ring.weekly'): string | null => {
    if (!w) return null
    const reset = when(w.resetsAt, now)
    return reset
      ? t('chat.ring.windowResets', { window: t(key), percent: w.usedPercent, when: reset })
      : t('chat.ring.window', { window: t(key), percent: w.usedPercent })
  }
  const lines = [
    t('chat.ring.title'),
    line(l.primary, 'chat.ring.fiveHour'),
    line(l.secondary, 'chat.ring.weekly'),
    l.plan ? t('chat.usage.plan', { plan: l.plan }) : null,
    l.credits?.unlimited
      ? t('chat.usage.creditsUnlimited')
      : l.credits?.balance
        ? t('chat.usage.credits', { balance: l.credits.balance })
        : null,
    usage?.allowed === false || l.reached ? t('chat.usage.blocked') : null,
    t('chat.ring.open')
  ]
  return lines.filter(Boolean).join('\n')
}

const SIZES = { sm: 14, md: 18 } as const

/**
 * Codex's usage as a ring: the outer arc is the 5-hour window, the inner one
 * the weekly window, each filled by how much is used. In Codex's ink, amber
 * from 70% and red from 90%. Grey while the first reading is on its way, and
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
  useEffect(() => watchCodexUsage(), [])

  const limit = ringLimit(usage)
  if (!limit && !(state === 'ready' && reading)) return null

  const px = SIZES[size]
  const c = px / 2
  const stroke = size === 'sm' ? 2 : 2.5
  const outer = c - stroke / 2
  const inner = outer - stroke - 1
  const arc = (r: number, w: ChatUsageWindow | null, key: string): React.JSX.Element => {
    const len = 2 * Math.PI * r
    const used = w ? w.usedPercent : 0
    return (
      <g key={key} className={clsx('usage-ring-arc', w && `lvl-${usageLevel(used)}`)}>
        <circle className="usage-ring-track" cx={c} cy={c} r={r} strokeWidth={stroke} />
        {w && used > 0 && (
          <circle
            className="usage-ring-fill"
            cx={c}
            cy={c}
            r={r}
            strokeWidth={stroke}
            strokeDasharray={`${(len * used) / 100} ${len}`}
            transform={`rotate(-90 ${c} ${c})`}
          />
        )}
      </g>
    )
  }
  const label = usageText(t, usage)
  const worst = Math.max(limit?.primary?.usedPercent ?? 0, limit?.secondary?.usedPercent ?? 0)
  const open = (): void => {
    if (onOpen) return onOpen()
    useApp.getState().setActivity('chat')
    void useCodexChat.getState().runBuiltin('usage')
  }
  return (
    <button
      type="button"
      className={clsx('usage-ring', `usage-ring-${size}`, !limit && 'unread', className)}
      title={label}
      aria-label={label}
      onClick={open}
    >
      <svg width={px} height={px} viewBox={`0 0 ${px} ${px}`} aria-hidden role="img">
        {arc(outer, limit?.primary ?? null, 'p')}
        {arc(inner, limit?.secondary ?? null, 's')}
      </svg>
      {size === 'md' && limit && <span className="usage-ring-num">{worst}%</span>}
    </button>
  )
}
