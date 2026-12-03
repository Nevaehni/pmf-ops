// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { WhatsNew } from '../src/renderer/src/components/updates/WhatsNew'
import { useWhatsNew } from '../src/renderer/src/store/whatsNew'
import { useOnboarding } from '../src/renderer/src/store/onboarding'

const notes = vi.fn()

beforeEach(() => {
  localStorage.clear()
  notes.mockReset()
  notes.mockResolvedValue([{ version: '0.1.4', name: 'v0.1.4', body: '## New features\n\n- Faster', url: 'https://github.com/x', publishedAt: null }])
  stubBridge({ updater: { releaseNotes: notes, openReleasePage: vi.fn() } })
  useOnboarding.setState({ setupOpen: false, open: false })
  useWhatsNew.setState({ open: false, from: null, to: null, notes: null, failed: false, automatic: false })
})
afterEach(() => vi.useRealTimers())

describe('after an update', () => {
  it('shows nothing on a fresh install, and records the version', () => {
    useWhatsNew.getState().checkOnLaunch('0.1.4')
    expect(useWhatsNew.getState().open).toBe(false)
    expect(localStorage.getItem('pmf-ops.whatsNew.lastVersion')).toBe('0.1.4')
  })

  it('shows what changed since the version last run, once', async () => {
    localStorage.setItem('pmf-ops.whatsNew.lastVersion', '0.1.2')
    useWhatsNew.getState().checkOnLaunch('0.1.4')
    expect(notes).toHaveBeenCalledWith('0.1.2', '0.1.4')
    render(<WhatsNew />)
    expect(await screen.findByText('Faster')).toBeTruthy()
    expect(screen.getByText('Updated to v0.1.4')).toBeTruthy()
    useWhatsNew.getState().close()
    useWhatsNew.getState().checkOnLaunch('0.1.4')
    expect(useWhatsNew.getState().open).toBe(false)
  })

  it('shows an install set up before this was recorded the version it is on', () => {
    localStorage.setItem('pmf-ops.onboarding.setup', '1')
    useWhatsNew.getState().checkOnLaunch('0.1.4')
    expect(notes).toHaveBeenCalledWith(null, '0.1.4')
  })

  it('waits for another dialog, such as the vault password, to close', async () => {
    vi.useFakeTimers()
    const other = document.createElement('div')
    other.setAttribute('role', 'dialog')
    other.setAttribute('aria-modal', 'true')
    document.body.appendChild(other)
    localStorage.setItem('pmf-ops.whatsNew.lastVersion', '0.1.2')
    useWhatsNew.getState().checkOnLaunch('0.1.4')
    render(<WhatsNew />)
    expect(screen.queryByText('Updated to v0.1.4')).toBeNull()
    other.remove()
    await act(async () => {
      vi.advanceTimersByTime(1100)
    })
    expect(screen.getByText('Updated to v0.1.4')).toBeTruthy()
  })

  it('points at GitHub when the notes cannot be fetched', async () => {
    notes.mockResolvedValue(null)
    useWhatsNew.getState().show(null, '0.1.4')
    render(<WhatsNew />)
    expect(await screen.findByText(/could not be fetched/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Open on GitHub/ })).toBeTruthy()
  })
})

describe('the layout of the notes', () => {
  const body = [
    'Since v0.1.2: 1 new feature, 1 fix.',
    '',
    '## New features',
    '',
    '- **VPN:** Edit a profile in one click ([aaaaaaa](https://github.com/Nevaehni/pmf-ops/commit/aaaaaaa))',
    '  The profile form lists the servers as rows.',
    '',
    '## Fixes',
    '',
    '- A fix ([bbbbbbb](https://github.com/Nevaehni/pmf-ops/commit/bbbbbbb))'
  ].join('\n')

  it('shows each entry as a title with its description under it, and the counts as chips', async () => {
    notes.mockResolvedValue([{ version: '0.1.3', name: 'v0.1.3', body, url: 'https://github.com/x', publishedAt: null }])
    useWhatsNew.getState().show('0.1.2', '0.1.3')
    render(<WhatsNew />)
    expect(await screen.findByText('Edit a profile in one click')).toBeTruthy()
    expect(screen.getByText('The profile form lists the servers as rows.')).toBeTruthy()
    expect(screen.getByText('1 new feature')).toBeTruthy()
    expect(screen.getByText('1 fix')).toBeTruthy()
    expect(screen.getByText('VPN')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'aaaaaaa' })).toBeTruthy()
  })

  it('folds every release but the newest when several are shown', async () => {
    notes.mockResolvedValue([
      { version: '0.1.4', name: 'v0.1.4', body, url: 'https://github.com/x', publishedAt: null },
      { version: '0.1.3', name: 'v0.1.3', body: '## Fixes\n\n- Older fix', url: 'https://github.com/x', publishedAt: null }
    ])
    useWhatsNew.getState().show('0.1.2', '0.1.4')
    render(<WhatsNew />)
    expect(await screen.findByText('Edit a profile in one click')).toBeTruthy()
    expect(screen.queryByText('Older fix')).toBeNull()
    act(() => screen.getByRole('button', { name: /v0\.1\.3/ }).click())
    expect(screen.getByText('Older fix')).toBeTruthy()
  })
})
