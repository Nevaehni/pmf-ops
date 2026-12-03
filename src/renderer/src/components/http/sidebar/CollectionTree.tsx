import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { ChevronDown, ChevronRight, Folder, MoreHorizontal, Package } from 'lucide-react'
import {
  newId,
  type ApiCollectionV2,
  type ApiRequest,
  type Id,
  type Item,
  type RequestKind
} from '../../../../../shared/apiModel'
import { useApi } from '../../../store/api'
import { useApp } from '../../../store/app'
import { useHttp } from '../../../store/http'
import { toast } from '../../../store/toast'
import { isMac } from '../../../lib/shortcuts'
import { ContextMenu, type MenuEntry } from '../../connections/ContextMenu'
import { EmptyState } from '../../common/EmptyState'
import { DeleteCollectionDialog } from '../dialogs/DeleteCollectionDialog'
import { MoveToDialog, repointTabs, requestIdsIn } from '../dialogs/MoveToDialog'
import { exportFileName, exportPostmanCollection } from '../../../../../shared/exportCollections'
import { t as tr, useT } from '../../../lib/i18n'
import {
  collectionMenu,
  folderMenu,
  newRequest,
  requestMenu,
  withFreshIds,
  type TreeActions
} from './treeMenus'

export interface TreeRow {
  id: Id
  kind: 'collection' | 'folder' | 'request'
  colId: Id
  name: string
  depth: number
  parent: Id | null
  expandable: boolean
  expanded: boolean
  request?: ApiRequest
  collection?: ApiCollectionV2
}

export type TreeSort = 'manual' | 'name' | 'method' | 'recent'

/** How the tree is filtered and ordered, beyond the text query. */
export interface TreeView {
  sort: TreeSort
  /** Method keys to show (`GET`, `WS`, `GQL`…); empty shows every request. */
  methods: ReadonlySet<string>
  /** When each request was last sent, for the `recent` sort. */
  lastUsed?: ReadonlyMap<Id, number>
}

export const DEFAULT_VIEW: TreeView = { sort: 'manual', methods: new Set() }

const KNOWN_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
/** The order the method sort and the method chips use. */
export const METHOD_KEYS = [...KNOWN_METHODS, 'HEAD', 'OPTIONS', 'OTHER', 'WS', 'GQL']

/** The key a request is filtered by: its method, or WS / GQL. */
export function methodKey(r: ApiRequest): string {
  if (r.kind === 'ws') return 'WS'
  if (r.kind === 'graphql') return 'GQL'
  const m = r.method.toUpperCase()
  return METHOD_KEYS.includes(m) ? m : 'OTHER'
}

/** Every method key in use in these collections, in chip order. */
export function methodsIn(collections: ApiCollectionV2[]): string[] {
  const seen = new Set<string>()
  const walk = (items: Item[]): void => items.forEach((i) => (i.kind === 'folder' ? walk(i.items) : seen.add(methodKey(i))))
  collections.forEach((c) => walk(c.items))
  return METHOD_KEYS.filter((k) => seen.has(k))
}

/** The latest send anywhere under an item. */
function lastIn(item: Item, lastUsed: ReadonlyMap<Id, number>): number {
  return item.kind === 'folder' ? item.items.reduce((n, i) => Math.max(n, lastIn(i, lastUsed)), 0) : (lastUsed.get(item.id) ?? 0)
}

function sorted(items: Item[], view: TreeView): Item[] {
  if (view.sort === 'manual') return items
  const byName = (a: Item, b: Item): number => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  const foldersFirst = (a: Item, b: Item): number => (a.kind === 'folder' ? 0 : 1) - (b.kind === 'folder' ? 0 : 1)
  const rank = (i: Item): number => (i.kind === 'folder' ? -1 : METHOD_KEYS.indexOf(methodKey(i)))
  const last = view.lastUsed ?? new Map<Id, number>()
  const cmp =
    view.sort === 'name'
      ? (a: Item, b: Item) => foldersFirst(a, b) || byName(a, b)
      : view.sort === 'method'
        ? (a: Item, b: Item) => foldersFirst(a, b) || rank(a) - rank(b) || byName(a, b)
        : (a: Item, b: Item) => lastIn(b, last) - lastIn(a, last)
  // Stable: what the sort cannot tell apart stays in the user's own order.
  return [...items].sort(cmp)
}

