// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ShortcutManager } from '../src/renderer/src/components/settings/ShortcutManager'
import { useApp } from '../src/renderer/src/store/app'

const names = (): string[] => [...document.querySelectorAll('.sc-name')].map((e) => e.firstChild?.textContent ?? '')

describe('the shortcuts page', () => {
  it('shows each group once, and filters by name', () => {
    render(<ShortcutManager />)
    const titles = [...document.querySelectorAll('.sc-group-title')].map((e) => e.textContent)
    expect(new Set(titles).size).toBe(titles.length)

    fireEvent.change(screen.getByPlaceholderText('Search by name or keys'), { target: { value: 'close tab' } })
    expect(names()).toContain('Close Tab')
    expect(names()).not.toContain('New Server')
  })

  it('lists only changed shortcuts under Changed', () => {
    useApp.getState().resetShortcuts()
    useApp.getState().setShortcut('settings', 'Ctrl+Alt+S')
    render(<ShortcutManager />)
    fireEvent.click(screen.getByRole('radio', { name: 'Changed' }))
    expect(names()).toEqual(['Open Settings'])
  })
})
