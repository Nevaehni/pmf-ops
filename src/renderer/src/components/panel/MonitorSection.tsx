import { ChevronRight } from 'lucide-react'
import { useApp } from '../../store/app'
import { clsx } from '../../lib/format'

/**
 * A Monitor card that folds. Which ones are folded is remembered on this
 * device, for every server, so a section someone never reads stays out of
 * the way. `extra` sits at the right of the header (a filter, a count) and
 * only shows while the card is open.
 */
export function MonitorSection({
  id,
  title,
  extra,
  children
}: {
  id: string
  title: string
  extra?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const folded = useApp((s) => (s.settings.monitorCollapsed ?? []).includes(id))
  const setSettings = useApp((s) => s.setSettings)
  const toggle = (): void => {
    const now = useApp.getState().settings.monitorCollapsed ?? []
    setSettings({ monitorCollapsed: folded ? now.filter((x) => x !== id) : [...now, id] })
  }
  return (
    <section className={clsx('card monitor-section', folded && 'folded')}>
      <div className="monitor-section-head">
        <button className="monitor-section-toggle" aria-expanded={!folded} onClick={toggle}>
          <ChevronRight size={13} className={clsx('chev', !folded && 'open')} />
          <span className="sidebar-title">{title}</span>
        </button>
        {!folded && extra}
      </div>
      {!folded && <div className="monitor-section-body">{children}</div>}
    </section>
  )
}
