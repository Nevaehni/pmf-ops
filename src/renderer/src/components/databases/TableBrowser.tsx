import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Eye,
  Filter,
  KeyRound,
  ListTree,
  Loader2,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  Trash2,
  Undo2,
  X,
  AlertTriangle
} from 'lucide-react'
import type { DbConnectConfig, DbKind } from '../../../../shared/db'
import {
  DEFAULT_PAGE_SIZE,
  FILTER_OPS,
  PAGE_SIZES,
  buildRowChanges,
  editBlocker,
  isSqlKind,
  objectLabel,
  opTakesValue,
  toCsv,
  toJsonRows,
  usableKeyValue,
  type BrowseFilter,
  type BrowseResult,
  type BrowseSort,
  type CellInput,
  type DbColumn,
  type DbObjectRef,
  type DbTableInfo,
  type FilterOp,
  type RowChange
} from '../../../../shared/dbBrowse'
import { formatDbCell } from '../../../../shared/dbCell'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import { errorText } from '../../lib/connectionError'
import { toast } from '../../store/toast'
import { Modal } from '../common/Modal'
import { MenuButton } from '../common/MenuButton'
import { EmptyState } from '../common/EmptyState'
import { DataGrid, type GridColumn } from './DataGrid'

/**
 * One table, for people who do not write SQL as much as for people who do.
 *
 * Data: the rows a page at a time, sorted by a header click, narrowed by
 * filters picked from lists or by text found anywhere in a row; a cell
 * changed by double-clicking it; a row added, opened whole or deleted. Nothing
 * is written until the person has read the statements and pressed Save, and
 * then all of them are written together or none are.
 *
 * Structure: the columns, their types, the key, and the tables the foreign
 * keys lead to.
 */

const OP_LABEL: Record<FilterOp, MessageKey> = {
  eq: 'databases.filter.op.eq',
  ne: 'databases.filter.op.ne',
  contains: 'databases.filter.op.contains',
  not_contains: 'databases.filter.op.notContains',
  starts: 'databases.filter.op.starts',
  ends: 'databases.filter.op.ends',
  gt: 'databases.filter.op.gt',
  gte: 'databases.filter.op.gte',
  lt: 'databases.filter.op.lt',
  lte: 'databases.filter.op.lte',
  null: 'databases.filter.op.null',
  not_null: 'databases.filter.op.notNull'
}

/** The most rows "Export all" gathers, a thousand per request. */
const EXPORT_MAX = 10_000

type Draft = BrowseFilter & { key: number }

interface Applied {
  filters: BrowseFilter[]
  search: string
  sort: BrowseSort | null
  offset: number
  limit: number
}

/** A cell's text as the editor shows it, or null for NULL. */
const asInput = (v: unknown): CellInput => (v === null || v === undefined ? null : formatDbCell(v))

