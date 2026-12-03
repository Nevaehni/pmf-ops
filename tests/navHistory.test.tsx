// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { installNavHistory, navBack, navForward } from '../src/renderer/src/lib/navHistory'
import { useApp } from '../src/renderer/src/store/app'
import { useNav, openSettings } from '../src/renderer/src/store/nav'

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const activity = (): string => useApp.getState().activity
let off: () => void = () => {}

beforeEach(() => {
  useApp.getState().setActivity('connections')
  off = installNavHistory()
})
afterEach(() => off())

const mouse = (button: number): void => {
  fireEvent.mouseDown(window, { button })
  fireEvent.mouseUp(window, { button })
}

describe('back and forward', () => {
  it('walk the pages visited with the mouse side buttons', async () => {
    useApp.getState().setActivity('databases')
    await tick()
    useApp.getState().setActivity('vault')
    await tick()
    mouse(3)
    expect(activity()).toBe('databases')
    mouse(3)
    expect(activity()).toBe('connections')
    mouse(4)
    expect(activity()).toBe('databases')
  })

  it('remember the section within a page', async () => {
    openSettings('appearance')
    useApp.getState().setActivity('settings')
    await tick()
    useNav.getState().setSettingsSection('vault' as never)
    await tick()
    expect(navBack()).toBe(true)
    expect(useNav.getState().settingsSection).toBe('appearance')
    expect(activity()).toBe('settings')
    expect(navForward()).toBe(true)
    expect(useNav.getState().settingsSection).toBe('vault')
  })

  it('drop the forward history on a new move, and do nothing past the ends', async () => {
    useApp.getState().setActivity('databases')
    await tick()
    navBack()
    useApp.getState().setActivity('vault')
    await tick()
    expect(navForward()).toBe(false)
    navBack()
    expect(navBack()).toBe(false)
    expect(activity()).toBe('connections')
  })

  it('leave Alt+arrows to a text field, and work with them elsewhere', async () => {
    useApp.getState().setActivity('databases')
    await tick()
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'ArrowLeft', altKey: true })
    expect(activity()).toBe('databases')
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true })
    expect(activity()).toBe('connections')
    input.remove()
  })

  it('wait while a dialog is open', async () => {
    useApp.getState().setActivity('databases')
    await tick()
    const d = document.createElement('div')
    d.setAttribute('role', 'dialog')
    d.setAttribute('aria-modal', 'true')
    document.body.appendChild(d)
    mouse(3)
    expect(activity()).toBe('databases')
    d.remove()
  })
})
