import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpRight, Ban, Copy, Filter, KeyRound, MoveHorizontal } from 'lucide-react'
import { formatDbCell } from '../../../../shared/dbCell'
import type { BrowseSort, CellInput, DbColumn } from '../../../../shared/dbBrowse'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { ContextMenu, type MenuEntry } from '../connections/ContextMenu'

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
/** The row-number column. */
const NUM_WIDTH = 56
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
  /** A header was clicked (no direction: the next in the cycle), or the header menu chose a direction (null: unsorted). */
  onSort?: (column: string, dir?: 'asc' | 'desc' | null) => void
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
  /** What a dragged width is remembered under (a table), for the rest of the session. */
  widthKey?: string
  /** The header menu's Filter entry, where the grid can be filtered. */
  onFilterColumn?: (column: string) => void
}

/** The widest a column is made by fitting it automatically; dragging goes further. */
export const AUTO_MAX = 400
const AUTO_MIN = 64
/** Cell padding (left and right) plus the border. */
const CELL_PAD = 2 * 8 + 1
/** What the key, link and sort icons add to a header, and the follow arrow to a cell. */
const ICON = 15

let measureCtx: CanvasRenderingContext2D | null | undefined
/** The width of `text` in `font`, or a monospace estimate where there is no canvas (tests). */
function textWidth(text: string, font: string, charWidth: number): number {
  if (measureCtx === undefined) {
    // jsdom has a canvas element without a context, and says so on every call.
    const jsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)
    try {
      measureCtx = jsdom ? null : document.createElement('canvas').getContext('2d')
    } catch {
      measureCtx = null
    }
  }
  if (!measureCtx) return text.length * charWidth
  measureCtx.font = font
  return measureCtx.measureText(text).width
}

export interface GridFonts {
  head: string
  cell: string
}

/**
 * The width a column needs: its name, and the widest of the first rows'
 * values, measured in the fonts they are drawn in, with room for the icons
 * beside them. Capped at `max` so one long text column does not push the
 * rest off screen; a person can always drag it wider.
 */
export function fitWidth(column: GridColumn, rows: unknown[][], index: number, fonts: GridFonts | null, max = AUTO_MAX): number {
  const headFont = fonts?.head ?? '600 12px sans-serif'
  const cellFont = fonts?.cell ?? '12px monospace'
  let head = textWidth(column.name, headFont, 7.5) + ICON // room for the sort arrow
  if (column.pk) head += ICON
  if (column.references) head += ICON
  let cell = 0
  for (const r of rows.slice(0, 100)) {
    const v = r[index]
    if (v === null || v === undefined) continue
    const text = formatDbCell(v)
    cell = Math.max(cell, textWidth(text.length > 200 ? text.slice(0, 200) : text, cellFont, 7.3))
    if (cell >= max) break
  }
  if (column.references) cell += ICON
  return Math.round(Math.max(AUTO_MIN, Math.min(max, Math.max(head, cell) + CELL_PAD + 2)))
}

/**
 * Widths a person dragged, per table and column, for as long as the app is
 * open: paging, reloading or reopening the table keeps them.
 */
