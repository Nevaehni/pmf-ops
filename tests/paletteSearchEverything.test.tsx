// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { CommandPalette } from '../src/renderer/src/components/palette/CommandPalette'
import { useApp } from '../src/renderer/src/store/app'
import { useNav } from '../src/renderer/src/store/nav'

// "The search at the top needs to search through settings options, and
// connections, databases, http: an intelligent search through the whole app."
// So a setting is found by what it does, lands on its own row, and a database
// is found by name and opens; and results stay grouped, best group first.

beforeEach(() => {
  stubBridge({})
  const ws = useApp.getState().activeId()
  useApp.setState({
    activity: 'connections',
    databases: [
      { id: 'db1', workspaceId: ws, name: 'orders-prod', kind: 'postgres', host: '10.0.0.5', port: 5432, username: 'app', database: 'orders' }
    ] as never
  })
  useNav.setState({ settingsSection: 'appearance', settingsJump: null })
})

async function search(query: string): Promise<HTMLElement> {
  const { container } = render(<CommandPalette />)
  await userEvent.type(container.querySelector('input')!, query)
  return container
}

const titles = (c: HTMLElement): string[] =>
  [...c.querySelectorAll('.palette-item .p-title')].map((e) => e.textContent ?? '')
const groups = (c: HTMLElement): string[] => [...c.querySelectorAll('.palette-group')].map((e) => e.textContent ?? '')

describe('the palette searches the whole app', () => {
  it('finds a setting by the words people use for it, and lands on its row', async () => {
    const c = await search('background checking')
    const heading = [...c.querySelectorAll('.palette-group')].find((e) => e.textContent === 'Settings options')
    const hit = heading?.nextElementSibling
    expect(hit?.querySelector('.p-sub')?.textContent, titles(c).join(', ')).toBe('Monitoring')
    await userEvent.click(hit as HTMLElement)
    expect(useApp.getState().activity).toBe('settings')
    expect(useNav.getState().settingsSection).toBe('monitoring')
    expect(useNav.getState().settingsJump).toBeTruthy()
  })

  it('finds a database by name and opens it', async () => {
    const c = await search('orders')
    expect(groups(c)).toContain('Databases')
    const hit = [...c.querySelectorAll('.palette-item')].find((el) => el.querySelector('.p-title')?.textContent === 'orders-prod')
    await userEvent.click(hit as HTMLElement)
    expect(useApp.getState().activity).toBe('databases')
    expect(useApp.getState().activeDatabaseId).toBe('db1')
  })

  it('keeps every group under one heading', async () => {
    const c = await search('s')
    const g = groups(c)
    expect(new Set(g).size).toBe(g.length)
  })

  it('does not list every setting before anything is typed', () => {
    const { container } = render(<CommandPalette />)
    expect(groups(container)).not.toContain('Settings options')
    expect(groups(container)).not.toContain('Databases')
  })
})
