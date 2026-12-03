import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownUp, ChevronDown, Import, MoreHorizontal, Plus, X } from 'lucide-react'
import type { Id, Item } from '../../../../shared/apiModel'
import { useApi } from '../../store/api'
import { useApp } from '../../store/app'
import { useHttp } from '../../store/http'
import { toast } from '../../store/toast'
import { ContextMenu, type MenuEntry } from '../connections/ContextMenu'
import { Tabs } from '../common/Tabs'
import { CollectionTree, methodsIn, type TreeSort, type TreeView } from './sidebar/CollectionTree'
import { readDroppedFile, setPendingImport } from './dialogs/ImportDialog'
import { HistoryList } from './sidebar/HistoryList'
import { recoverOldData } from './paletteCommands'
import { useT } from '../../lib/i18n'
import './nav.css'

/**
 * Opens the import dialog, which the workbench hosts. With a collection id it
 * is a re-import into that collection.
 */
export function requestImport(collectionId?: Id): void {
  useHttp.getState().openImport(collectionId)
}

const SORT_KEY = 'pmf-ops.http.treeSort'
const SORTS: TreeSort[] = ['manual', 'name', 'method', 'recent']
const SORT_LABEL = {
  manual: 'http.sidebar.sort.manual',
  name: 'http.sidebar.sort.name',
  method: 'http.sidebar.sort.method',
  recent: 'http.sidebar.sort.recent'
} as const

function storedSort(): TreeSort {
  try {
    const v = localStorage.getItem(SORT_KEY) as TreeSort | null
    return v && SORTS.includes(v) ? v : 'manual'
  } catch {
    return 'manual'
  }
}

