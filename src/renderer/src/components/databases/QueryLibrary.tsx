import { Fragment, useCallback, useEffect, useState } from 'react'
import { History, Search, Star, Table2, Trash2, X } from 'lucide-react'
import { clsx } from '../../lib/format'
import { useT, t as tr } from '../../lib/i18n'
import { EmptyState } from '../common/EmptyState'
import { ContextMenu, type MenuEntry } from '../connections/ContextMenu'
import { confirmAction } from '../../store/confirm'
import { useApp } from '../../store/app'
import type { QueryEntry } from '../../../../shared/queryHistory'
import type { SavedQuery } from '../../types'

/** Called after a query is recorded, so an open History panel can refresh. */
type Listener = (dbId: string) => void
const listeners = new Set<Listener>()
export function queryRecorded(dbId: string): void {
  for (const l of listeners) l(dbId)
}

const dayKey = (at: number): string => new Date(at).toDateString()
function dayLabel(at: number, now: Date = new Date()): string {
  const d = new Date(at)
  if (d.toDateString() === now.toDateString()) return tr('panel.history.today')
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return tr('panel.history.yesterday')
  return d.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' })
  })
}
const firstLine = (text: string): string => text.trim().split('\n')[0]

/**
 * Beside the Query view's editor: what was run here (History) and what was
 * kept on purpose (Saved). History is device-local and sealed (main's
 * queryHistory.ts); saved queries live on the connection record and travel
 * with it.
 */
export function QueryLibrary({
  dbId,
  saved,
  tab,
  onTab,
  onPick,
  onShowResult,
  onRename,
  onDeleteSaved,
  onClose
}: {
  dbId: string
  saved: SavedQuery[]
  tab: 'history' | 'saved'
  onTab: (tab: 'history' | 'saved') => void
  onPick: (text: string) => void
  onShowResult: (entry: QueryEntry) => void
  onRename: (id: string) => void
  onDeleteSaved: (id: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const enabled = useApp((s) => s.settings.queryHistory !== false)
  const [entries, setEntries] = useState<QueryEntry[] | null>(null)
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)

  const load = useCallback(async () => {
    setEntries((await window.pmfOps?.queryHistory?.list({ dbId, query, limit: 5000 })) ?? [])
  }, [dbId, query])

  useEffect(() => {
    if (tab !== 'history') return
    void load()
    const l: Listener = (id) => {
      if (id === dbId) void load()
    }
    listeners.add(l)
    return () => void listeners.delete(l)
  }, [tab, load, dbId])

  const clear = async (): Promise<void> => {
    const ok = await confirmAction({
      title: t('databases.library.clearTitle'),
      message: t('databases.library.clearConfirm'),
      confirmLabel: t('databases.library.clear')
    })
    if (!ok) return
    await window.pmfOps?.queryHistory?.clear(dbId)
    void load()
  }

  const shownSaved = saved.filter(
    (q) => !query || q.name.toLowerCase().includes(query.toLowerCase()) || q.text.toLowerCase().includes(query.toLowerCase())
  )

  const menuEntries: MenuEntry[] = menu
    ? [
        { label: t('databases.library.rename'), onClick: () => onRename(menu.id) },
        { label: t('common.delete'), danger: true, onClick: () => onDeleteSaved(menu.id) }
      ]
    : []

  return (
    <aside className="db-library" aria-label={t('databases.library.title')}>
      <div className="db-library-head">
        <div className="seg" role="tablist">
          <button
            role="tab"
            aria-selected={tab === 'history'}
            className={clsx('seg-btn', tab === 'history' && 'active')}
            onClick={() => onTab('history')}
          >
            <History size={12} /> {t('databases.library.history')}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'saved'}
            className={clsx('seg-btn', tab === 'saved' && 'active')}
            onClick={() => onTab('saved')}
          >
            <Star size={12} /> {t('databases.library.saved')}
            {saved.length > 0 && <span className="count">{saved.length}</span>}
          </button>
        </div>
        <span className="spacer" />
        {tab === 'history' && (
          <button
            className="icon-btn sm"
            title={t('databases.library.clearTitle')}
            aria-label={t('databases.library.clearTitle')}
            disabled={!entries?.length}
            onClick={() => void clear()}
          >
            <Trash2 size={13} />
          </button>
        )}
        <button className="icon-btn sm" title={t('common.close')} aria-label={t('common.close')} onClick={onClose}>
          <X size={13} />
        </button>
      </div>
      <div className="db-library-search">
        <Search size={13} aria-hidden />
        <input
          className="input"
          placeholder={t('databases.library.search')}
          aria-label={t('databases.library.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {tab === 'history' ? (
        entries && entries.length === 0 ? (
          <EmptyState
            compact
            title={query ? t('databases.library.noMatch') : t('databases.library.historyEmpty')}
            message={enabled ? t('databases.library.historyEmptyBody') : t('databases.library.historyOff')}
          />
        ) : (
          <ul className="db-library-list">
            {(entries ?? []).map((e, i, all) => (
              <Fragment key={e.id}>
                {(i === 0 || dayKey(all[i - 1].at) !== dayKey(e.at)) && (
                  <li className="history-day-head" role="presentation">
                    {dayLabel(e.at)}
                  </li>
                )}
                <li className={clsx('db-library-row', !e.ok && 'failed')}>
                  <button className="db-library-pick" title={e.text} onClick={() => onPick(e.text)}>
                    <code className="db-library-text">{firstLine(e.text)}</code>
                    <span className="db-library-meta">
                      {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      {e.elapsedMs != null && ` · ${t('databases.view.elapsed', { ms: e.elapsedMs })}`}
                      {e.ok && e.rowCount != null && ` · ${t('databases.library.rows', { count: e.rowCount })}`}
                      {e.database && ` · ${e.database}`}
                    </span>
                    {!e.ok && e.error && <span className="db-library-error">{firstLine(e.error)}</span>}
                  </button>
                  {e.result && (
                    <button
                      className="icon-btn sm"
                      title={t('databases.library.showResult')}
                      aria-label={t('databases.library.showResult')}
                      onClick={() => onShowResult(e)}
                    >
                      <Table2 size={13} />
                    </button>
                  )}
                </li>
              </Fragment>
            ))}
          </ul>
        )
      ) : shownSaved.length === 0 ? (
        <EmptyState
          compact
          title={query ? t('databases.library.noMatch') : t('databases.library.savedEmpty')}
          message={t('databases.library.savedEmptyBody')}
        />
      ) : (
        <ul className="db-library-list">
          {shownSaved.map((q) => (
            <li
              key={q.id}
              className="db-library-row"
              onContextMenu={(ev) => {
                ev.preventDefault()
                setMenu({ x: ev.clientX, y: ev.clientY, id: q.id })
              }}
            >
              <button className="db-library-pick" title={q.text} onClick={() => onPick(q.text)}>
                <span className="db-library-name">{q.name}</span>
                <code className="db-library-text faint">{firstLine(q.text)}</code>
              </button>
            </li>
          ))}
        </ul>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menuEntries} onClose={() => setMenu(null)} />}
    </aside>
  )
}
