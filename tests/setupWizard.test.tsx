// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { SetupCard } from '../src/renderer/src/components/onboarding/SetupCard'
import { useApp } from '../src/renderer/src/store/app'
import { useOnboarding } from '../src/renderer/src/store/onboarding'
import { MODULES, defaultModuleState, moduleEnabled } from '../src/shared/modules'

/**
 * The first run: one screen, three roles.
 *
 * tests/setupQuestions.test.ts pins what each role turns on. These pin the
 * screen: that it asks only the one thing, that Default is what a reader who
 * presses Enter gets, and that it says the choice can be changed and where.
 */

beforeEach(() => {
  useOnboarding.setState({ setupOpen: true, open: false })
  useApp.getState().setSettings({ modules: defaultModuleState(), hiddenRail: [] })
})

/** What a no-read commit is allowed to have turned on. */
function expectReadOnlyDefaults(): void {
  const modules = useApp.getState().settings.modules
  expect(moduleEnabled(modules, 'docker')).toBe(true)
  for (const m of MODULES) {
    if (m.surface === 'operate') expect(moduleEnabled(modules, m.id)).toBe(false)
  }
  expect(moduleEnabled(modules, 'inventory')).toBe(false)
  expect(moduleEnabled(modules, 'posture')).toBe(false)
  expect(useApp.getState().settings.hiddenRail).toEqual([])
}

describe('the first screen', () => {
  it('offers exactly three roles, with Default chosen', () => {
    render(<SetupCard />)
    const roles = screen.getAllByRole('radio')
    expect(roles.map((r) => r.querySelector('.setup-persona-title')?.textContent)).toEqual([
      'Software engineer',
      'Network engineer',
      'Default'
    ])
    expect(roles[2].getAttribute('aria-checked')).toBe('true')
  })

  it('says what each role puts on the rail', () => {
    render(<SetupCard />)
    const [software, network, all] = screen.getAllByRole('radio').map((r) => r.querySelector('.setup-role-shows')?.textContent ?? '')
    expect(software).toBe('Connections · Databases · Tunnels & VPN · HTTP Client · Containers · Sync · Vault · Chat · AI & MCP')
    expect(network).toBe('Connections · Databases · Tunnels & VPN · Monitoring · Operations · Vault · Chat · AI & MCP')
    expect(all).toBe('Everything')
  })

  it('says it is not permanent, and where to change it', () => {
    render(<SetupCard />)
    expect(document.body.textContent).toMatch(/not permanent/i)
    expect(document.body.textContent).toContain('Settings › Modules')
  })

  it('takes focus on the question, so Enter answers it', () => {
    render(<SetupCard />)
    expect(document.activeElement?.id).toBe('setup-title')
  })
})

describe('committing', () => {
  it('commits Default on Enter, with nothing that writes to a server', () => {
    render(<SetupCard />)
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(useOnboarding.getState().setupOpen).toBe(false)
    expectReadOnlyDefaults()
  })

  it('commits Default on Escape too', () => {
    render(<SetupCard />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useOnboarding.getState().setupOpen).toBe(false)
    expectReadOnlyDefaults()
  })

  it('applies the role picked, rail and modules, and opens the walkthrough', async () => {
    render(<SetupCard />)
    await userEvent.click(screen.getByRole('radio', { name: /Software engineer/ }))
    await userEvent.click(screen.getByRole('button', { name: /Get started|Start/ }))
    const s = useApp.getState().settings
    expect(s.hiddenRail).toEqual(['monitor', 'operations'])
    expect(moduleEnabled(s.modules, 'docker')).toBe(true)
    expect(moduleEnabled(s.modules, 'kubernetes')).toBe(false)
    expect(useOnboarding.getState().setupOpen).toBe(false)
    expect(useOnboarding.getState().open).toBe(true)
  })

  it('turns on the Operations tools only for the role that asked for Operations', async () => {
    render(<SetupCard />)
    await userEvent.click(screen.getByRole('radio', { name: /Network engineer/ }))
    await userEvent.click(screen.getByRole('button', { name: /Get started|Start/ }))
    const s = useApp.getState().settings
    expect(s.hiddenRail).toEqual(['http'])
    expect(moduleEnabled(s.modules, 'broadcast')).toBe(true)
    expect(moduleEnabled(s.modules, 'inventory')).toBe(true)
  })

  it('Skip leaves with Default and no walkthrough', async () => {
    render(<SetupCard />)
    await userEvent.click(screen.getByRole('radio', { name: /Network engineer/ }))
    await userEvent.click(screen.getByRole('button', { name: /Skip/ }))
    expect(useOnboarding.getState().setupOpen).toBe(false)
    expect(useOnboarding.getState().open).toBe(false)
    expectReadOnlyDefaults()
  })
})
