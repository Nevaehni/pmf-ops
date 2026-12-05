import { useEffect, useRef, useState } from 'react'
import {
  ChevronRight,
  Database,
  Folder as FolderIcon,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Network,
  Pencil,
  Trash2,
  Plug,
  X
} from 'lucide-react'
import { useApp, useWorkspaceDatabases, useWorkspaceFolders } from '../../store/app'
import { clsx } from '../../lib/format'
import { formatDbAddress } from '../../../../shared/dbAddress'
import { toast } from '../../store/toast'
import { ContextMenu, MenuEntry } from '../connections/ContextMenu'
import { openDatabaseEditor } from '../../store/dbEditor'
import type { DatabaseConn, DbKind, Folder } from '../../types'
import { EmptyState } from '../common/EmptyState'
import { useT } from '../../lib/i18n'
import { setCountDragImage, useMultiSelect } from '../../lib/multiSelect'
import { confirmAction } from '../../store/confirm'
import { deleteDatabasesConfirmed } from '../../lib/databaseActions'
import { MoveToFolderDialog, SelectionBar } from '../common/MoveToFolderDialog'

// A tooltip is a display surface like any other. `d.host` may be a whole
// connection string on a record saved before the parser was fixed, so it goes
// through formatDbAddress rather than being interpolated raw — see
// shared/dbAddress.ts. Username is empty in connection-string mode, so it is
// only prefixed when there actually is one.
function dbTooltip(d: { username?: string; host: string; port: number }): string {
  const addr = formatDbAddress(d.host, d.port)
  return d.username ? `${d.username}@${addr}` : addr
}

// Through tokens, not literals. DatabaseView renders the engine NAME in this
// colour, so these are text colours and inherit the 4.5:1 obligation — which a
// single hard-coded set could not meet in both themes. See tokens.css.
export const KIND_COLOR: Record<DbKind, string> = {
  postgres: 'var(--db-postgres)',
  mysql: 'var(--db-mysql)',
  mssql: 'var(--db-mssql)',
  mongodb: 'var(--db-mongodb)',
  redis: 'var(--db-redis)',
  clickhouse: 'var(--db-clickhouse)'
}
export const KIND_SHORT: Record<DbKind, string> = {
  postgres: 'PG',
  mysql: 'SQL',
  mssql: 'MS',
  mongodb: 'MDB',
  redis: 'RDS',
  clickhouse: 'CH'
}

