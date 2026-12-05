import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpRight, Ban, KeyRound } from 'lucide-react'
import { formatDbCell } from '../../../../shared/dbCell'
import type { BrowseSort, CellInput, DbColumn } from '../../../../shared/dbBrowse'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'

/**
 * Rows from a database, as a grid a person can read, sort, resize and edit.
 *
 * Used twice: by the Data view, which sorts on the server and edits rows, and
 * by the query editor's results, which sorts what it was given and edits
 * nothing. Only the rows in view are drawn, so ten thousand of them scroll as
 * smoothly as ten.
 */

export interface GridColumn {
  name: string
  type?: string
  pk?: boolean
  references?: DbColumn['references']
}

/** Fixed, so the rows in view can be worked out from the scroll position alone. */
export const ROW_HEIGHT = 30
const OVERSCAN = 12
/** What jsdom and a not-yet-measured pane draw: enough to fill a screen. */
const UNMEASURED_ROWS = 60

export interface DataGridProps {
  columns: GridColumn[]
  rows: unknown[][]
  /** The number the first row is shown as, minus one: 100 on the second page of a hundred. */
  rowOffset?: number
  /** Sorted elsewhere (the server). Without it, a header click sorts the rows given. */
  sort?: BrowseSort | null
  onSort?: (column: string) => void
  /** Rows whose cells have unsaved changes, by row index. */
  edits?: ReadonlyMap<number, Record<string, CellInput>>
  /** Rows marked for deletion. */
  deleted?: ReadonlySet<number>
  /** Rows not in the table yet. */
  added?: ReadonlySet<number>
  /** Present when cells may be edited: double-click a cell to change it. */
  onEdit?: (row: number, column: string, value: CellInput) => void
  /** A row's number was clicked: show it whole. */
  onOpenRow?: (row: number) => void
  selectedRow?: number | null
  /** A foreign-key value was clicked: go to the row it points at. */
  onFollow?: (column: GridColumn, value: unknown) => void
}

/** A starting width from what the column holds: its name, and the first rows' text. */
function initialWidth(name: string, rows: unknown[][], index: number): number {
  let chars = name.length + 2
  for (const r of rows.slice(0, 40)) {
    const v = r[index]
    if (v === null || v === undefined) continue
    chars = Math.max(chars, Math.min(formatDbCell(v).length, 60))
  }
  return Math.max(72, Math.min(380, Math.round(chars * 7.6 + 28)))
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a === null || a === undefined) return 1
  if (b === null || b === undefined) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime()
  const x = formatDbCell(a)
  const y = formatDbCell(b)
  const nx = Number(x)
  const ny = Number(y)
  if (x !== '' && y !== '' && Number.isFinite(nx) && Number.isFinite(ny)) return nx - ny
  return x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' })
}

