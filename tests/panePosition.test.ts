import { describe, expect, it } from 'vitest'
import { arrangementName, panePosition } from '../src/shared/panePosition'
import { formatTerminalList, type BridgeTerminal } from '../src/main/services/terminalBridge'

describe('panePosition', () => {
  it('names panes along each axis', () => {
    expect(panePosition('v', 1, 0)).toBe('whole tab')
    expect(panePosition('v', 2, 1)).toBe('right')
    expect(panePosition('h', 2, 0)).toBe('top')
    expect(panePosition('v', 3, 1)).toBe('middle')
  })

  it('tiles only from three panes, with the third taking the left column', () => {
    expect(panePosition('tiles', 2, 0)).toBe('left')
    expect(panePosition('tiles', 3, 0)).toBe('left')
    expect(panePosition('tiles', 3, 2)).toBe('bottom right')
    expect(panePosition('tiles', 4, 2)).toBe('bottom left')
  })

  it('falls back to a count rather than guessing', () => {
    expect(panePosition('v', 6, 4)).toBe('pane 5 of 6')
  })

  it('describes the arrangement', () => {
    expect(arrangementName('v', 2)).toBe('2 panes, side by side')
    expect(arrangementName('h', 2)).toBe('2 panes, one above the other')
    expect(arrangementName('tiles', 2)).toBe('2 panes, side by side')
    expect(arrangementName('tiles', 4)).toBe('4 panes, tiled')
  })
})

describe('formatTerminalList', () => {
  const base = { live: true, busy: false, active: false }
  const names: Record<string, string> = { a: 'Web01', b: 'Db01' }
  const nameOf = (id: string): string | null => names[id] ?? null

  it('groups split panes under one numbered tab with their positions', () => {
    const all: BridgeTerminal[] = [
      { ...base, terminal: 't1', tab: 'Web01', tabId: 'T', serverId: 'a', tabShown: true, panes: 2, pane: 1, arrangement: 'v', position: 'left' },
      { ...base, terminal: 't2', tab: 'Web01', tabId: 'T', serverId: 'b', tabShown: true, active: true, focused: true, panes: 2, pane: 2, arrangement: 'v', position: 'right' }
    ]
    expect(formatTerminalList(all, nameOf)).toBe(
      [
        'Open terminals, by tab:',
        '- Tab 1 (2 panes, side by side; the tab on screen):',
        '  - t1: Web01, left pane (connected)',
        '  - t2: Db01, right pane (connected, focused in its tab, the user is looking at it)'
      ].join('\n')
    )
  })

  it('leaves out servers outside the session and never prints a tab title', () => {
    const all: BridgeTerminal[] = [
      { ...base, terminal: 'x', tab: 'Hidden01', tabId: 'H', serverId: 'zzz', panes: 2, pane: 1, arrangement: 'h', position: 'top' },
      { ...base, terminal: 'y', tab: 'Hidden01', tabId: 'H', serverId: 'a', panes: 2, pane: 2, arrangement: 'h', position: 'bottom', poppedOut: true }
    ]
    const out = formatTerminalList(all, nameOf)
    expect(out).not.toContain('Hidden01')
    expect(out).not.toContain('x:')
    expect(out).toContain('- Tab 1 (2 panes, one above the other; popped out into its own window):')
    expect(out).toContain('  - y: Web01, bottom pane (connected)')
  })

  it('says so when nothing is visible', () => {
    expect(formatTerminalList([], nameOf)).toMatch(/^No terminal/)
  })
})