export function TableBrowser({
  cfg,
  kind,
  table,
  initialFilters,
  unlocked,
  onOpenTable,
  onOpenQuery
}: {
  cfg: DbConnectConfig
  kind: DbKind
  table: DbObjectRef
  /** Where a foreign-key link landed: the row it points at. */
  initialFilters?: BrowseFilter[]
  unlocked: <T>(run: () => Promise<T>) => Promise<T>
  onOpenTable: (ref: DbObjectRef, filters?: BrowseFilter[]) => void
  onOpenQuery: (text: string) => void
}): React.JSX.Element {
  const t = useT()
  const label = objectLabel(table, kind)
  const [tab, setTab] = useState<'data' | 'structure'>('data')
  const [info, setInfo] = useState<DbTableInfo | null>(null)
  const nextKey = useRef(1)
  const draftOf = (fs: BrowseFilter[] = []): Draft[] => fs.map((f) => ({ ...f, key: nextKey.current++ }))
  const [drafts, setDrafts] = useState<Draft[]>(() => draftOf(initialFilters))
  const [searchDraft, setSearchDraft] = useState('')
  const [applied, setApplied] = useState<Applied>({
    filters: initialFilters ?? [],
    search: '',
    sort: null,
    offset: 0,
    limit: DEFAULT_PAGE_SIZE
  })
  const [result, setResult] = useState<BrowseResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [count, setCount] = useState<number | 'loading' | null>(null)
  const [showSql, setShowSql] = useState(false)

  // Unsaved work: cell changes by row, rows to delete, rows to add.
  const [edits, setEdits] = useState<Map<number, Record<string, CellInput>>>(new Map())
  const [deleted, setDeleted] = useState<Set<number>>(new Set())
  const [inserts, setInserts] = useState<Record<string, CellInput>[]>([])
  const [openRow, setOpenRow] = useState<number | null>(null)
  const [review, setReview] = useState<{ error?: string; saving?: boolean } | null>(null)

  const dirty = edits.size > 0 || deleted.size > 0 || inserts.length > 0
  const columns: DbColumn[] = useMemo(() => info?.columns ?? [], [info])
  const blocker = info ? editBlocker(kind, info) : 'engine'
  const editable = blocker === null

  const describe = useCallback(async () => {
    setInfo(null)
    try {
      const i = await unlocked(async () => window.pmfOps?.db.describe(cfg, table))
      setInfo(i ?? { ok: false, error: t('databases.view.noAnswer'), columns: [] })
    } catch (err) {
      setInfo({ ok: false, error: errorText(err), columns: [] })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.id, cfg.rev, cfg.database, table.schema, table.name, unlocked])

  useEffect(() => {
    void describe()
  }, [describe])

  const load = useCallback(async () => {
    if (!info?.ok) return
    setLoading(true)
    try {
      const r = await unlocked(async () =>
        window.pmfOps?.db.browse(cfg, {
          table: info.table ?? table,
          filters: applied.filters,
          search: applied.search || undefined,
          sort: applied.sort ?? undefined,
          offset: applied.offset,
          limit: applied.limit
        })
      )
      setResult(r ?? { ok: false, error: t('databases.view.noAnswer'), columns: [], rows: [], hasMore: false })
    } catch (err) {
      setResult({ ok: false, error: errorText(err), columns: [], rows: [], hasMore: false })
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info, applied, unlocked])

  useEffect(() => {
    void load()
  }, [load])

  // A count belongs to the filters it was made with.
  useEffect(() => {
    setCount(null)
  }, [applied.filters, applied.search, info])

  const discard = (): void => {
    setEdits(new Map())
    setDeleted(new Set())
    setInserts([])
    setOpenRow(null)
  }

  const apply = (patch: Partial<Applied>): void => {
    setApplied((a) => ({ ...a, ...patch }))
    setOpenRow(null)
  }

  const applyFilters = (): void => {
    const ready = drafts
      .filter((d) => !opTakesValue(d.op) || (d.value ?? '') !== '')
      .map(({ column, op, value }) => (opTakesValue(op) ? { column, op, value } : { column, op }))
    apply({ filters: ready, search: searchDraft.trim(), offset: 0 })
  }

  // Search as the person stops typing, as a find box does.
  useEffect(() => {
    if (searchDraft.trim() === applied.search) return
    const h = setTimeout(() => apply({ search: searchDraft.trim(), offset: 0 }), 450)
    return () => clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchDraft])

  const addFilter = (column?: string): void => {
    const col = column ?? columns.find((c) => !c.pk)?.name ?? columns[0]?.name
    if (!col) return
    setDrafts((d) => [...d, { key: nextKey.current++, column: col, op: 'contains', value: '' }])
  }

  const sortBy = (column: string, dir?: 'asc' | 'desc' | null): void => {
    const s = applied.sort
    const next: BrowseSort | null =
      dir !== undefined
        ? dir && { column, dir }
        : s?.column !== column
          ? { column, dir: 'asc' }
          : s.dir === 'asc'
            ? { column, dir: 'desc' }
            : null
    apply({ sort: next, offset: 0 })
  }

  const rows = result?.ok ? result.rows : []
  const resultCols = result?.ok ? result.columns : columns.map((c) => c.name)
  const colInfo = (name: string): DbColumn | undefined => columns.find((c) => c.name === name)
  const gridColumns: GridColumn[] = resultCols.map((name) => {
    const c = colInfo(name)
    return { name, type: c?.type, pk: c?.pk, references: c?.references }
  })

  // The grid shows the rows being added first, then the page.
  const added = inserts.length
  const gridRows: unknown[][] = [...inserts.map((v) => resultCols.map((n) => (n in v ? v[n] : undefined))), ...rows]
  const gridEdits = useMemo(() => {
    const m = new Map<number, Record<string, CellInput>>()
    for (const [r, set] of edits) m.set(r + added, set)
    return m
  }, [edits, added])
  const gridDeleted = useMemo(() => new Set([...deleted].map((r) => r + added)), [deleted, added])
  const gridAdded = useMemo(() => new Set(inserts.map((_, i) => i)), [inserts])

  /** A cell's new value, or the change forgotten when it is set back to what it was. */
  const setCell = (gridRow: number, column: string, value: CellInput): void => {
    if (gridRow < added) {
      setInserts((list) => list.map((v, i) => (i === gridRow ? { ...v, [column]: value } : v)))
      return
    }
    const r = gridRow - added
    const ci = resultCols.indexOf(column)
    const original = asInput(rows[r]?.[ci])
    setEdits((m) => {
      const next = new Map(m)
      const set = { ...(next.get(r) ?? {}) }
      if (value === original) delete set[column]
      else set[column] = value
      if (Object.keys(set).length) next.set(r, set)
      else next.delete(r)
      return next
    })
  }

  const keyOf = (r: number): Record<string, unknown> =>
    Object.fromEntries(columns.filter((c) => c.pk).map((c) => [c.name, rows[r]?.[resultCols.indexOf(c.name)]]))
  const keyUsable = (r: number): boolean => Object.values(keyOf(r)).every(usableKeyValue)

  const changes: RowChange[] = useMemo(() => {
    const out: RowChange[] = []
    for (const v of inserts) out.push({ type: 'insert', values: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) })
    for (const [r, set] of edits) if (!deleted.has(r)) out.push({ type: 'update', key: keyOf(r), set })
    for (const r of deleted) out.push({ type: 'delete', key: keyOf(r) })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inserts, edits, deleted, rows, columns])

  const preview = useMemo(() => {
    if (!review || !info?.ok || !isSqlKind(kind)) return { statements: [] as string[], error: undefined as string | undefined }
    try {
      return { statements: buildRowChanges(kind, info.table ?? table, columns, changes).map((s) => s.display), error: undefined }
    } catch (err) {
      return { statements: [], error: errorText(err) }
    }
  }, [review, info, kind, table, columns, changes])

  const save = async (): Promise<void> => {
    setReview({ saving: true })
    try {
      const r = await unlocked(async () => window.pmfOps?.db.apply(cfg, info?.table ?? table, changes))
      if (!r?.ok) {
        setReview({ error: r?.error ?? t('databases.view.noAnswer') })
        return
      }
      toast(t('databases.data.saved', { count: r.applied ?? changes.length }))
      setReview(null)
      discard()
      setCount(null)
      void load()
    } catch (err) {
      setReview({ error: errorText(err) })
    }
  }

  const doCount = async (): Promise<void> => {
    setCount('loading')
    try {
      const r = await unlocked(async () =>
        window.pmfOps?.db.count(cfg, { table: info?.table ?? table, filters: applied.filters, search: applied.search || undefined })
      )
      if (r?.ok && typeof r.count === 'number') setCount(r.count)
      else {
        setCount(null)
        toast(r?.error ?? t('databases.view.noAnswer'))
      }
    } catch (err) {
      setCount(null)
      toast(errorText(err))
    }
  }

  const exportRows = async (format: 'csv' | 'json', all: boolean): Promise<void> => {
    let cols = resultCols
    let out = rows
    if (all) {
      out = []
      for (let offset = 0; out.length < EXPORT_MAX; offset += 1000) {
        const r = await unlocked(async () =>
          window.pmfOps?.db.browse(cfg, {
            table: info?.table ?? table,
            filters: applied.filters,
            search: applied.search || undefined,
            sort: applied.sort ?? undefined,
            offset,
            limit: 1000
          })
        )
        if (!r?.ok) {
          toast(r?.error ?? t('databases.view.noAnswer'))
          return
        }
        cols = r.columns
        out = out.concat(r.rows)
        if (!r.hasMore) break
      }
      out = out.slice(0, EXPORT_MAX)
    }
    const content =
      format === 'csv'
        ? toCsv(cols, out, formatDbCell)
        : toJsonRows(cols, out, (v) => (v instanceof Date || v instanceof Uint8Array || typeof v === 'bigint' ? formatDbCell(v) : v))
    const r = await window.pmfOps?.db.exportRows(table.name, content, format)
    if (r?.ok) toast(t('databases.data.exported', { count: out.length, path: r.path ?? '' }))
    else if (r && !r.cancelled) toast(r.error ?? t('databases.view.noAnswer'))
  }

  const follow = (c: GridColumn, value: unknown): void => {
    if (!c.references) return
    onOpenTable(
      { schema: c.references.schema, name: c.references.table },
      [{ column: c.references.column, op: 'eq', value: formatDbCell(value) }]
    )
  }

  // ---------------------------------------------------------------- render

  if (!info) {
    return (
      <div className="row faint tb-loading">
        <Loader2 size={14} className="spin" />
        <span>{t('databases.data.describing', { table: label })}</span>
      </div>
    )
  }
  if (!info.ok) {
    // The table's name and a way to try again stay on screen: the error used
    // to replace all of it, with no button but closing the tab.
    return (
      <div className="tb">
        <div className="tb-head">
          <span className="tb-title">
            <Rows3 size={14} className="faint" />
            <b className="mono">{label}</b>
          </span>
        </div>
        <LoadError error={info.error} onRetry={() => void describe()} />
      </div>
    )
  }

  const from = applied.offset + 1
  const to = applied.offset + rows.length
  const pageLocked = dirty ? t('databases.data.saveFirst') : undefined

  return (
    <div className="tb">
      <div className="tb-head">
        <span className="tb-title">
          {info.kind === 'view' ? <Eye size={14} className="faint" /> : <Rows3 size={14} className="faint" />}
          <b className="mono">{label}</b>
          {info.kind === 'view' && <span className="chip">{t('databases.data.view')}</span>}
          {!editable && blocker !== 'engine' && (
            <span className="chip" title={t(blocker === 'view' ? 'databases.data.readOnlyView' : 'databases.data.readOnlyNoKey')}>
              {t('databases.data.readOnly')}
            </span>
          )}
        </span>
        <div className="seg" role="tablist" aria-label={t('databases.data.tabs')}>
          <button role="tab" aria-selected={tab === 'data'} className={clsx('seg-btn', tab === 'data' && 'active')} onClick={() => setTab('data')}>
            <Rows3 size={13} /> {t('databases.data.tabData')}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'structure'}
            className={clsx('seg-btn', tab === 'structure' && 'active')}
            onClick={() => setTab('structure')}
          >
            <ListTree size={13} /> {t('databases.data.tabStructure')}
          </button>
        </div>
        <span className="spacer" />
        {tab === 'data' && (
          <>
            <div className="tb-search">
              <Search size={13} className="faint" />
              <input
                className="input"
                value={searchDraft}
                placeholder={t('databases.data.searchPlaceholder')}
                aria-label={t('databases.data.searchPlaceholder')}
                spellCheck={false}
                disabled={dirty}
                title={pageLocked}
                onChange={(e) => setSearchDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyFilters()
                  if (e.key === 'Escape') setSearchDraft('')
                }}
              />
            </div>
            <button className="btn sm" onClick={() => addFilter()} disabled={dirty} title={pageLocked}>
              <Filter size={13} /> {t('databases.data.addFilter')}
            </button>
            {editable && (
              <button
                className="btn sm"
                onClick={() => {
                  setInserts((l) => [{}, ...l])
                  setOpenRow(0)
                }}
              >
                <Plus size={13} /> {t('databases.data.addRow')}
              </button>
            )}
            <MenuButton
              label={t('databases.data.export')}
              icon={<Download size={13} />}
              variant="secondary"
              size="sm"
              entries={[
                { label: t('databases.data.exportPageCsv'), onClick: () => void exportRows('csv', false) },
                { label: t('databases.data.exportPageJson'), onClick: () => void exportRows('json', false) },
                { label: '', separator: true },
                { label: t('databases.data.exportAllCsv', { max: EXPORT_MAX.toLocaleString() }), onClick: () => void exportRows('csv', true) },
                { label: t('databases.data.exportAllJson', { max: EXPORT_MAX.toLocaleString() }), onClick: () => void exportRows('json', true) }
              ]}
            />
            <button className="icon-btn sm" title={t('databases.data.reload')} aria-label={t('databases.data.reload')} onClick={() => void load()} disabled={dirty}>
              <RefreshCw size={14} className={clsx(loading && 'spin')} />
            </button>
          </>
        )}
      </div>

      {tab === 'structure' ? (
        <Structure info={info} kind={kind} onOpenTable={onOpenTable} onFilter={(c) => { setTab('data'); addFilter(c) }} />
      ) : (
        <>
          {drafts.length > 0 && (
            <div className="tb-filters">
              {drafts.map((d) => (
                <div key={d.key} className="tb-filter">
                  <select
                    className="input"
                    value={d.column}
                    aria-label={t('databases.filter.column')}
                    onChange={(e) => setDrafts((l) => l.map((x) => (x.key === d.key ? { ...x, column: e.target.value } : x)))}
                  >
                    {columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <select
                    className="input"
                    value={d.op}
                    aria-label={t('databases.filter.operator')}
                    onChange={(e) => setDrafts((l) => l.map((x) => (x.key === d.key ? { ...x, op: e.target.value as FilterOp } : x)))}
                  >
                    {FILTER_OPS.map((op) => (
                      <option key={op} value={op}>
                        {t(OP_LABEL[op])}
                      </option>
                    ))}
                  </select>
                  {opTakesValue(d.op) && (
                    <input
                      className="input mono"
                      value={d.value ?? ''}
                      placeholder={t('databases.filter.value')}
                      aria-label={t('databases.filter.value')}
                      spellCheck={false}
                      autoFocus={!d.value}
                      onChange={(e) => setDrafts((l) => l.map((x) => (x.key === d.key ? { ...x, value: e.target.value } : x)))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') applyFilters()
                      }}
                    />
                  )}
                  <button
                    className="icon-btn sm"
                    aria-label={t('databases.filter.remove')}
                    title={t('databases.filter.remove')}
                    onClick={() => setDrafts((l) => l.filter((x) => x.key !== d.key))}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
              <button className="btn sm primary" onClick={applyFilters} disabled={dirty} title={pageLocked}>
                {t('databases.filter.apply')}
              </button>
              <button
                className="btn sm ghost"
                onClick={() => {
                  setDrafts([])
                  apply({ filters: [], offset: 0 })
                }}
                disabled={dirty}
              >
                {t('databases.filter.clear')}
              </button>
            </div>
          )}

          <div className="tb-body">
            <div className="tb-grid">
              {result && !result.ok ? (
                <LoadError error={result.error} onRetry={() => void load()} />
              ) : !result ? (
                <div className="row faint tb-loading">
                  <Loader2 size={14} className="spin" />
                  <span>{t('common.loading')}</span>
                </div>
              ) : gridRows.length === 0 ? (
                <EmptyState
                  compact
                  title={applied.filters.length || applied.search ? t('databases.data.noMatchTitle') : t('databases.data.emptyTitle')}
                  message={applied.filters.length || applied.search ? t('databases.data.noMatch') : t('databases.data.empty')}
                />
              ) : (
                <DataGrid
                  columns={gridColumns}
                  rows={gridRows}
                  rowOffset={applied.offset - added}
                  sort={applied.sort}
                  onSort={dirty ? () => toast(t('databases.data.saveFirst')) : sortBy}
                  edits={gridEdits}
                  deleted={gridDeleted}
                  added={gridAdded}
                  onEdit={editable ? (r, c, v) => (r < added || keyUsable(r - added) ? setCell(r, c, v) : toast(t('databases.data.keyUnusable'))) : undefined}
                  onOpenRow={setOpenRow}
                  selectedRow={openRow}
                  onFollow={follow}
                  widthKey={`${cfg.id}|${cfg.database ?? ''}|${table.schema ?? ''}|${table.name}`}
                  onFilterColumn={dirty ? undefined : (name) => addFilter(name)}
                />
              )}
            </div>
            {openRow !== null && openRow < gridRows.length && (
              <RowPanel
                columns={resultCols.map((n) => colInfo(n) ?? { name: n, type: '', nullable: true, pk: false })}
                values={gridRows[openRow]}
                edits={gridEdits.get(openRow)}
                isNew={openRow < added}
                deleted={gridDeleted.has(openRow)}
                editable={editable && (openRow < added || keyUsable(openRow - added))}
                onChange={(c, v) => setCell(openRow, c, v)}
                onDelete={() => {
                  if (openRow < added) {
                    setInserts((l) => l.filter((_, i) => i !== openRow))
                    setOpenRow(null)
                  } else {
                    const r = openRow - added
                    setDeleted((s) => {
                      const n = new Set(s)
                      if (n.has(r)) n.delete(r)
                      else n.add(r)
                      return n
                    })
                  }
                }}
                onFollow={(c, v) => follow({ name: c.name, references: c.references }, v)}
                onClose={() => setOpenRow(null)}
              />
            )}
          </div>

          {dirty && (
            <div className="tb-pending" role="status">
              <span>
                {t('databases.data.pending', { count: changes.length })}
              </span>
              <span className="spacer" />
              <button className="btn sm ghost" onClick={discard}>
                <Undo2 size={13} /> {t('databases.data.discard')}
              </button>
              <button className="btn sm primary" onClick={() => setReview({})}>
                {t('databases.data.review')}
              </button>
            </div>
          )}

          <div className="tb-foot">
            <button
              className="icon-btn sm"
              aria-label={t('databases.data.prev')}
              title={pageLocked ?? t('databases.data.prev')}
              disabled={dirty || applied.offset === 0 || loading}
              onClick={() => apply({ offset: Math.max(0, applied.offset - applied.limit) })}
            >
              <ChevronLeft size={15} />
            </button>
            <span className="tb-range">
              {rows.length ? t('databases.data.range', { from: from.toLocaleString(), to: to.toLocaleString() }) : t('databases.data.noRows')}
            </span>
            <button
              className="icon-btn sm"
              aria-label={t('databases.data.next')}
              title={pageLocked ?? t('databases.data.next')}
              disabled={dirty || !result?.hasMore || loading}
              onClick={() => apply({ offset: applied.offset + applied.limit })}
            >
              <ChevronRight size={15} />
            </button>
            <select
              className="input tb-pagesize"
              value={applied.limit}
              aria-label={t('databases.data.pageSize')}
              disabled={dirty}
              onChange={(e) => apply({ limit: Number(e.target.value), offset: 0 })}
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {t('databases.data.perPage', { count: n })}
                </option>
              ))}
            </select>
            {count === 'loading' ? (
              <Loader2 size={13} className="spin" />
            ) : count !== null ? (
              <span className="faint">{t('databases.data.total', { count, shown: count.toLocaleString() })}</span>
            ) : (
              <button className="btn sm ghost" onClick={() => void doCount()}>
                {info.rowEstimate && !applied.filters.length && !applied.search
                  ? t('databases.data.estimate', { shown: info.rowEstimate.toLocaleString() })
                  : t('databases.data.count')}
              </button>
            )}
            <span className="spacer" />
            {result?.elapsedMs != null && <span className="faint">{t('databases.view.elapsed', { ms: result.elapsedMs })}</span>}
            <button className={clsx('btn sm ghost', showSql && 'active')} onClick={() => setShowSql((s) => !s)} aria-pressed={showSql}>
              <Code2 size={13} /> {t('databases.data.showQuery')}
            </button>
          </div>
          {showSql && result?.sql && (
            <div className="tb-sql">
              <code className="mono selectable">{result.sql}</code>
              <button className="icon-btn sm" title={t('common.copy')} aria-label={t('common.copy')} onClick={() => void navigator.clipboard?.writeText(result.sql ?? '')}>
                <Copy size={13} />
              </button>
              {isSqlKind(kind) && (
                <button className="btn sm" onClick={() => onOpenQuery(result.sql ?? '')}>
                  {t('databases.data.openInQuery')}
                </button>
              )}
            </div>
          )}
        </>
      )}

      {review && (
        <Modal
          title={t('databases.data.reviewTitle', { count: changes.length })}
          subtitle={label}
          size="lg"
          onClose={() => (review.saving ? undefined : setReview(null))}
          confirm={{
            label: review.saving ? t('databases.data.saving') : t('databases.data.save'),
            disabled: !!review.saving || !!preview.error || changes.length === 0,
            destructive: deleted.size > 0,
            onClick: () => void save()
          }}
        >
          <p className="s-desc">{t('databases.data.reviewBody')}</p>
          {preview.error ? (
            <div className="log-line error">
              <span className="selectable">{preview.error}</span>
            </div>
          ) : (
            <pre className="code-block selectable tb-review">{preview.statements.map((s) => `${s};`).join('\n')}</pre>
          )}
          {review.error && (
            <div className="log-line error">
              <span className="lvl">{t('databases.view.errorLevel')}</span>
              <span className="selectable">{review.error}</span>
            </div>
          )}
        </Modal>
      )}
    </div>
  )
}

