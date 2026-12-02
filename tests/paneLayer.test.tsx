// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useApp } from '../src/renderer/src/store/app'
import { usePaneDrag } from '../src/renderer/src/store/paneDrag'
import { PaneGrid, nearestEdge } from '../src/renderer/src/components/panel/PaneGrid'
import { PaneLayer } from '../src/renderer/src/components/panel/PaneLayer'
import { SnapOverlay } from '../src/renderer/src/components/panel/SnapOverlay'
import type { Server } from '../src/renderer/src/types'

// A terminal is its session: remounting one is a new xterm and a new shell,
// and whatever ran in the old one is gone. These pin that moving a pane, to
// another tab or out into its own, moves the SAME terminal.

const life = vi.hoisted(() => ({ mounts: [] as string[], unmounts: [] as string[] }))

vi.mock('../src/renderer/src/components/terminal/TerminalView', async () => {
  const React = await import('react')
  function TerminalView({ tabId }: { tabId?: string }): React.ReactElement {
    React.useEffect(() => {
      life.mounts.push(tabId ?? '')
      return () => void life.unmounts.push(tabId ?? '')
    }, [tabId])
    return React.createElement('div', { 'data-term': tabId })
  }
  return { TerminalView }
})

const server = (id: string, name: string): Server => ({
  id,
  workspaceId: 'ws-default',
  folderId: null,
  name,
  host: `${id}.example.test`,
  port: 22,
  username: 'root',
  auth: 'key',
  status: 'offline',
  tags: [],
  favorite: false,
  os: 'Linux',
  route: [],
  vpnProfileId: null
})

beforeEach(() => {
  life.mounts.length = 0
  life.unmounts.length = 0
  useApp.setState({
    tabs: [],
    activeTabId: null,
    tabSession: {},
    tabCwd: {},
    panes: {},
    closedTabs: [],
    servers: [server('s1', 'web'), server('s2', 'db')],
    activeWorkspaceId: 'ws-default'
  })
})

const s = (): ReturnType<typeof useApp.getState> => useApp.getState()
const open = (serverId: string): string => {
  s().newSession(serverId)
  return s().activeTabId!
}
const panesOf = (tabId: string): string[] => s().panes[tabId].panes.map((p) => p.id)
const dt = (): { dataTransfer: Record<string, unknown> } => ({
  dataTransfer: { dropEffect: 'none', effectAllowed: 'all', setData: () => {} }
})

/** Every tab's grid, as WorkspacePanel lays them out, and the one layer. */
function Panel(): React.JSX.Element {
  const tabs = useApp((st) => st.tabs)
  const panes = useApp((st) => st.panes)
  return (
    <>
      {tabs.map((t) => (
        <div key={t.id} data-tab={t.id}>
          {panes[t.id] && <PaneGrid tabId={t.id} tp={panes[t.id]} />}
        </div>
      ))}
      <PaneLayer />
    </>
  )
}

const term = (c: HTMLElement, paneId: string): Element | null => c.querySelector(`[data-term="${paneId}"]`)

describe('moving a pane keeps its terminal', () => {
  it('when its tab is dropped onto another', () => {
    const a = open('s1')
    const b = open('s2')
    const [pa] = panesOf(a)
    const { container } = render(<Panel />)
    expect(life.mounts.sort()).toEqual([pa, ...panesOf(b)].sort())
    const node = term(container, pa)

    act(() => void s().movePanes({ tabId: a }, b, 'v', 'end'))

    expect(life.unmounts).toEqual([])
    expect(life.mounts).toHaveLength(2)
    expect(term(container, pa)).toBe(node)
    expect(container.querySelector(`[data-tab="${b}"]`)!.contains(node)).toBe(true)
  })

  it('when it is taken out into a tab of its own, and back', () => {
    const a = open('s1')
    s().splitPane(a, 'v')
    const [, p2] = panesOf(a)
    const { container } = render(<Panel />)
    const node = term(container, p2)

    act(() => s().detachPane(a, p2))
    const own = s().activeTabId!
    expect(container.querySelector(`[data-tab="${own}"]`)!.contains(node)).toBe(true)

    act(() => void s().movePanes({ tabId: own }, a, 'h', 'start'))
    expect(container.querySelector(`[data-tab="${a}"]`)!.contains(node)).toBe(true)
    expect(life.unmounts).toEqual([])
  })

  it('when the panes of a tab are rearranged or tiled', () => {
    const a = open('s1')
    s().splitPane(a, 'v')
    s().splitPane(a, 'v')
    const [p1, , p3] = panesOf(a)
    render(<Panel />)
    act(() => s().dropPaneOnPane(a, p3, p1, 'top'))
    act(() => s().setPaneLayout(a, 'tiles'))
    expect(life.unmounts).toEqual([])
  })

  it('and closing the pane still ends it', () => {
    const a = open('s1')
    s().splitPane(a, 'v')
    const [, p2] = panesOf(a)
    render(<Panel />)
    act(() => s().closePane(a, p2))
    expect(life.unmounts).toEqual([p2])
  })

  it('and no terminal starts before its tab has a grid on the page', () => {
    open('s1')
    render(<PaneLayer />)
    expect(life.mounts).toEqual([])
  })
})