export function DatabaseSidebar(): React.JSX.Element {
  const t = useT()
  const databases = useWorkspaceDatabases()
  const folders = useWorkspaceFolders('database')
  const activeId = useApp((s) => s.activeDatabaseId)
  const openDatabase = useApp((s) => s.openDatabase)
  const closeDatabase = useApp((s) => s.closeDatabase)
  const openIds = useApp((s) => s.openDatabaseIds)
  const servers = useApp((s) => s.servers)
  const addFolder = useApp((s) => s.addFolder)
  const renameFolder = useApp((s) => s.renameFolder)
  const deleteFolder = useApp((s) => s.deleteFolder)
  const moveDatabaseToFolder = useApp((s) => s.moveDatabaseToFolder)

  const [ctx, setCtx] = useState<{ x: number; y: number; id: string; name: string; bulk?: boolean } | null>(null)
  const [folderCtx, setFolderCtx] = useState<{ x: number; y: number; id: string } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  // The connections being dragged: the selection when the drag starts on a
  // selected row, otherwise that row.
  const [dragIds, setDragIds] = useState<string[]>([])
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [movePicker, setMovePicker] = useState<DatabaseConn[] | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const sel = useMultiSelect(listRef)
  const { set: setSelection, selected: selectedIds } = sel
  // A connection deleted or moved to another workspace leaves the selection.
  useEffect(() => {
    const known = new Set(databases.map((d) => d.id))
    if ([...selectedIds].some((id) => !known.has(id))) setSelection([...selectedIds].filter((id) => known.has(id)))
  }, [databases, selectedIds, setSelection])
  const selectedDbs = (): DatabaseConn[] =>
    sel
      .ordered()
      .map((id) => databases.find((d) => d.id === id))
      .filter((d): d is DatabaseConn => d !== undefined)

  const dbsIn = (folderId: string | null): DatabaseConn[] =>
    databases.filter((d) => (d.folderId ?? null) === folderId)

  const childrenOf = (parentId: string | null): Folder[] =>
    folders.filter((f) => f.parentId === parentId)

  // Total databases inside a folder and everything below it.
  const countDeep = (folderId: string): number =>
    dbsIn(folderId).length + childrenOf(folderId).reduce((n, c) => n + countDeep(c.id), 0)

  const moveTo = (ids: string[], folderId: string | null, label: string): void => {
    for (const id of ids) moveDatabaseToFolder(id, folderId)
    toast(ids.length > 1 ? t('databases.bulk.movedTo', { count: ids.length, label }) : t('databases.sidebar.movedTo', { label }))
  }

  const drop = (folderId: string | null, label: string): void => {
    if (dragIds.length) moveTo(dragIds, folderId, label)
    setDropTarget(null)
    setDragIds([])
  }

  /**
   * The menu for several connections: what means the same for each. Editing a
   * connection is about one, and stays on the single-row menu.
   */
  const bulkEntries = (): MenuEntry[] => {
    const list = selectedDbs()
    const open = list.filter((d) => openIds.includes(d.id))
    return [
      {
        label: t('databases.bulk.open', { count: list.length }),
        icon: <Plug size={14} />,
        section: t('databases.bulk.selected', { count: list.length }),
        onClick: () => list.forEach((d) => openDatabase(d.id))
      },
      {
        label: t('databases.bulk.close', { count: open.length }),
        icon: <X size={14} />,
        disabled: open.length === 0,
        onClick: () => open.forEach((d) => closeDatabase(d.id))
      },
      { separator: true, label: '' },
      { label: t('databases.bulk.moveTo'), icon: <FolderInput size={14} />, onClick: () => setMovePicker(list) },
      { separator: true, label: '' },
      {
        label: t('databases.bulk.delete', { count: list.length }),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: () => void deleteDatabasesConfirmed(list).then((done) => done && sel.clear())
      },
      { label: t('connections.bulk.clear'), icon: <X size={14} />, onClick: () => sel.clear() }
    ]
  }

  const folderMenu = (id: string, name: string): MenuEntry[] => [
    { label: t('databases.sidebar.rename'), icon: <Pencil size={14} />, onClick: () => setRenaming(id) },
    {
      label: t('databases.sidebar.newSubfolder'),
      icon: <FolderPlus size={14} />,
      onClick: () => setRenaming(addFolder(t('databases.sidebar.newFolder'), id, 'database'))
    },
    { separator: true, label: '' },
    {
      label: t('databases.sidebar.deleteFolder', { name }),
      icon: <Trash2 size={14} />,
      danger: true,
      onClick: () =>
        void confirmAction({
          title: t('connections.tree.deleteFolderTitle', { name }),
          message: t('databases.sidebar.deleteFolderBody'),
          confirmLabel: t('common.delete')
        }).then((ok) => {
          if (ok) deleteFolder(id)
        })
    }
  ]

  const dbRow = (d: DatabaseConn): React.JSX.Element => {
    const selected = sel.selected.has(d.id)
    // The server it is reached through, so a route nobody can see on the
    // SSH Tunnels page is visible where the connection is.
    const via = d.sshServerId ? servers.find((x) => x.id === d.sshServerId) : undefined
    return (
      <div
        key={d.id}
        data-select-id={d.id}
        className={clsx('tree-row', activeId === d.id && 'active', selected && 'selected')}
        aria-selected={selected}
        draggable
        onDragStart={(e) => {
          const ids = selected && sel.selected.size > 1 ? sel.ordered() : [d.id]
          setDragIds(ids)
          e.dataTransfer.effectAllowed = 'move'
          if (ids.length > 1) setCountDragImage(e, t('databases.bulk.dragging', { count: ids.length }))
        }}
        onDragEnd={() => setDragIds([])}
        onMouseDown={(e) => {
          if (e.shiftKey) e.preventDefault()
        }}
        onClick={(e) => {
          if (sel.click(d.id, e)) return
          openDatabase(d.id)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          const bulk = selected && sel.selected.size > 1
          if (!bulk) sel.clear()
          setCtx({ x: e.clientX, y: e.clientY, id: d.id, name: d.name, bulk })
        }}
        title={via ? `${dbTooltip(d)}\n${t('databases.sidebar.viaServer', { name: via.name })}` : dbTooltip(d)}
      >
        <span
          className="mono"
          style={{ fontSize: 'var(--fs-xs)', fontWeight: 700, color: KIND_COLOR[d.kind], width: 26, flex: 'none' }}
        >
          {KIND_SHORT[d.kind]}
        </span>
        <span className="label">{d.name}</span>
        {d.sshServerId && (
          <Network
            size={12}
            className="faint"
            aria-label={t('databases.sidebar.viaServer', { name: via?.name ?? t('databases.sidebar.missingServer') })}
          />
        )}
      </div>
    )
  }

  const folderLabel = (f: Folder): React.JSX.Element =>
    renaming === f.id ? (
      <input
        className="input"
        autoFocus
        style={{ height: 22, padding: '0 6px', flex: 1 }}
        defaultValue={f.name}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            renameFolder(f.id, (e.target as HTMLInputElement).value.trim() || f.name)
            setRenaming(null)
          }
          if (e.key === 'Escape') setRenaming(null)
        }}
        onBlur={(e) => {
          renameFolder(f.id, e.target.value.trim() || f.name)
          setRenaming(null)
        }}
      />
    ) : (
      <span className="label">{f.name}</span>
    )

  // Rendered recursively so folders can nest arbitrarily deep.
  const folderNode = (f: Folder): React.JSX.Element => {
    const open = !collapsed[f.id]
    return (
      <div key={f.id}>
        <div
          className={clsx('tree-row', dropTarget === f.id && 'dragover')}
          onClick={() => renaming !== f.id && setCollapsed((c) => ({ ...c, [f.id]: !c[f.id] }))}
          onDoubleClick={() => setRenaming(f.id)}
          onContextMenu={(e) => {
            e.preventDefault()
            setFolderCtx({ x: e.clientX, y: e.clientY, id: f.id })
          }}
          onDragOver={(e) => {
            if (dragIds.length) {
              e.preventDefault()
              setDropTarget(f.id)
            }
          }}
          onDragLeave={() => setDropTarget(null)}
          onDrop={() => drop(f.id, f.name)}
        >
          <ChevronRight size={14} className={clsx('chev', open && 'open')} />
          {open ? (
            <FolderOpen size={15} className="folder-icon" />
          ) : (
            <FolderIcon size={15} className="folder-icon" />
          )}
          {folderLabel(f)}
          <span className="spacer" />
          <span className="faint" style={{ fontSize: 11 }}>
            {countDeep(f.id)}
          </span>
        </div>
        {open && (
          <div className="tree-children">
            {childrenOf(f.id).map(folderNode)}
            {dbsIn(f.id).map(dbRow)}
          </div>
        )}
      </div>
    )
  }

  const rootDbs = dbsIn(null)

  return (
    <div
      className="tree-section"
      ref={listRef}
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).tagName === 'INPUT') return
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
          e.preventDefault()
          sel.selectAll()
        } else if (e.key === 'Escape' && sel.selected.size) {
          e.preventDefault()
          sel.clear()
        } else if (e.key === 'Delete' && sel.selected.size) {
          e.preventDefault()
          void deleteDatabasesConfirmed(selectedDbs()).then((done) => done && sel.clear())
        }
      }}
    >
      <div
        className={clsx('tree-section-label', dropTarget === '__root__' && 'dragover')}
        onDragOver={(e) => {
          if (dragIds.length) {
            e.preventDefault()
            setDropTarget('__root__')
          }
        }}
        onDragLeave={() => setDropTarget(null)}
        onDrop={() => drop(null, t('databases.sidebar.title'))}
      >
        <Database size={11} /> {t('databases.sidebar.title')} <span className="count">{databases.length}</span>
        <button
          className="icon-btn xs"
          title={t('databases.sidebar.newFolder')}
          onClick={(e) => {
            e.stopPropagation()
            setRenaming(addFolder(t('databases.sidebar.newFolder'), null, 'database'))
          }}
        >
          <FolderPlus size={13} />
        </button>
      </div>

      {childrenOf(null).map(folderNode)}
      {rootDbs.map(dbRow)}

      {databases.length === 0 && folders.length === 0 && (
        // Adding and importing are the + and the import button above: one
        // place for each, the same as when the list is not empty.
        <EmptyState compact title={t('databases.sidebar.emptyTitle')} message={t('databases.sidebar.emptyMessage')} />
      )}

      <SelectionBar
        count={sel.selected.size}
        onActions={(r) => {
          const first = selectedDbs()[0]
          if (first) setCtx({ x: r.left, y: r.top, id: first.id, name: first.name, bulk: true })
        }}
        onClear={sel.clear}
      />
      {movePicker && (
        <MoveToFolderDialog
          count={movePicker.length}
          folders={folders}
          onClose={() => setMovePicker(null)}
          onMove={(f) => {
            moveTo(
              movePicker.map((d) => d.id),
              f?.id ?? null,
              f?.name ?? t('databases.sidebar.title')
            )
            setMovePicker(null)
            sel.clear()
          }}
        />
      )}

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          entries={ctx.bulk ? bulkEntries() : [
            { label: t('common.open'), icon: <Plug size={14} />, onClick: () => openDatabase(ctx.id) },
            {
              label: t('databases.editConnection'),
              icon: <Pencil size={14} />,
              onClick: () => openDatabaseEditor(ctx.id)
            },
            { separator: true, label: '' },
            {
              label: t('common.delete'),
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: () => void deleteDatabasesConfirmed([{ id: ctx.id, name: ctx.name }])
            }
          ]}
        />
      )}
      {folderCtx && (
        <ContextMenu
          x={folderCtx.x}
          y={folderCtx.y}
          entries={folderMenu(folderCtx.id, folders.find((f) => f.id === folderCtx.id)?.name ?? '')}
          onClose={() => setFolderCtx(null)}
        />
      )}
    </div>
  )
}
