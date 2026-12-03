import { Search } from 'lucide-react'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import type { StatusFilter, StatusSummary } from '../../lib/containers'
import './containers.css'

/**
 * The bar above a container or pod list, the same in both modes.
 *
 * It answers "is everything all right" before a single row is read: how many
 * are healthy, how many need a look, and one click to show only those. The
 * search beside it is always there, not only past some row count, because
 * typing a name is how most people look for a container whatever the list's
 * length.
 *
 * Healthy is counted only when the list has some: "0 healthy" over an empty
 * list reads as an alarm about nothing.
 */
export function ListBar({
  summary,
  filter,
  onFilter,
  query,
  onQuery,
  shown,
  placeholder,
  children
}: {
  summary: StatusSummary
  filter: StatusFilter
  onFilter: (f: StatusFilter) => void
  query: string
  onQuery: (q: string) => void
  /** Rows left on screen after the filter and the search. */
  shown: number
  placeholder: string
  /** Extra controls at the right-hand end, such as live stats. */
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useT()
  const narrowed = shown !== summary.total
  return (
    <div className="ct-listbar">
      <div className="segment ct-filter" role="radiogroup" aria-label={t('containers.list.filterLabel')}>
        <button
          role="radio"
          aria-checked={filter === 'all'}
          className={clsx('seg-btn', filter === 'all' && 'active')}
          onClick={() => onFilter('all')}
        >
          {t('containers.list.all')} <span className="count">{summary.total}</span>
        </button>
        <button
          role="radio"
          aria-checked={filter === 'attention'}
          className={clsx('seg-btn', filter === 'attention' && 'active')}
          onClick={() => onFilter('attention')}
        >
          <span className={clsx('ct-dot', summary.attention > 0 ? 'danger' : 'ok')} aria-hidden />
          {t('containers.list.attention')} <span className="count">{summary.attention}</span>
        </button>
      </div>
      {summary.total > 0 && (
        <span className="ct-health ui-note">
          <span className="ct-dot ok" aria-hidden />
          {t('containers.list.healthy', { count: summary.ok })}
          {summary.idle > 0 && <> · {t('containers.list.stopped', { count: summary.idle })}</>}
          {narrowed && <> · {t('containers.list.shown', { count: shown })}</>}
        </span>
      )}
      <span className="spacer" />
      {children}
      <label className="ct-search">
        <Search size={13} aria-hidden />
        <input
          className="input"
          type="search"
          placeholder={placeholder}
          aria-label={placeholder}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </label>
    </div>
  )
}
