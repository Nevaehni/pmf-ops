// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { SidebarToggle } from '../src/renderer/src/components/layout/SidebarToggle'
import { useApp } from '../src/renderer/src/store/app'

// The one sidebar toggle, in the title bar. It used to sit alone at the top of
// the activity rail, and the Chat had a second one of its own.

beforeEach(() => {
  useApp.setState({ activity: 'connections', sidebarCollapsed: false })
})

describe('SidebarToggle', () => {
  it('hides and shows the sidebar, says which it will do, and names its shortcut', () => {
    render(<SidebarToggle />)
    const btn = screen.getByRole('button', { name: 'Hide the sidebar' })
    expect(btn.getAttribute('title')).toBe('Hide the sidebar (Ctrl+B)')
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(btn)
    expect(useApp.getState().sidebarCollapsed).toBe(true)
    expect(screen.getByRole('button', { name: 'Show the sidebar' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('works the same on the Chat, where the sidebar is the list of chats', () => {
    useApp.setState({ activity: 'chat' })
    render(<SidebarToggle />)
    fireEvent.click(screen.getByRole('button', { name: 'Hide the sidebar' }))
    expect(useApp.getState().sidebarCollapsed).toBe(true)
  })

  it('keeps its place but is out of reach on pages with no sidebar', () => {
    render(<SidebarToggle />)
    for (const page of ['settings', 'ai'] as const) {
      act(() => useApp.setState({ activity: page }))
      expect(screen.queryByRole('button', { name: /sidebar/ })).toBeNull()
      const hidden = document.querySelector('.sidebar-toggle') as HTMLButtonElement
      expect(hidden.style.visibility).toBe('hidden')
      expect(hidden.tabIndex).toBe(-1)
    }
  })
})