describe('dragging a pane within its tab', () => {
  it('drops it against the edge the pointer is nearest', () => {
    expect(nearestEdge(0.1, 0.5)).toBe('left')
    expect(nearestEdge(0.9, 0.5)).toBe('right')
    expect(nearestEdge(0.5, 0.05)).toBe('top')
    expect(nearestEdge(0.5, 0.95)).toBe('bottom')
  })

  it('shows drop zones on the other panes only, and moves it on a drop', () => {
    const a = open('s1')
    s().splitPane(a, 'v')
    const [p1, p2] = panesOf(a)
    render(<Panel />)
    const grips = screen.getAllByRole('button', { name: /Drag to move/ })
    expect(grips).toHaveLength(2)

    fireEvent.dragStart(grips[1], dt())
    expect(usePaneDrag.getState().drag).toEqual({ kind: 'pane', tabId: a, paneId: p2 })
    const zones = screen.getAllByTestId('pane-drop')
    expect(zones).toHaveLength(1)

    // jsdom has no layout, so the zone reads as having no size: 'right'.
    fireEvent.drop(zones[0], dt())
    expect(panesOf(a)).toEqual([p1, p2])
    expect(usePaneDrag.getState().drag).toBeNull()
  })
})

describe('the layout chooser on another tab', () => {
  it('offers side by side and stacked for two sessions, and merges on a drop', () => {
    const a = open('s1')
    const b = open('s2')
    const [pa] = panesOf(a)
    const [pb] = panesOf(b)
    usePaneDrag.setState({ drag: { kind: 'tab', tabId: a } })
    render(<SnapOverlay targetTabId={b} />)

    expect(screen.getByText('Side by side')).toBeTruthy()
    expect(screen.getByText('Stacked')).toBeTruthy()
    // Two tiles are two panes side by side, so it waits for a third.
    expect(screen.queryByTestId('snap-tiles')).toBeNull()

    fireEvent.dragOver(screen.getByTestId('snap-h-start'), dt())
    fireEvent.drop(screen.getByTestId('snap-h-start'), dt())
    expect(panesOf(b)).toEqual([pa, pb])
    expect(s().panes[b].direction).toBe('h')
    expect(usePaneDrag.getState().drag).toBeNull()
  })

  it('offers tiles from three sessions', () => {
    const a = open('s1')
    const b = open('s2')
    s().splitPane(b, 'v')
    usePaneDrag.setState({ drag: { kind: 'tab', tabId: a } })
    render(<SnapOverlay targetTabId={b} />)
    fireEvent.drop(screen.getByTestId('snap-tiles'), dt())
    expect(s().panes[b]).toMatchObject({ direction: 'tiles' })
    expect(panesOf(b)).toHaveLength(3)
  })

  it('says the tab is full rather than offering a drop it would refuse', () => {
    const a = open('s1')
    const b = open('s2')
    for (let i = 0; i < 3; i++) s().splitPane(b, 'v')
    usePaneDrag.setState({ drag: { kind: 'tab', tabId: a } })
    render(<SnapOverlay targetTabId={b} />)
    expect(screen.getByText('This tab is full: 4 sessions at most.')).toBeTruthy()
    expect(screen.queryByTestId('snap-v-start')).toBeNull()
  })

  it('stays away from the tab being dragged', () => {
    const a = open('s1')
    usePaneDrag.setState({ drag: { kind: 'tab', tabId: a } })
    const { container } = render(<SnapOverlay targetTabId={a} />)
    expect(container.innerHTML).toBe('')
  })
})