/** A row, one field per line: wide tables read and edit here, not by scrolling sideways. */
function RowPanel({
  columns,
  values,
  edits,
  isNew,
  deleted,
  editable,
  onChange,
  onDelete,
  onFollow,
  onClose
}: {
  columns: DbColumn[]
  values: unknown[]
  edits?: Record<string, CellInput>
  isNew: boolean
  deleted: boolean
  editable: boolean
  onChange: (column: string, value: CellInput) => void
  onDelete: () => void
  onFollow: (column: DbColumn, value: unknown) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  return (
    <aside className="tb-row" aria-label={isNew ? t('databases.row.newTitle') : t('databases.row.title')}>
      <div className="tb-row-head">
        <b>{isNew ? t('databases.row.newTitle') : t('databases.row.title')}</b>
        <span className="spacer" />
        {editable && (
          <button className={clsx('btn sm', !deleted && 'danger')} onClick={onDelete}>
            {deleted ? <Undo2 size={13} /> : <Trash2 size={13} />}{' '}
            {isNew ? t('databases.row.remove') : deleted ? t('databases.row.undelete') : t('databases.row.delete')}
          </button>
        )}
        <button className="icon-btn sm" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}>
          <X size={14} />
        </button>
      </div>
      {isNew && <p className="s-desc">{t('databases.row.newHint')}</p>}
      <div className="tb-row-fields">
        {columns.map((c, i) => {
          const changed = edits && c.name in edits
          const value = changed ? edits![c.name] : values[i]
          const text = value === null || value === undefined ? '' : formatDbCell(value)
          const isNull = value === null
          const unset = isNew && value === undefined
          return (
            <div key={c.name} className={clsx('tb-field', changed && 'changed')}>
              <div className="tb-field-label">
                {c.pk && <KeyRound size={11} className="dg-key" />}
                <span className="mono">{c.name}</span>
                <span className="faint mono">{c.type}</span>
                {c.references && value !== null && value !== undefined && !isNew && (
                  <button className="dg-follow" title={t('databases.grid.follow', { table: c.references.table })} onClick={() => onFollow(c, value)}>
                    <ArrowUpRight size={11} />
                  </button>
                )}
                <span className="spacer" />
                {!editable && (
                  <button className="icon-btn sm" aria-label={t('common.copy')} title={t('common.copy')} onClick={() => void navigator.clipboard?.writeText(text)}>
                    <Copy size={12} />
                  </button>
                )}
              </div>
              {editable && !deleted ? (
                <div className="tb-field-edit">
                  <textarea
                    key={`${text}|${String(isNull)}`}
                    className="input mono"
                    rows={text.length > 60 || text.includes('\n') ? 4 : 1}
                    defaultValue={text}
                    spellCheck={false}
                    aria-label={c.name}
                    placeholder={
                      isNull
                        ? t('databases.grid.null')
                        : unset
                          ? c.generated
                            ? t('databases.row.automatic')
                            : c.defaultValue
                              ? t('databases.row.default', { value: c.defaultValue })
                              : c.nullable
                                ? t('databases.grid.null')
                                : ''
                          : ''
                    }
                    onBlur={(e) => {
                      const next = e.target.value
                      // An untouched field of a new row stays out of the INSERT,
                      // so the server's default fills it.
                      if (unset && next === '') return
                      if (!isNull && next === text) return
                      if (isNull && next === '') return
                      onChange(c.name, next)
                    }}
                  />
                  {c.nullable && (
                    <button
                      className={clsx('btn sm ghost', isNull && 'active')}
                      aria-pressed={isNull}
                      title={t('databases.grid.setNull')}
                      onClick={() => onChange(c.name, isNull ? '' : null)}
                    >
                      {t('databases.grid.null')}
                    </button>
                  )}
                </div>
              ) : (
                <pre className={clsx('tb-field-value mono selectable', isNull && 'faint')}>{isNull ? t('databases.grid.null') : value === undefined ? '' : prettyValue(value, text)}</pre>
              )}
            </div>
          )
        })}
      </div>
    </aside>
  )
}