/** When each saved request in this workspace was last sent, from history. */
function useLastSent(on: boolean, ws: Id): ReadonlyMap<Id, number> | undefined {
  const [map, setMap] = useState<ReadonlyMap<Id, number>>()
  // Re-read after a send: a response landing is the signal, and history is
  // written as it lands, so the read waits a moment for it.
  const responses = useHttp((s) => s.responses)
  useEffect(() => {
    if (!on) return
    let live = true
    const timer = setTimeout(() => {
      void window.pmfOps.httpHistory
        .list({ limit: 500, workspaceId: ws })
        .then((entries) => {
          if (!live) return
          const m = new Map<Id, number>()
          for (const e of entries) if (e.requestRef) m.set(e.requestRef.requestId, Math.max(m.get(e.requestRef.requestId) ?? 0, e.at))
          setMap(m)
        })
        .catch(() => {})
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [on, ws, responses])
  return on ? map : undefined
}

/**
 * The HTTP client's half of the PMF Ops sidebar: New and Import, the
 * Collections / History switch, a filter with sort and method options, and
 * the list below it. An export dropped anywhere on it opens Import with it.
 */
export function HttpSidebar(): React.JSX.Element {
  const sidebarTab = useHttp((s) => s.sidebarTab)
  const ws = useApp((s) => s.activeWorkspaceId)
  const [query, setQuery] = useState('')
  const [sort, setSortState] = useState<TreeSort>(storedSort)
  const [methods, setMethods] = useState<ReadonlySet<string>>(new Set())
  const [viewMenu, setViewMenu] = useState<DOMRect | null>(null)
  const [fileOver, setFileOver] = useState(false)
  const lastUsed = useLastSent(sort === 'recent', ws)
  const all = useApi((s) => s.collections)
  const collections = useMemo(() => all.filter((c) => c.workspaceId === ws), [all, ws])
  const present = useMemo(() => methodsIn(collections), [collections])
  const view = useMemo<TreeView>(() => ({ sort, methods, lastUsed }), [sort, methods, lastUsed])
  const [renaming, setRenaming] = useState<Id | null>(null)
  const [menu, setMenu] = useState<DOMRect | null>(null)
  const [more, setMore] = useState<DOMRect | null>(null)
  const hasLegacy = useApi((s) => s.hasLegacy())
  const undo = useRef<(() => void)[]>([])
  const t = useT()

  const newCollection = (): void => {
    const id = useApi.getState().createCollection(t('http.sidebar.newCollectionName'))
    useHttp.getState().setExpanded(id, true)
    useHttp.getState().setSidebarTab('collections')
    setRenaming(id)
  }
  const setSort = (next: TreeSort): void => {
    setSortState(next)
    try {
      localStorage.setItem(SORT_KEY, next)
    } catch {
      // A remembered sort is a convenience.
    }
  }
  const toggleMethod = (m: string): void =>
    setMethods((prev) => {
      const next = new Set(prev)
      if (!next.delete(m)) next.add(m)
      return next
    })
  const setAllExpanded = (open: boolean): void => {
    const ids: Id[] = []
    const walk = (items: Item[]): void =>
      items.forEach((i) => {
        if (i.kind === 'folder') {
          ids.push(i.id)
          walk(i.items)
        }
      })
    collections.forEach((c) => {
      ids.push(c.id)
      walk(c.items)
    })
    for (const id of ids) useHttp.getState().setExpanded(id, open)
  }
  const viewEntries: MenuEntry[] = [
    ...SORTS.map((s, i) => ({
      label: t(SORT_LABEL[s]),
      radio: 'hc-tree-sort',
      checked: sort === s,
      onClick: () => setSort(s),
      ...(i === 0 ? { section: t('http.sidebar.sortBy') } : {})
    })),
    ...(present.length > 1
      ? [
          { separator: true, label: '' },
          ...present.map((m, i) => ({
            label: m === 'OTHER' ? t('http.sidebar.otherMethods') : m,
            checked: methods.has(m),
            onClick: () => toggleMethod(m),
            ...(i === 0 ? { section: t('http.sidebar.showOnly') } : {})
          }))
        ]
      : []),
    { separator: true, label: '' },
    { label: t('http.sidebar.expandAll'), onClick: () => setAllExpanded(true) },
    { label: t('http.sidebar.collapseAll'), onClick: () => setAllExpanded(false) }
  ]
  // A filter for a method that is no longer in use would hide everything for no visible reason.
  const activeMethods = [...methods].filter((m) => present.includes(m))

  const isFileDrag = (e: React.DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  const onFileDrop = async (e: React.DragEvent): Promise<void> => {
    if (!isFileDrag(e)) return
    e.preventDefault()
    setFileOver(false)
    const file = e.dataTransfer.files?.[0]
    if (!file) return
    const read = await readDroppedFile(file)
    if ('error' in read) return toast(t('http.import.fileTooLarge'), 'error')
    setPendingImport({ text: read })
    requestImport()
  }

  const entries: MenuEntry[] = [
    { label: t('http.sidebar.newCollection'), onClick: newCollection },
    { separator: true, label: '' },
    { label: t('http.sidebar.newHttpRequest'), onClick: () => useHttp.getState().openScratch('http') },
    { label: t('http.sidebar.newWebSocket'), onClick: () => useHttp.getState().openScratch('ws') },
    { label: t('http.sidebar.newGraphQlRequest'), onClick: () => useHttp.getState().openScratch('graphql') }
  ]

  return (
    <div
      className={`hc-sidebar${fileOver ? ' is-file-over' : ''}`}
      onDragOver={(e) => {
        if (!isFileDrag(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setFileOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileOver(false)
      }}
      onDrop={(e) => void onFileDrop(e)}
    >
      {fileOver && (
        <div className="hc-sidebar-dropnote" aria-hidden="true">
          <Import size={16} /> {t('http.sidebar.dropToImport')}
        </div>
      )}
      <div className="hc-sidebar-head">
        <div className="hc-sidebar-actions">
          <button
            type="button"
            className="btn sm"
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}
          >
            <Plus size={13} aria-hidden="true" /> {t('http.sidebar.new')} <ChevronDown size={12} aria-hidden="true" />
          </button>
          <button type="button" className="btn sm" aria-label={t('http.sidebar.import')} title={t('http.sidebar.importTitle')} onClick={() => requestImport()}>
            <Import size={13} aria-hidden="true" />
            <span className="hc-import-text">{t('http.sidebar.import')}</span>
          </button>
          {hasLegacy && (
            <button
              type="button"
              className="hc-icon-btn"
              aria-label={t('http.sidebar.more')}
              title={t('http.sidebar.more')}
              aria-haspopup="menu"
              onClick={(e) => setMore(e.currentTarget.getBoundingClientRect())}
            >
              <MoreHorizontal size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <Tabs
        ariaLabel={t('http.sidebar.viewLabel')}
        idPrefix="hc-sidebar"
        tabs={[
          { id: 'collections', label: t('http.sidebar.collections') },
          { id: 'history', label: t('http.sidebar.history') }
        ]}
        active={sidebarTab}
        onChange={(id) => useHttp.getState().setSidebarTab(id as 'collections' | 'history')}
      />
      <div className="hc-sidebar-filterrow">
        <input
          className="hc-input hc-sidebar-filter"
          type="search"
          aria-label={sidebarTab === 'history' ? t('http.sidebar.filterHistory') : t('http.sidebar.filterCollections')}
          placeholder={sidebarTab === 'history' ? t('http.sidebar.filter') : t('http.sidebar.filterTree')}
          title={sidebarTab === 'history' ? undefined : t('http.sidebar.filterTreeHint')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {sidebarTab === 'collections' && (
          <button
            type="button"
            className={`hc-icon-btn hc-sidebar-view${sort !== 'manual' || activeMethods.length ? ' is-active' : ''}`}
            aria-label={t('http.sidebar.viewOptions')}
            title={t('http.sidebar.viewOptions')}
            aria-haspopup="menu"
            aria-expanded={viewMenu !== null}
            onClick={(e) => setViewMenu(e.currentTarget.getBoundingClientRect())}
          >
            <ArrowDownUp size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {sidebarTab === 'collections' && activeMethods.length > 0 && (
        <div className="hc-sidebar-chips" aria-label={t('http.sidebar.showOnly')}>
          {activeMethods.map((m) => (
            <button
              key={m}
              type="button"
              className="hc-sidebar-chip"
              aria-label={t('http.sidebar.removeMethod', { method: m === 'OTHER' ? t('http.sidebar.otherMethods') : m })}
              onClick={() => toggleMethod(m)}
            >
              {m === 'OTHER' ? t('http.sidebar.otherMethods') : m} <X size={11} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      <div className="hc-sidebar-body" data-hc-region="tree" role="tabpanel" id="hc-sidebar-panel" aria-labelledby={`hc-sidebar-tab-${sidebarTab}`}>
        {sidebarTab === 'history' ? (
          <HistoryList query={query} />
        ) : (
          <CollectionTree
            query={query}
            view={view}
            renaming={renaming}
            setRenaming={setRenaming}
            undo={undo}
            onNewCollection={newCollection}
            onImport={requestImport}
          />
        )}
      </div>
      {more && (
        <ContextMenu
          x={more.left}
          y={more.bottom}
          anchor={more}
          entries={[{ label: t('http.sidebar.recoverOldData'), onClick: recoverOldData }]}
          onClose={() => setMore(null)}
        />
      )}
      {viewMenu && (
        <ContextMenu
          x={viewMenu.left}
          y={viewMenu.bottom}
          anchor={viewMenu}
          ariaLabel={t('http.sidebar.viewOptions')}
          entries={viewEntries}
          onClose={() => setViewMenu(null)}
        />
      )}
      {menu && <ContextMenu x={menu.left} y={menu.bottom} anchor={menu} entries={entries} onClose={() => setMenu(null)} />}
    </div>
  )
}