/**
 * The rows the tree shows, in order.
 *
 * The query is split into words, and a request is shown when every word is in
 * its name, URL, method or the names of the folders and collection it sits
 * in, so `orders post` finds the POSTs in the Orders folder. A method filter
 * narrows to those methods. With either active, a container is shown when
 * something under it is, and opened. `view.sort` orders each level; manual is
 * the order the user arranged.
 */
export function visibleRows(
  collections: ApiCollectionV2[],
  expanded: ReadonlySet<Id>,
  query: string,
  view: TreeView = DEFAULT_VIEW
): TreeRow[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const filtering = words.length > 0 || view.methods.size > 0
  const hit = (text: string): boolean => words.every((w) => text.includes(w))
  const keep = (item: Item, path: string): boolean => {
    const here = `${path} ${item.name.toLowerCase()}`
    if (item.kind === 'folder') {
      if (view.methods.size === 0 && words.length > 0 && hit(here)) return true
      return item.items.some((i) => keep(i, here))
    }
    if (view.methods.size > 0 && !view.methods.has(methodKey(item))) return false
    return hit(`${here} ${item.url.toLowerCase()} ${methodKey(item).toLowerCase()}`)
  }
  const out: TreeRow[] = []
  const walk = (colId: Id, items: Item[], depth: number, parent: Id, path: string): void => {
    for (const item of sorted(items, view)) {
      if (filtering && !keep(item, path)) continue
      if (item.kind === 'folder') {
        const open = expanded.has(item.id) || filtering
        out.push({ id: item.id, kind: 'folder', colId, name: item.name, depth, parent, expandable: true, expanded: open })
        if (open) walk(colId, item.items, depth + 1, item.id, `${path} ${item.name.toLowerCase()}`)
      } else {
        out.push({ id: item.id, kind: 'request', colId, name: item.name, depth, parent, expandable: false, expanded: false, request: item })
      }
    }
  }
  const cols =
    view.sort === 'name'
      ? [...collections].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
      : view.sort === 'recent'
        ? [...collections].sort(
            (a, b) =>
              b.items.reduce((n, i) => Math.max(n, lastIn(i, view.lastUsed ?? new Map())), 0) -
              a.items.reduce((n, i) => Math.max(n, lastIn(i, view.lastUsed ?? new Map())), 0)
          )
        : collections
  for (const c of cols) {
    const path = c.name.toLowerCase()
    const named = view.methods.size === 0 && words.length > 0 && hit(path)
    const inside = filtering && c.items.some((i) => keep(i, path))
    if (filtering && !named && !inside) continue
    const open = expanded.has(c.id) || inside
    out.push({ id: c.id, kind: 'collection', colId: c.id, name: c.name, depth: 0, parent: null, expandable: true, expanded: open, collection: c })
    if (open) walk(c.id, c.items, 1, c.id, path)
  }
  return out
}

/**
 * Exports a collection as a Postman collection where the user picks, and
 * says in one toast what was left out and why.
 */
export async function exportCollection(colId: Id): Promise<void> {
  const c = useApi.getState().collections.find((x) => x.id === colId)
  if (!c) return
  const r = exportPostmanCollection(c)
  try {
    const path = await window.pmfOps.http.exportCollection(exportFileName(c.name), r.text)
    if (!path) return
    const notes = [
      tr('http.tree.exported', { name: c.name }),
      ...(r.skippedWs ? [tr('http.tree.exportSkippedWs', { count: r.skippedWs })] : []),
      ...(r.vaultValues ? [tr('http.tree.exportVault', { count: r.vaultValues })] : []),
      ...(r.stripped ? [tr('http.tree.exportStripped', { count: r.stripped })] : []),
      ...(r.connectionSettings ? [tr('http.tree.exportConnection')] : [])
    ]
    toast(notes.join(' '), 'ok')
  } catch (e) {
    toast(tr('http.tree.exportFailed', { error: e instanceof Error ? e.message : String(e) }), 'error')
  }
}

