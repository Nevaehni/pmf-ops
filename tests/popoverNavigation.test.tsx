// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import './setup/renderer'
import { Popover } from '../src/renderer/src/components/common/Popover'
import { useApp } from '../src/renderer/src/store/app'

// A page stays mounted, hidden, when another is shown. A popover opened on it
// must not stay on screen over the next page when the page is changed without
// a press outside it: a shortcut, the command palette.

const anchor = { left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10, x: 10, y: 10, toJSON: () => ({}) } as DOMRect

describe('a popover', () => {
  it('closes when the page changes', () => {
    useApp.setState({ activity: 'monitor' })
    const onClose = vi.fn()
    render(
      <Popover anchor={anchor} open onClose={onClose} ariaLabel="Move">
        <button>Databases</button>
      </Popover>
    )
    expect(screen.getByRole('dialog', { name: 'Move' })).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    act(() => useApp.getState().setActivity('http'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stays open while the page does not change', () => {
    useApp.setState({ activity: 'http' })
    const onClose = vi.fn()
    const { rerender } = render(
      <Popover anchor={anchor} open onClose={onClose}>
        <span>x</span>
      </Popover>
    )
    rerender(
      <Popover anchor={anchor} open onClose={() => onClose()}>
        <span>y</span>
      </Popover>
    )
    expect(onClose).not.toHaveBeenCalled()
  })
})