export function DataGrid({
  columns,
  rows,
  rowOffset = 0,
  sort,
  onSort,
  edits,
  deleted,
  added,
  onEdit,
  onOpenRow,
  selectedRow,
  onFollow
}: DataGridProps): React.JSX.Element {
  const t = useT()
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewHeight, setViewHeight] = useState(0)
  const [widths, setWidths] = useState<number[]>([])
  const [localSort, setLocalSort] = useState<BrowseSort | null>(null)
  const [editing, setEditing] = useState<{ row: number; col: number; value: string } | null>(null)
  const [cell, setCell] = useState<{ row: number; col: number } | null>(null)

  // Widths are worked out again when the columns change, and kept while only
  // the rows do: paging through a table should not make its columns jump.
  const colKey = columns.map((c) => c.name).join('\u0000')
  useEffect(() => {
    setWidths(columns.map((c, i) => initialWidth(c.name, rows, i)))
    setLocalSort(null)
    setEditing(null)
    setCell(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colKey])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    setViewHeight(el.clientHeight)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setViewHeight(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // The order rows are drawn in: as given, or by the column a header click chose.
  const order = useMemo(() => {
    const idx = rows.map((_, i) => i)
    if (onSort || !localSort) return idx
    const c = columns.findIndex((x) => x.name === localSort.column)
    if (c < 0) return idx
    const dir = localSort.dir === 'desc' ? -1 : 1
    return idx.sort((a, b) => dir * compare(rows[a][c], rows[b][c]) || a - b)
  }, [rows, columns, localSort, onSort])

  const shownSort = onSort ? sort : localSort
  const clickSort = (name: string): void => {
    if (onSort) return onSort(name)
    setLocalSort((s) => (s?.column !== name ? { column: name, dir: 'asc' } : s.dir === 'asc' ? { column: name, dir: 'desc' } : null))
  }

  const visible = viewHeight > 0 ? Math.ceil(viewHeight / ROW_HEIGHT) : UNMEASURED_ROWS
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const last = Math.min(order.length, first + visible + OVERSCAN * 2)

  const resize = (index: number) => (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const start = widths[index] ?? 120
    const move = (ev: MouseEvent): void => {
      const w = Math.max(48, Math.min(1200, start + ev.clientX - startX))
      setWidths((ws) => ws.map((x, i) => (i === index ? w : x)))
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const shown = (row: number, col: number): { value: unknown; changed: boolean } => {
    const set = edits?.get(row)
    const name = columns[col]?.name
    if (set && name !== undefined && name in set) return { value: set[name], changed: true }
    return { value: rows[row]?.[col], changed: false }
  }

  const commit = useCallback(
    (value: CellInput): void => {
      if (!editing || !onEdit) return
      const name = columns[editing.col]?.name
      if (name !== undefined) onEdit(editing.row, name, value)
      setEditing(null)
      scroller.current?.focus()
    },
    [editing, onEdit, columns]
  )

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (editing || !cell) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      const v = shown(cell.row, cell.col).value
      void navigator.clipboard?.writeText(v === null || v === undefined ? '' : formatDbCell(v))
      e.preventDefault()
    } else if (e.key === 'Enter' && onEdit && !deleted?.has(cell.row)) {
      const v = shown(cell.row, cell.col).value
      setEditing({ ...cell, value: v === null || v === undefined ? '' : formatDbCell(v) })
      e.preventDefault()
    }
  }

  const total = widths.reduce((a, b) => a + b, 0) + 56

  return (
    <div
      className="dg-scroll"
      ref={scroller}
      tabIndex={0}
      onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
      onKeyDown={onKeyDown}
      role="grid"
      aria-rowcount={rows.length}
      aria-colcount={columns.length}
    >
      <table className="dg" style={{ width: total }}>
        <colgroup>
          <col style={{ width: 56 }} />
          {columns.map((c, i) => (
            <col key={c.name + i} style={{ width: widths[i] ?? 120 }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th className="dg-num">#</th>
            {columns.map((c, i) => {
              const sorted = shownSort?.column === c.name ? shownSort.dir : null
              return (
                <th
                  key={c.name + i}
                  aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'}
                  title={[c.name, c.type, c.pk ? t('databases.grid.primaryKey') : '', c.references ? t('databases.grid.references', { table: c.references.table, column: c.references.column }) : '']
                    .filter(Boolean)
                    .join('\n')}
                >
                  <button className="dg-head" onClick={() => clickSort(c.name)}>
                    <span className="dg-head-name">
                      {c.pk && <KeyRound size={11} className="dg-key" aria-label={t('databases.grid.primaryKey')} />}
                      {c.references && <ArrowUpRight size={11} className="dg-fk" aria-label={t('databases.grid.foreignKey')} />}
                      <span className="dg-ellipsis">{c.name}</span>
                      {sorted === 'asc' && <ArrowUp size={11} />}
                      {sorted === 'desc' && <ArrowDown size={11} />}
                    </span>
                    {c.type && <span className="dg-type">{c.type}</span>}
                  </button>
                  <span className="dg-resize" onMouseDown={resize(i)} role="separator" aria-label={t('databases.grid.resize', { column: c.name })} />
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {first > 0 && (
            <tr aria-hidden className="dg-spacer">
              <td colSpan={columns.length + 1} style={{ height: first * ROW_HEIGHT }} />
            </tr>
          )}
          {order.slice(first, last).map((r) => {
            const gone = deleted?.has(r)
            const isNew = added?.has(r)
            return (
              <tr
                key={r}
                className={clsx(gone && 'dg-deleted', isNew && 'dg-added', selectedRow === r && 'dg-selected')}
                style={{ height: ROW_HEIGHT }}
              >
                <td className="dg-num">
                  {onOpenRow ? (
                    <button className="dg-rownum" onClick={() => onOpenRow(r)} title={t('databases.grid.openRow')}>
                      {isNew ? '+' : rowOffset + r + 1}
                    </button>
                  ) : (
                    rowOffset + r + 1
                  )}
                </td>
                {columns.map((c, ci) => {
                  const { value, changed } = shown(r, ci)
                  const isEditing = editing?.row === r && editing.col === ci
                  const selected = cell?.row === r && cell.col === ci
                  if (isEditing) {
                    return (
                      <td key={ci} className="dg-cell dg-editing">
                        <input
                          className="dg-input"
                          autoFocus
                          value={editing.value}
                          spellCheck={false}
                          aria-label={t('databases.grid.editCell', { column: c.name })}
                          onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commit(editing.value)
                            else if (e.key === 'Escape') {
                              setEditing(null)
                              scroller.current?.focus()
                            }
                          }}
                          onBlur={(e) => {
                            // Leaving the cell for its own NULL button is not leaving it.
                            if ((e.relatedTarget as HTMLElement | null)?.dataset?.dgNull) return
                            commit(editing.value)
                          }}
                        />
                        <button
                          className="dg-null-btn"
                          data-dg-null="1"
                          title={t('databases.grid.setNull')}
                          aria-label={t('databases.grid.setNull')}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => commit(null)}
                        >
                          <Ban size={11} />
                        </button>
                      </td>
                    )
                  }
                  const text = value === null || value === undefined ? '' : formatDbCell(value)
                  return (
                    <td
                      key={ci}
                      className={clsx('dg-cell', changed && 'dg-changed', selected && 'dg-cell-selected')}
                      title={text.length > 40 ? text.slice(0, 2000) : undefined}
                      onClick={() => setCell({ row: r, col: ci })}
                      onDoubleClick={() => {
                        if (!onEdit || gone) return
                        setCell({ row: r, col: ci })
                        setEditing({ row: r, col: ci, value: text })
                      }}
                    >
                      {value === null ? (
                        <span className="dg-null">{t('databases.grid.null')}</span>
                      ) : value === undefined ? (
                        // Not in this row at all (a document without the field): blank, not NULL.
                        <span className="dg-null" />
                      ) : (
                        <span className="dg-value">
                          {c.references && onFollow && !changed ? (
                            <button
                              className="dg-follow"
                              title={t('databases.grid.follow', { table: c.references.table })}
                              onClick={(e) => {
                                e.stopPropagation()
                                onFollow(c, value)
                              }}
                            >
                              <ArrowUpRight size={11} />
                            </button>
                          ) : null}
                          <span className="dg-ellipsis">{text}</span>
                        </span>
                      )}
                    </td>
                  )
                })}
              </tr>
            )
          })}
          {last < order.length && (
            <tr aria-hidden className="dg-spacer">
              <td colSpan={columns.length + 1} style={{ height: (order.length - last) * ROW_HEIGHT }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