/** Removes a collection; the returned undo puts it back at its index. */
export function deleteCollection(colId: Id): () => void {
  const { collections } = useApi.getState()
  const index = collections.findIndex((c) => c.id === colId)
  if (index < 0) return () => {}
  const c = collections[index]
  useApi.setState({ collections: collections.filter((x) => x.id !== colId) })
  return () =>
    useApi.setState((s) =>
      s.collections.some((x) => x.id === c.id)
        ? s
        : { collections: [...s.collections.slice(0, index), c, ...s.collections.slice(index)] }
    )
}

/** A copy of a collection, with fresh ids throughout, placed after it. */
export function duplicateCollection(colId: Id): Id | null {
  const { collections } = useApi.getState()
  const index = collections.findIndex((c) => c.id === colId)
  if (index < 0) return null
  const c = collections[index]
  const copy: ApiCollectionV2 = {
    ...c,
    id: newId('col'),
    name: tr('http.tree.copyName', { name: c.name }),
    items: c.items.map(withFreshIds),
    // A pending certificate review carries over: the copy has the same
    // connection settings, and must not send them unreviewed.
    variables: c.variables.map((v) => ({ ...v, id: newId('var') }))
  }
  useApi.setState({ collections: [...collections.slice(0, index + 1), copy, ...collections.slice(index + 1)] })
  return copy.id
}

const setExpanded = (ids: Id[], open: boolean): void => {
  for (const id of ids) useHttp.getState().setExpanded(id, open)
}

const BADGE: Record<RequestKind, string> = { http: '', ws: 'WS', graphql: 'GQL' }
/** Short forms, so every badge fits one five-character column and names line up. */
const SHORT: Record<string, string> = { DELETE: 'DEL', OPTIONS: 'OPT' }

export function MethodBadge({ request }: { request: Pick<ApiRequest, 'kind'> & { method?: string } }): React.JSX.Element {
  const text = request.kind === 'http' ? (request.method ?? 'GET').toUpperCase() : BADGE[request.kind]
  const known = KNOWN_METHODS.includes(text)
  const shown = SHORT[text] ?? (text.length > 5 ? text.slice(0, 4) : text)
  return (
    <span className={`hc-mbadge hc-mbadge--${known ? text.toLowerCase() : request.kind === 'http' ? 'other' : request.kind}`} title={text}>
      {shown}
    </span>
  )
}

/** Where a dragged row would land, relative to the row under the pointer. */
type DropAt = 'before' | 'after' | 'into'

/** Whether `id` is `item` or anywhere inside it. */
function within(item: Item, id: Id): boolean {
  return item.id === id || (item.kind === 'folder' && item.items.some((i) => within(i, id)))
}

/** An item's parent (null for the collection itself) and index among its siblings. */
function place(items: Item[], id: Id, parent: Id | null = null): { parent: Id | null; index: number; siblings: Item[] } | null {
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.id === id) return { parent, index: i, siblings: items }
    if (it.kind === 'folder') {
      const found = place(it.items, id, it.id)
      if (found) return found
    }
  }
  return null
}

/**
 * Moves `itemId` relative to `target`: into a folder or collection (at the
 * end), or before or after a sibling. Open tabs follow a request to another
 * collection. Returns whether anything moved.
 */
