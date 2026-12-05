import { useCallback, useRef, useState } from 'react'

/**
 * Selecting several rows of a list, the way every file manager does:
 * Ctrl (Cmd on macOS) and a click adds or removes one row, Shift and a click
 * selects every row between the last one clicked and this one, a plain click
 * selects nothing and does what a click on that row always did.
 *
 * "Between" means on screen. The order is read from the rows themselves (each
 * carries `data-select-id`), so a folded folder's rows are not swept into a
 * range nobody could see, and a list drawn in a different order than it is
 * stored needs no second copy of that order to keep in step.
 */

export interface SelectGesture {
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/** Whether a click was a selection gesture rather than an ordinary click. */
export const isSelectGesture = (e: SelectGesture): boolean => e.ctrlKey || e.metaKey || e.shiftKey

/**
 * The selection after a click on `id`.
 *
 * @param order the selectable rows, top to bottom
 * @param anchor the row the last plain or Ctrl click was on, where a Shift range starts
 */
export function nextSelection(
  prev: ReadonlySet<string>,
  anchor: string | null,
  id: string,
  order: readonly string[],
  e: SelectGesture
): { selected: Set<string>; anchor: string | null } {
  if (e.shiftKey) {
    const from = anchor !== null ? order.indexOf(anchor) : -1
    const to = order.indexOf(id)
    if (from < 0 || to < 0) return { selected: new Set([...prev, id]), anchor: id }
    const [a, b] = from < to ? [from, to] : [to, from]
    // Ctrl+Shift adds the range to what is there; Shift alone replaces it.
    const base = e.ctrlKey || e.metaKey ? [...prev] : []
    return { selected: new Set([...base, ...order.slice(a, b + 1)]), anchor }
  }
  if (e.ctrlKey || e.metaKey) {
    const next = new Set(prev)
    // The first Ctrl click on a list with nothing selected also keeps the row
    // the person was on, if a plain click had made it the anchor: that is the
    // row they think of as already chosen.
    if (next.size === 0 && anchor !== null && anchor !== id && order.includes(anchor)) next.add(anchor)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return { selected: next, anchor: id }
  }
  return { selected: new Set(), anchor: id }
}

export interface MultiSelect {
  selected: ReadonlySet<string>
  /** Handle a click on a row. True when it was a selection gesture, and the row should not open. */
  click: (id: string, e: SelectGesture) => boolean
  selectAll: () => void
  clear: () => void
  set: (ids: Iterable<string>) => void
  /** The selected ids in the order they are on screen, then any not on screen. */
  ordered: () => string[]
}

export function useMultiSelect(container: React.RefObject<HTMLElement | null>): MultiSelect {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const anchor = useRef<string | null>(null)
  const selectedRef = useRef(selected)
  selectedRef.current = selected

  const order = useCallback((): string[] => {
    const els = container.current?.querySelectorAll<HTMLElement>('[data-select-id]') ?? []
    return [...new Set([...els].map((el) => el.dataset.selectId ?? '').filter(Boolean))]
  }, [container])

  const click = useCallback(
    (id: string, e: SelectGesture): boolean => {
      const r = nextSelection(selectedRef.current, anchor.current, id, order(), e)
      anchor.current = r.anchor
      if (!isSelectGesture(e)) {
        if (selectedRef.current.size) setSelected(new Set())
        return false
      }
      setSelected(r.selected)
      return true
    },
    [order]
  )

  const selectAll = useCallback(() => setSelected(new Set(order())), [order])
  const clear = useCallback(() => setSelected((s) => (s.size ? new Set() : s)), [])
  const set = useCallback((ids: Iterable<string>) => setSelected(new Set(ids)), [])
  const ordered = useCallback((): string[] => {
    const on = order().filter((id) => selectedRef.current.has(id))
    return [...on, ...[...selectedRef.current].filter((id) => !on.includes(id))]
  }, [order])

  return { selected, click, selectAll, clear, set, ordered }
}

/**
 * A drag picture that says how many are moving, for a drag that carries a
 * selection rather than the one row under the pointer.
 */
export function setCountDragImage(e: React.DragEvent, label: string): void {
  const el = document.createElement('div')
  el.className = 'drag-count'
  el.textContent = label
  document.body.appendChild(el)
  e.dataTransfer.setDragImage(el, 12, 12)
  // The image is captured synchronously; the element is only needed until then.
  setTimeout(() => el.remove(), 0)
}