/** JSON written out over lines, so a document in a cell can be read. */
function prettyValue(value: unknown, text: string): string {
  if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof Uint8Array)) {
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return text
    }
  }
  if (typeof value === 'string' && /^[[{]/.test(value.trim())) {
    try {
      return JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      return text
    }
  }
  return text
}

function Structure({
  info,
  kind,
  onOpenTable,
  onFilter
}: {
  info: DbTableInfo
  kind: DbKind
  onOpenTable: (ref: DbObjectRef) => void
  onFilter: (column: string) => void
}): React.JSX.Element {
  const t = useT()
  return (
    <div className="tb-structure">
      <div className="faint tb-structure-meta">
        {t('databases.structure.columns', { count: info.columns.length })}
        {info.rowEstimate !== undefined && ` · ${t('databases.data.estimate', { shown: info.rowEstimate.toLocaleString() })}`}
        {kind === 'mongodb' && ` · ${t('databases.structure.sampled')}`}
      </div>
      <div className="inv-scroll">
        <table className="table inv-table">
          <thead>
            <tr>
              <th>{t('databases.structure.name')}</th>
              <th>{t('databases.structure.type')}</th>
              <th>{t('databases.structure.nullable')}</th>
              <th>{t('databases.structure.default')}</th>
              <th>{t('databases.structure.key')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {info.columns.map((c) => (
              <tr key={c.name}>
                <td className="mono">{c.name}</td>
                <td className="mono faint">{c.type}</td>
                <td>{c.nullable ? t('common.yes') : t('common.no')}</td>
                <td className="mono faint">{c.generated ? t('databases.row.automatic') : (c.defaultValue ?? '')}</td>
                <td>
                  {c.pk && (
                    <span className="chip">
                      <KeyRound size={11} /> {t('databases.structure.primary')}
                    </span>
                  )}
                  {c.references && (
                    <button
                      className="btn sm ghost"
                      onClick={() => onOpenTable({ schema: c.references!.schema, name: c.references!.table })}
                      title={t('databases.grid.follow', { table: c.references.table })}
                    >
                      <ArrowUpRight size={12} /> {objectLabel({ schema: c.references.schema, name: c.references.table }, kind)}.{c.references.column}
                    </button>
                  )}
                </td>
                <td>
                  <button className="btn sm ghost" onClick={() => onFilter(c.name)}>
                    <Filter size={12} /> {t('databases.structure.filterBy')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** The server dropped the connection, as opposed to refusing the question. */
const LOST = /closed state|connection lost|PROTOCOL_CONNECTION_LOST|ECONNRESET|Connection terminated|socket hang up|EPIPE/i

/** A read that failed, said plainly where it can be, with the driver's words under it and a retry. */
function LoadError({ error, onRetry }: { error?: string; onRetry: () => void }): React.JSX.Element {
  const t = useT()
  const lost = LOST.test(error ?? '')
  return (
    <div className="tb-error-box">
      <AlertTriangle size={14} className="tb-error-icon" />
      <div className="tb-error-text">
        <div>{lost ? t('databases.data.connectionLost') : t('databases.data.loadFailed')}</div>
        {error && <div className="mono faint selectable tb-error-detail">{error}</div>}
      </div>
      <button className="btn sm" onClick={onRetry}>
        <RefreshCw size={13} /> {lost ? t('databases.data.reconnect') : t('common.retry')}
      </button>
    </div>
  )
}