export function moveTreeItem(from: { colId: Id; id: Id }, target: { colId: Id; id: Id; kind: TreeRow['kind'] }, at: DropAt): boolean {
  const api = useApi.getState()
  const source = api.collections.find((c) => c.id === from.colId)
  const dest = api.collections.find((c) => c.id === target.colId)
  const moving = source && place(source.items, from.id)
  if (!source || !dest || !moving) return false
  const item = moving.siblings[moving.index]
  if (from.colId === target.colId && target.kind !== 'collection' && within(item, target.id)) return false
  let parent: Id | null
  let index: number
  if (at === 'into' || target.kind === 'collection') {
    parent = target.kind === 'collection' ? null : target.id
    const found = parent === null ? null : place(dest.items, parent)
    const folder = found?.siblings[found.index]
    index = folder?.kind === 'folder' ? folder.items.length : dest.items.length
  } else {
    const there = place(dest.items, target.id)
    if (!there) return false
    parent = there.parent
    index = there.index + (at === 'after' ? 1 : 0)
  }
  // The store removes before it inserts, so a later sibling's index shifts down by one.
  if (from.colId === target.colId && moving.parent === parent && moving.index < index) index -= 1
  if (from.colId === target.colId && moving.parent === parent && moving.index === index) return false
  const moved = requestIdsIn(source.items, from.id)
  api.moveItem(from.colId, from.id, target.colId, parent, index)
  if (from.colId !== target.colId) repointTabs(from.colId, target.colId, moved)
  return true
}

type Menu = { x: number; y: number; entries: MenuEntry[] }

export interface CollectionTreeProps {
  query: string
  /** Sort and method filter; manual order and every method when absent. */
  view?: TreeView
  renaming: Id | null
  setRenaming: (id: Id | null) => void
  /** Tree-delete undos, newest last. Held by the sidebar so they outlive a tab switch. */
  undo: MutableRefObject<(() => void)[]>
  onNewCollection: () => void
  onImport: (collectionId?: Id) => void
}

/**
 * The collections tree: a `tree` of `treeitem`s with roving focus. Arrows
 * move and open, Enter opens a preview tab, Mod+Enter a pinned one, F2
 * renames, Mod+Backspace or Delete deletes (plain Backspace never does),
 * Mod+Z undoes the last delete, Shift+F10 opens the row menu. Rows can be
 * dragged into folders and collections, and in manual order before or after
 * each other; Alt+Up and Alt+Down do the same from the keyboard.
 */
