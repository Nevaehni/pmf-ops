// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { DRAG_HOVER_SELECT_MS, TabStrip } from '../src/renderer/src/components/panel/TabStrip'

// The strip's half of tab layouts: a drag resting on a tab selects it, so the
// tab's panel can take the drop; a reorder still ends on the dragged tab; and a
// pane dragged in from outside can land in a gap as a tab of its own.

const items = [
  { id: 'a', title: 'web' },
  { id: 'b', title: 'db' },
  { id: 'c', title: 'cache' }
]
const dt = (): { dataTransfer: Record<string, unknown> } => ({
  dataTransfer: { dropEffect: 'none', effectAllowed: 'all', setData: () => {} }
})

function setup(extra: Partial<React.ComponentProps<typeof TabStrip>> = {}): {
  onSelect: ReturnType<typeof vi.fn>
  onDragHover: ReturnType<typeof vi.fn>
} {
  const onSelect = vi.fn()
  const onDragHover = vi.fn()
  render(
    <TabStrip
      label="Session tabs"
      items={items}
      activeId="a"
      onSelect={onSelect}
      onReorder={() => {}}
      onDragHover={onDragHover}
      {...extra}
    />
  )
  return { onSelect, onDragHover }
}
const tab = (name: string): HTMLElement => screen.getByRole('tab', { name })

afterEach(() => {
  vi.useRealTimers()
})

describe('a drag resting on a tab', () => {
  it('selects it after a moment, not before', () => {
    vi.useFakeTimers()
    const { onDragHover } = setup()
    fireEvent.dragStart(tab('web'), dt())
    fireEvent.dragOver(tab('db'), dt())
    vi.advanceTimersByTime(DRAG_HOVER_SELECT_MS - 1)
    expect(onDragHover).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onDragHover).toHaveBeenCalledWith('b')
  })

  it('starts over when the drag moves on, and not for the dragged or selected tab', () => {
    vi.useFakeTimers()
    const { onDragHover } = setup({ activeId: 'b' })
    fireEvent.dragStart(tab('web'), dt())
    fireEvent.dragOver(tab('cache'), dt())
    vi.advanceTimersByTime(DRAG_HOVER_SELECT_MS / 2)
    fireEvent.dragOver(tab('web'), dt())
    fireEvent.dragOver(tab('db'), dt())
    vi.advanceTimersByTime(DRAG_HOVER_SELECT_MS * 2)
    expect(onDragHover).not.toHaveBeenCalled()
  })

  it('is forgotten when the drag leaves the strip', () => {
    vi.useFakeTimers()
    const { onDragHover } = setup()
    fireEvent.dragStart(tab('web'), dt())
    fireEvent.dragOver(tab('db'), dt())
    fireEvent.dragLeave(screen.getByRole('tablist'), { relatedTarget: document.body })
    vi.advanceTimersByTime(DRAG_HOVER_SELECT_MS * 2)
    expect(onDragHover).not.toHaveBeenCalled()
  })
})

describe('a tab drag', () => {
  it('tells the panel when it starts and ends', () => {
    const onDragStart = vi.fn()
    const onDragEnd = vi.fn()
    setup({ onDragStart, onDragEnd })
    fireEvent.dragStart(tab('db'), dt())
    expect(onDragStart).toHaveBeenCalledWith('b')
    fireEvent.dragEnd(tab('db'), dt())
    expect(onDragEnd).toHaveBeenCalled()
  })

  it('ends a reorder on the dragged tab, whatever it rested on', () => {
    const { onSelect } = setup()
    fireEvent.dragStart(tab('cache'), dt())
    fireEvent.dragOver(tab('web'), dt())
    fireEvent.drop(tab('web'), dt())
    expect(onSelect).toHaveBeenCalledWith('c')
  })
})

describe('a pane dragged in from outside', () => {
  it('lands in the gap it is dropped in, as a tab of its own', () => {
    const externalDrop = vi.fn()
    setup({ externalDrop })
    // jsdom has no layout: three 100px tabs, side by side.
    ;['web', 'db', 'cache'].forEach((name, i) => {
      vi.spyOn(tab(name), 'getBoundingClientRect').mockReturnValue(new DOMRect(i * 100, 0, 100, 30))
    })
    // jsdom has no DragEvent either, so a drag event carries no clientX unless given one.
    const at = (ev: Event): Event => Object.defineProperty(ev, 'clientX', { value: 120 })
    fireEvent(tab('db'), at(createEvent.dragOver(tab('db'), dt())))
    fireEvent(tab('db'), at(createEvent.drop(tab('db'), dt())))
    // Left of db's middle: the gap between web and db.
    expect(externalDrop).toHaveBeenCalledWith(1)
  })

  it('is not taken while nothing droppable is dragged', () => {
    setup({ externalDrop: null, onReorder: undefined })
    const over = fireEvent.dragOver(tab('db'), dt())
    // Not prevented, so the browser refuses the drop.
    expect(over).toBe(true)
  })
})
