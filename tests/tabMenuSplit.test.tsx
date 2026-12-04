// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useApp } from '../src/renderer/src/store/app'
import { WorkspacePanel } from '../src/renderer/src/components/panel/WorkspacePanel'
import type { LocalShell } from '../src/shared/local'

// Right-click a tab: Duplicate opens the same connection in a new tab, and the
// two Split entries open it again inside this one.

vi.mock('../src/renderer/src/components/terminal/TerminalView', async () => {
  const React = await import('react')
  return { TerminalView: () => React.createElement('div', { 'data-term': true }) }
})

const zsh: LocalShell = {
  id: 'win32-pwsh-1a2b3c4d',
  label: 'PowerShell',
  kind: 'posix',
  path: 'C:/pwsh.exe',
  args: [],
  isDefault: true
}

beforeEach(() => {
  useApp.setState({
    tabs: [],
    activeTabId: null,
    tabSession: {},
    tabCwd: {},
    panes: {},
    closedTabs: [],
    servers: [],
    localShells: [zsh],
    activeWorkspaceId: 'ws-default'
  })
  useApp.getState().openLocal(zsh)
})

const s = (): ReturnType<typeof useApp.getState> => useApp.getState()
const tabId = (): string => s().tabs[0].id
const menuItem = (name: string): HTMLButtonElement => screen.getByRole('menuitem', { name }) as HTMLButtonElement

describe('the tab menu', () => {
  it('splits the tab with another session on the same shell', () => {
    render(<WorkspacePanel />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: /PowerShell/ }))
    fireEvent.click(menuItem('Split Horizontally'))
    const tp = s().panes[tabId()]
    expect(tp.panes).toHaveLength(2)
    expect(tp.direction).toBe('h')
    expect(tp.panes[1].target).toEqual(tp.panes[0].target)
    expect(s().tabs).toHaveLength(1)
  })

  it('duplicates it into a new tab', () => {
    render(<WorkspacePanel />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: /PowerShell/ }))
    fireEvent.click(menuItem('Duplicate Tab'))
    expect(s().tabs).toHaveLength(2)
  })

  it('offers no split once the tab is full', () => {
    for (let i = 0; i < 3; i++) s().splitPane(tabId(), 'v')
    render(<WorkspacePanel />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: /PowerShell/ }))
    expect(menuItem('Split Vertically').disabled).toBe(true)
    expect(menuItem('Split Horizontally').disabled).toBe(true)
  })
})

describe('the toolbar', () => {
  const layout = (): HTMLElement => screen.getByRole('button', { name: /^Layout/ })
  // Checkable entries are menuitemcheckbox, the rest menuitem.
  const entry = (name: string): HTMLButtonElement => screen.getByText(name).closest('button') as HTMLButtonElement

  it('puts splitting, tiles and another pane under one Layout menu', () => {
    render(<WorkspacePanel />)
    // One button, not five.
    expect(screen.queryByTitle('Split vertical')).toBeNull()
    fireEvent.click(layout())
    expect(entry('Split vertical')).toBeTruthy()
    expect(entry('Split horizontal')).toBeTruthy()
    expect(entry('Add a pane on the same target')).toBeTruthy()
  })

  it('tiles three panes and more', () => {
    render(<WorkspacePanel />)
    fireEvent.click(layout())
    expect(entry('Tiles').disabled).toBe(true)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    act(() => {
      s().splitPane(tabId(), 'v')
      s().splitPane(tabId(), 'v')
    })
    if (!screen.queryByText('Tiles')) fireEvent.click(layout())
    expect(entry('Tiles').disabled).toBe(false)
    fireEvent.click(entry('Tiles'))
    expect(s().panes[tabId()].direction).toBe('tiles')
  })

  it('names the shortcut of every button that has one', () => {
    render(<WorkspacePanel />)
    expect(screen.getByRole('button', { name: 'Find in terminal' }).title).toMatch(/\(.+\+F\)$/)
    expect(screen.getByRole('button', { name: /AI command helper/ }).title).toMatch(/\(.+\+Space\)$/)
  })
})