export function CollectionTree(props: CollectionTreeProps): React.JSX.Element {
  const { query, renaming, setRenaming, undo } = props
  const view = props.view ?? DEFAULT_VIEW
  const ws = useApp((s) => s.activeWorkspaceId)
  const all = useApi((s) => s.collections)
  const collections = useMemo(() => all.filter((c) => c.workspaceId === ws), [all, ws])
  const expandedList = useHttp((s) => s.expanded)
  const expanded = useMemo(() => new Set(expandedList), [expandedList])
  const activeRef = useHttp((s) => s.tabs.find((t) => t.id === s.activeTab[ws])?.ref)
  const rows = useMemo(() => visibleRows(collections, expanded, query, view), [collections, expanded, query, view])
  const manual = view.sort === 'manual'

  const [focusId, setFocusId] = useState<Id | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [deleting, setDeleting] = useState<ApiCollectionV2 | null>(null)
  const [moving, setMoving] = useState<{ colId: Id; itemId: Id } | null>(null)
  const dragged = useRef<TreeRow | null>(null)
  const [drop, setDrop] = useState<{ id: Id; at: DropAt } | null>(null)
  const nodes = useRef(new Map<Id, HTMLDivElement>())
  const wantFocus = useRef(false)
  const current = rows.find((r) => r.id === focusId) ?? rows[0]
  const t = useT()

  useEffect(() => {
    if (!wantFocus.current || !focusId) return
    wantFocus.current = false
    nodes.current.get(focusId)?.focus()
  }, [focusId, rows])

  const focusRow = (id: Id | undefined): void => {
    if (!id) return
    wantFocus.current = true
    setFocusId(id)
    if (id === focusId) nodes.current.get(id)?.focus()
  }

  const pushUndo = (fn: () => void, label: string, key: string): void => {
    let done = false
    const once = (): void => {
      if (done) return
      done = true
      undo.current = undo.current.filter((f) => f !== once)
      fn()
    }
    undo.current.push(once)
    toast(t('http.tree.deleted', { name: label }), 'info', { label: t('http.tree.undo'), run: once }, { key })
  }

  const actions: TreeActions = {
    newRequest: (colId, parentId, kind) => {
      const req = newRequest(kind)
      useApi.getState().addItem(colId, parentId, req)
      setExpanded([colId, ...(parentId ? [parentId] : [])], true)
      useHttp.getState().openRequest({ collectionId: colId, requestId: req.id }, { preview: false })
    },
    newFolder: (colId, parentId) => {
      const id = newId('fld')
      useApi.getState().addItem(colId, parentId, { kind: 'folder', id, name: t('http.tree.newFolderName'), items: [] })
      setExpanded([colId, ...(parentId ? [parentId] : [])], true)
      setRenaming(id)
    },
    openSettings: (colId) => useHttp.getState().openCollectionTab(colId, 'overview'),
    rename: (id) => setRenaming(id),
    duplicate: (colId, id) => {
      const copy = id === colId ? duplicateCollection(colId) : useApi.getState().duplicateItem(colId, id)
      if (copy) focusRow(copy)
    },
    reimport: (colId) => props.onImport(colId),
    remove: (colId, id) => {
      if (id === colId) {
        const c = collections.find((x) => x.id === colId)
        if (c) setDeleting(c)
        return
      }
      const row = rows.find((r) => r.id === id)
      const at = rows.findIndex((r) => r.id === id)
      const next = rows.slice(at + 1).find((r) => r.depth <= (row?.depth ?? 0)) ?? rows[at - 1]
      pushUndo(useApi.getState().deleteItem(colId, id), row?.name ?? t('http.tree.item'), `http-tree-delete-${id}`)
      focusRow(next?.id)
    },
    open: (colId, reqId, preview) => useHttp.getState().openRequest({ collectionId: colId, requestId: reqId }, { preview }),
    moveTo: (colId, itemId) => setMoving({ colId, itemId }),
    exportCollection: (colId) => void exportCollection(colId)
  }

  const menuFor = (r: TreeRow): MenuEntry[] =>
    r.kind === 'collection'
      ? collectionMenu(r.collection!, actions)
      : r.kind === 'folder'
        ? folderMenu(r.colId, r.id, actions)
        : requestMenu(r.colId, r.request!, actions)

  const toggle = (r: TreeRow): void => setExpanded([r.id], !r.expanded)

  const commitRename = (r: TreeRow, name: string): void => {
    setRenaming(null)
    const n = name.trim()
    if (n && n !== r.name) {
      if (r.kind === 'collection') useApi.getState().updateCollection(r.id, { name: n })
      else useApi.getState().renameItem(r.colId, r.id, n)
    }
    focusRow(r.id)
  }

  /** Moves a row one place among its siblings, keeping focus on it. */
  const nudge = (r: TreeRow, by: -1 | 1): void => {
    const c = collections.find((x) => x.id === r.colId)
    const at = c && place(c.items, r.id)
    const sibling = at?.siblings[at.index + by]
    if (!sibling) return
    if (moveTreeItem({ colId: r.colId, id: r.id }, { colId: r.colId, id: sibling.id, kind: sibling.kind === 'folder' ? 'folder' : 'request' }, by < 0 ? 'before' : 'after'))
      focusRow(r.id)
  }

  /** Where a drag over this row would land: by pointer height, and only where that means something. */
  const dropAt = (e: React.DragEvent, r: TreeRow): DropAt | null => {
    const from = dragged.current
    if (!from || from.id === r.id) return null
    if (r.kind === 'collection') return 'into'
    const b = e.currentTarget.getBoundingClientRect()
    const y = b.height && Number.isFinite(e.clientY) ? (e.clientY - b.top) / b.height : 0.5
    if (r.kind === 'folder' && (!manual || (y > 0.25 && y < 0.75))) return 'into'
    if (!manual) return null
    return y < 0.5 ? 'before' : 'after'
  }

  const dragProps = (r: TreeRow): React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean } => ({
    draggable: r.kind !== 'collection' && renaming !== r.id,
    onDragStart: (e) => {
      dragged.current = r
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('application/x-pmf-ops-http-item', r.id)
    },
    onDragEnd: () => {
      dragged.current = null
      setDrop(null)
    },
    onDragOver: (e) => {
      const at = dropAt(e, r)
      if (!at) return setDrop(null)
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      if (drop?.id !== r.id || drop.at !== at) setDrop({ id: r.id, at })
    },
    onDragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null) && drop?.id === r.id) setDrop(null)
    },
    onDrop: (e) => {
      const from = dragged.current
      const at = dropAt(e, r)
      dragged.current = null
      setDrop(null)
      if (!from || !at) return
      e.preventDefault()
      e.stopPropagation()
      if (moveTreeItem({ colId: from.colId, id: from.id }, { colId: r.colId, id: r.id, kind: r.kind }, at)) {
        if (at === 'into') setExpanded([r.id], true)
        focusRow(from.id)
      }
    }
  })

  const onKeyDown = (e: React.KeyboardEvent, r: TreeRow, i: number): void => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return
    const mod = isMac() ? e.metaKey : e.ctrlKey
    const k = e.key
    let handled = true
    if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) {
      if (manual && r.kind !== 'collection') nudge(r, k === 'ArrowUp' ? -1 : 1)
    } else if (k === 'ArrowDown') focusRow(rows[i + 1]?.id)
    else if (k === 'ArrowUp') focusRow(rows[i - 1]?.id)
    else if (k === 'Home') focusRow(rows[0]?.id)
    else if (k === 'End') focusRow(rows.at(-1)?.id)
    else if (k === 'ArrowRight') {
      if (r.expandable && !r.expanded) toggle(r)
      else if (r.expandable) focusRow(rows[i + 1]?.id)
    } else if (k === 'ArrowLeft') {
      if (r.expandable && r.expanded) toggle(r)
      else focusRow(r.parent ?? undefined)
    } else if (k === 'Enter') {
      if (r.kind === 'request') actions.open(r.colId, r.id, !mod)
      else toggle(r)
    } else if (k === 'F2') setRenaming(r.id)
    else if (k === 'Delete' || (k === 'Backspace' && mod)) actions.remove(r.colId, r.id)
    else if (mod && k.toLowerCase() === 'z' && !e.shiftKey) undo.current.at(-1)?.()
    else if (mod && k.toLowerCase() === 'd') actions.duplicate(r.colId, r.id)
    else if ((k === 'F10' && e.shiftKey) || k === 'ContextMenu') {
      const b = (e.currentTarget as HTMLElement).getBoundingClientRect()
      setMenu({ x: b.left + 16, y: b.bottom, entries: menuFor(r) })
    } else handled = false
    if (handled) e.preventDefault()
  }

  if (collections.length === 0) {
    return (
      <EmptyState
        compact
        title={t('http.tree.emptyTitle')}
        message={t('http.tree.emptyMessage')}
        action={
          <div className="hc-empty-actions">
            <button type="button" className="btn primary sm" onClick={props.onNewCollection}>
              {t('http.tree.newCollection')}
            </button>
            <button type="button" className="btn sm" onClick={() => props.onImport()}>
              {t('http.tree.import')}
            </button>
          </div>
        }
      />
    )
  }

  return (
    <>
      <div role="tree" aria-label={t('http.tree.label')} className="hc-tree">
        {rows.length === 0 && (
          <p className="hc-tree-empty">{query.trim() ? t('http.tree.noMatch', { query: query.trim() }) : t('http.tree.noMatchFilters')}</p>
        )}
        {rows.map((r, i) => {
          const selected = r.kind === 'request' ? activeRef?.requestId === r.id : r.kind === 'collection' && activeRef?.collectionId === r.id && !activeRef.requestId
          return (
            <div
              key={r.id}
              ref={(el) => {
                if (el) nodes.current.set(r.id, el)
                else nodes.current.delete(r.id)
              }}
              role="treeitem"
              aria-level={r.depth + 1}
              aria-expanded={r.expandable ? r.expanded : undefined}
              aria-selected={selected}
              tabIndex={r.id === current?.id ? 0 : -1}
              className={`hc-tree-row${selected ? ' is-selected' : ''}${drop?.id === r.id ? ` hc-tree-drop-${drop.at}` : ''}`}
              {...dragProps(r)}
              style={{ paddingLeft: 8 + r.depth * 14 }}
              onFocus={(e) => {
                if (e.target === e.currentTarget) setFocusId(r.id)
              }}
              onKeyDown={(e) => onKeyDown(e, r, i)}
              onClick={(e) => {
                setFocusId(r.id)
                if (r.kind !== 'request') return toggle(r)
                actions.open(r.colId, r.id, !(isMac() ? e.metaKey : e.ctrlKey))
              }}
              onDoubleClick={() => r.kind === 'request' && actions.open(r.colId, r.id, false)}
              onAuxClick={(e) => {
                if (e.button === 1 && r.kind === 'request') actions.open(r.colId, r.id, false)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                setFocusId(r.id)
                setMenu({ x: e.clientX, y: e.clientY, entries: menuFor(r) })
              }}
            >
              {/* A request has no chevron: its badge takes that column, so its name lines up with a folder's. */}
              {r.expandable && (
                <span className="hc-tree-chevron" aria-hidden="true">
                  {r.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </span>
              )}
              {r.kind === 'collection' && <Package size={13} className="hc-tree-icon" aria-hidden="true" />}
              {r.kind === 'folder' && <Folder size={13} className="hc-tree-icon" aria-hidden="true" />}
              {r.request && <MethodBadge request={r.request} />}
              {renaming === r.id ? (
                <input
                  className="hc-tree-rename"
                  aria-label={t('http.tree.renameNamed', { name: r.name })}
                  defaultValue={r.name}
                  autoFocus
                  onFocus={(e) => e.currentTarget.select()}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitRename(r, e.currentTarget.value)
                    else if (e.key === 'Escape') {
                      e.stopPropagation()
                      setRenaming(null)
                      focusRow(r.id)
                    }
                  }}
                  onBlur={(e) => renaming === r.id && commitRename(r, e.currentTarget.value)}
                />
              ) : (
                <span className="hc-tree-name">{r.name}</span>
              )}
              <button
                type="button"
                tabIndex={-1}
                className="hc-icon-btn hc-tree-more"
                aria-label={t('http.tree.actionsFor', { name: r.name })}
                title={t('http.tree.actions')}
                onClick={(e) => {
                  e.stopPropagation()
                  const b = e.currentTarget.getBoundingClientRect()
                  setMenu({ x: b.left, y: b.bottom, entries: menuFor(r) })
                }}
              >
                <MoreHorizontal size={13} aria-hidden="true" />
              </button>
            </div>
          )
        })}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
      {deleting && (
        <DeleteCollectionDialog
          collection={deleting}
          onClose={() => setDeleting(null)}
          onConfirm={() => {
            const at = rows.findIndex((r) => r.id === deleting.id)
            const next = rows.slice(at + 1).find((r) => r.depth === 0) ?? rows.slice(0, at).reverse().find((r) => r.depth === 0)
            pushUndo(deleteCollection(deleting.id), deleting.name, `http-tree-delete-${deleting.id}`)
            focusRow(next?.id)
          }}
        />
      )}
      {moving && <MoveToDialog colId={moving.colId} itemId={moving.itemId} onClose={() => setMoving(null)} />}
    </>
  )
}