const dragged = new Map<string, Record<string, number>>()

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
  onFollow,
  widthKey,
  onFilterColumn
}: DataGridProps): React.JSX.Element {
  const t = useT()
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewHeight, setViewHeight] = useState(0)
  const [widths, setWidths] = useState<number[]>([])
  const [localSort, setLocalSort] = useState<BrowseSort | null>(null)
  const [editing, setEditing] = useState<{ row: number; col: number; value: string } | null>(null)
  const [cell, setCell] = useState<{ row: number; col: number } | null>(null)
  const [headMenu, setHeadMenu] = useState<{ col: number; x: number; y: number } | null>(null)

  /** The fonts the header and the cells are drawn in, read from the page. */
  const fonts = useCallback((): GridFonts | null => {
    const el = scroller.current
    if (!el || typeof getComputedStyle !== 'function') return null
    const cs = getComputedStyle(el)
    const mono = cs.getPropertyValue('--font-mono').trim() || 'monospace'
    return { head: `600 ${cs.fontSize} ${cs.fontFamily}`, cell: `${cs.fontSize} ${mono}` }
  }, [])

  const fit = useCallback(
    (i: number, max = AUTO_MAX): number => (columns[i] ? fitWidth(columns[i], rows, i, fonts(), max) : 120),
    [columns, rows, fonts]
  )

  // Widths are worked out again when the columns change, and kept while only
  // the rows do: paging through a table should not make its columns jump. A
  // width somebody dragged wins over the fitted one.
  const colKey = columns.map((c) => c.name).join('\u0000')
  useLayoutEffect(() => {
    const kept = widthKey ? dragged.get(widthKey) : undefined
    setWidths(columns.map((c, i) => kept?.[c.name] ?? fit(i)))
    setLocalSort(null)
    setEditing(null)
    setCell(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colKey, widthKey])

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
  /** A header click: ascending, descending, then back to the table's order. A direction, from the header menu. */
  const sortTo = (name: string, dir?: 'asc' | 'desc' | null): void => {
    if (onSort) return onSort(name, dir)
    setLocalSort((s) => {
      if (dir !== undefined) return dir ? { column: name, dir } : null
      return s?.column !== name ? { column: name, dir: 'asc' } : s.dir === 'asc' ? { column: name, dir: 'desc' } : null
    })
  }

  const visible = viewHeight > 0 ? Math.ceil(viewHeight / ROW_HEIGHT) : UNMEASURED_ROWS
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const last = Math.min(order.length, first + visible + OVERSCAN * 2)

  const setWidth = (index: number, w: number, remember: boolean): void => {
    setWidths((ws) => ws.map((x, i) => (i === index ? w : x)))
    const name = columns[index]?.name
    if (!widthKey || name === undefined) return
    const kept = { ...(dragged.get(widthKey) ?? {}) }
    if (remember) kept[name] = w
    else delete kept[name]
    dragged.set(widthKey, kept)
  }

  const resize = (index: number) => (e: React.MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const start = widths[index] ?? 120
    document.body.classList.add('dg-resizing')
    const move = (ev: MouseEvent): void => setWidth(index, Math.max(48, Math.min(1600, start + ev.clientX - startX)), true)
    const up = (): void => {
      document.body.classList.remove('dg-resizing')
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

  /** Bring a cell into view after the keyboard moved to it. */
  const reveal = (pos: number, col: number): void => {
    const el = scroller.current
    if (!el) return
    const head = ROW_HEIGHT
    const top = pos * ROW_HEIGHT
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight - head) el.scrollTop = top + ROW_HEIGHT - el.clientHeight + head
    const left = NUM_WIDTH + widths.slice(0, col).reduce((a, b) => a + b, 0)
    const right = left + (widths[col] ?? 0)
    if (left - NUM_WIDTH < el.scrollLeft) el.scrollLeft = left - NUM_WIDTH
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (editing || !cell) return
    const pos = order.indexOf(cell.row)
    const move = (dPos: number, col: number): void => {
      const p = Math.max(0, Math.min(order.length - 1, pos + dPos))
      const c = Math.max(0, Math.min(columns.length - 1, col))
      setCell({ row: order[p], col: c })
      reveal(p, c)
      e.preventDefault()
    }
    const page = Math.max(1, visible - 2)
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      const v = shown(cell.row, cell.col).value
      void navigator.clipboard?.writeText(v === null || v === undefined ? '' : formatDbCell(v))
      e.preventDefault()
    } else if (e.key === 'Enter' && onEdit && !deleted?.has(cell.row)) {
      const v = shown(cell.row, cell.col).value
      setEditing({ ...cell, value: v === null || v === undefined ? '' : formatDbCell(v) })
      e.preventDefault()
    } else if (e.key === 'ArrowDown') move(1, cell.col)
    else if (e.key === 'ArrowUp') move(-1, cell.col)
    else if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) move(0, cell.col + 1)
    else if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) move(0, cell.col - 1)
    else if (e.key === 'PageDown') move(page, cell.col)
    else if (e.key === 'PageUp') move(-page, cell.col)
    else if (e.key === 'Home') move(e.ctrlKey || e.metaKey ? -pos : 0, 0)
    else if (e.key === 'End') move(e.ctrlKey || e.metaKey ? order.length : 0, columns.length - 1)
  }

  const headEntries = (i: number): MenuEntry[] => {
    const c = columns[i]
    const sorted = shownSort?.column === c.name ? shownSort.dir : null
    return [
      { label: t('databases.grid.sortAsc'), icon: <ArrowUp size={14} />, checked: sorted === 'asc', onClick: () => sortTo(c.name, 'asc') },
      { label: t('databases.grid.sortDesc'), icon: <ArrowDown size={14} />, checked: sorted === 'desc', onClick: () => sortTo(c.name, 'desc') },
      { label: t('databases.grid.sortNone'), disabled: !sorted, onClick: () => sortTo(c.name, null) },
      ...(onFilterColumn
        ? [{ separator: true, label: '' }, { label: t('databases.grid.filterColumn'), icon: <Filter size={14} />, onClick: () => onFilterColumn(c.name) }]
        : []),
      { separator: true, label: '' },
      { label: t('databases.grid.fitColumn'), icon: <MoveHorizontal size={14} />, onClick: () => setWidth(i, fit(i, 1600), true) },
      {
        label: t('databases.grid.fitAll'),
        onClick: () => {
          if (widthKey) dragged.delete(widthKey)
          setWidths(columns.map((_, j) => fit(j)))
        }
      },
      { separator: true, label: '' },
      { label: t('databases.grid.copyName'), icon: <Copy size={14} />, onClick: () => void navigator.clipboard?.writeText(c.name) }
    ]
  }

  const total = widths.reduce((a, b) => a + b, 0) + NUM_WIDTH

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
      {/* At least as wide as the pane: the last, empty column takes what the
          others leave, so the grid reaches the edge instead of stopping short. */}
      <table className="dg" style={{ width: '100%', minWidth: total }}>
        <colgroup>
          <col style={{ width: NUM_WIDTH }} />
          {columns.map((c, i) => (
            <col key={c.name + i} style={{ width: widths[i] ?? 120 }} />
          ))}
          <col />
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
                  // The type, the key and where it points: on hover and in
                  // Structure, not beside the name. Beside it they took the
                  // room the name needed, and spilled into the next header.
                  title={[c.name, c.type, c.pk ? t('databases.grid.primaryKey') : '', c.references ? t('databases.grid.references', { table: c.references.table, column: c.references.column }) : '']
                    .filter(Boolean)
                    .join('\n')}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setHeadMenu({ col: i, x: e.clientX, y: e.clientY })
                  }}
                >
                  <button className="dg-head" onClick={() => sortTo(c.name)}>
                    {c.pk && <KeyRound size={11} className="dg-key" aria-label={t('databases.grid.primaryKey')} />}
                    {c.references && <ArrowUpRight size={11} className="dg-fk" aria-label={t('databases.grid.foreignKey')} />}
                    <span className="dg-ellipsis">{c.name}</span>
                    {sorted === 'asc' && <ArrowUp size={11} className="dg-sorted" />}
                    {sorted === 'desc' && <ArrowDown size={11} className="dg-sorted" />}
                  </button>
                  <span
                    className="dg-resize"
                    onMouseDown={resize(i)}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      setWidth(i, fit(i, 1600), true)
                    }}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={t('databases.grid.resize', { column: c.name })}
                    title={t('databases.grid.resizeTitle')}
                  />
                </th>
              )
            })}
            <th className="dg-fill" aria-hidden />
          </tr>
        </thead>
        <tbody>
          {first > 0 && (
            <tr aria-hidden className="dg-spacer">
              <td colSpan={columns.length + 2} style={{ height: first * ROW_HEIGHT }} />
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
                  // A tooltip for a value the column cuts off, and only then.
                  const cut = text.length * 7.3 + CELL_PAD + (c.references ? ICON : 0) > (widths[ci] ?? 120)
                  return (
                    <td
                      key={ci}
                      className={clsx('dg-cell', changed && 'dg-changed', selected && 'dg-cell-selected')}
                      title={cut ? text.slice(0, 2000) : undefined}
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
                <td className="dg-fill" aria-hidden />
              </tr>
            )
          })}
          {last < order.length && (
            <tr aria-hidden className="dg-spacer">
              <td colSpan={columns.length + 2} style={{ height: (order.length - last) * ROW_HEIGHT }} />
            </tr>
          )}
        </tbody>
      </table>
      {headMenu && columns[headMenu.col] && (
        <ContextMenu
          x={headMenu.x}
          y={headMenu.y}
          entries={headEntries(headMenu.col)}
          ariaLabel={columns[headMenu.col].name}
          onClose={() => setHeadMenu(null)}
        />
      )}
    </div>
  )
}
