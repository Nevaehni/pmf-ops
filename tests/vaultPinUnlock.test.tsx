// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { VaultUnlockModal } from '../src/renderer/src/components/vault/VaultUnlockModal'
import { VaultPinPreference } from '../src/renderer/src/components/settings/VaultPinPreference'
import { ConnectionTransfer } from '../src/renderer/src/components/settings/ConnectionTransfer'
import { useVaultPrompt } from '../src/renderer/src/store/vaultPrompt'
import { useVault } from '../src/renderer/src/store/vault'
import { useApp } from '../src/renderer/src/store/app'
import type { VaultPinStatus } from '../src/shared/vault'

// The window's half of PIN unlock: the PIN is offered first where one is set,
// the master password is one click away, setting a PIN asks for the master
// password, and so does exporting credentials.

const PIN_ON: VaultPinStatus = { available: true, enabled: true, attemptsLeft: 5 }
const PIN_OFF: VaultPinStatus = { available: true, enabled: false, attemptsLeft: 5 }

function bridge(pin: VaultPinStatus, overrides: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const calls = {
    pinUnlock: vi.fn(async () => ({ ok: true })),
    pinSet: vi.fn(async () => ({ ok: true })),
    unlock: vi.fn(async () => ({ ok: true })),
    export: vi.fn(async () => ({ ok: true, path: 'C:/x/out.json', credentials: 1, vaultEntries: 0, encrypted: true }))
  }
  let current = pin
  stubBridge({
    vault: {
      status: async () => ({ exists: true, unlocked: false, stage: 'locked', entryCount: 0, pin: current }),
      list: async () => ({ ok: true, entries: [] }),
      unlock: calls.unlock,
      pinUnlock: calls.pinUnlock,
      pinSet: calls.pinSet,
      pinDisable: async () => {
        current = PIN_OFF
        return { ok: true }
      },
      ...overrides
    },
    transfer: { export: calls.export }
  })
  return calls
}

beforeEach(() => {
  useVault.setState({ exists: null, unlocked: false, stage: 'locked', busy: false, error: null, pin: null })
  useVaultPrompt.setState({ open: false, reason: '' })
})

describe('the unlock dialog', () => {
  it('asks for the PIN first when one is set, and unlocks with it', async () => {
    const calls = bridge(PIN_ON)
    render(<VaultUnlockModal />)
    useVaultPrompt.setState({ open: true, reason: 'Connecting needs a credential.' })

    const field = await screen.findByLabelText('PIN')
    fireEvent.change(field, { target: { value: '48a29' } })
    // Digits only.
    expect((field as HTMLInputElement).value).toBe('4829')
    fireEvent.click(screen.getByRole('button', { name: /Unlock and continue/ }))
    await waitFor(() => expect(calls.pinUnlock).toHaveBeenCalledWith('4829'))
    expect(calls.unlock).not.toHaveBeenCalled()
    await waitFor(() => expect(useVaultPrompt.getState().open).toBe(false))
  })

  it('switches to the master password on request', async () => {
    const calls = bridge(PIN_ON)
    render(<VaultUnlockModal />)
    useVaultPrompt.setState({ open: true, reason: 'Connecting needs a credential.' })

    fireEvent.click(await screen.findByRole('button', { name: 'Use master password' }))
    const field = screen.getByPlaceholderText('Master password')
    fireEvent.change(field, { target: { value: 'my master password' } })
    fireEvent.click(screen.getByRole('button', { name: /Unlock and continue/ }))
    await waitFor(() => expect(calls.unlock).toHaveBeenCalledWith('my master password'))
    expect(calls.pinUnlock).not.toHaveBeenCalled()
  })

  it('falls back to the master password once the PIN has turned itself off', async () => {
    let pin = PIN_ON
    bridge(PIN_ON, {
      status: async () => ({ exists: true, unlocked: false, stage: 'locked', entryCount: 0, pin }),
      pinUnlock: async () => {
        pin = PIN_OFF
        return { ok: false, pinOff: true, error: 'Too many wrong PINs. PIN unlock is off; use the master password.' }
      }
    })
    render(<VaultUnlockModal />)
    useVaultPrompt.setState({ open: true, reason: 'Connecting needs a credential.' })

    fireEvent.change(await screen.findByLabelText('PIN'), { target: { value: '0000' } })
    fireEvent.click(screen.getByRole('button', { name: /Unlock and continue/ }))
    await screen.findByText(/Too many wrong PINs/)
    await waitFor(() => expect(screen.getByPlaceholderText('Master password')).toBeTruthy())
    expect(screen.queryByLabelText('PIN')).toBeNull()
  })

  it('shows no PIN field when none is set', async () => {
    bridge(PIN_OFF)
    render(<VaultUnlockModal />)
    useVaultPrompt.setState({ open: true, reason: 'Connecting needs a credential.' })
    await screen.findByPlaceholderText('Master password')
    expect(screen.queryByLabelText('PIN')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Use PIN' })).toBeNull()
  })
})

describe('setting a PIN in Settings', () => {
  it('asks for the master password and the PIN twice', async () => {
    const calls = bridge(PIN_OFF)
    await useVault.getState().refresh()
    render(<VaultPinPreference />)

    fireEvent.click(screen.getByRole('button', { name: 'Set PIN' }))
    const save = screen.getByRole('button', { name: 'Save PIN' })
    fireEvent.change(screen.getByLabelText('New PIN (4 to 12 digits)'), { target: { value: '482916' } })
    fireEvent.change(screen.getByLabelText('Confirm PIN'), { target: { value: '482916' } })
    // Not without the master password.
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Master password'), { target: { value: 'my master password' } })
    expect((save as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(save)
    await waitFor(() => expect(calls.pinSet).toHaveBeenCalledWith('my master password', '482916'))
  })

  it('will not save two different PINs', async () => {
    bridge(PIN_OFF)
    await useVault.getState().refresh()
    render(<VaultPinPreference />)
    fireEvent.click(screen.getByRole('button', { name: 'Set PIN' }))
    fireEvent.change(screen.getByLabelText('Master password'), { target: { value: 'my master password' } })
    fireEvent.change(screen.getByLabelText('New PIN (4 to 12 digits)'), { target: { value: '482916' } })
    fireEvent.change(screen.getByLabelText('Confirm PIN'), { target: { value: '482917' } })
    expect(screen.getByText('The PINs do not match.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save PIN' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('turns it off without asking for anything', async () => {
    bridge(PIN_ON)
    await useVault.getState().refresh()
    render(<VaultPinPreference />)
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(useVault.getState().pin?.enabled).toBe(false))
  })
})

describe('exporting credentials', () => {
  it('asks for the master password and sends it with the request', async () => {
    const calls = bridge(PIN_ON)
    useApp.setState({ workspaces: [{ id: 'w1', name: 'Prod' }] as never, isWorkspaceAccessible: () => true })
    render(<ConnectionTransfer />)
    fireEvent.click(screen.getByRole('button', { name: /Export connections/ }))
    await waitFor(() => expect(useVault.getState().exists).toBe(true))

    fireEvent.click(screen.getByRole('switch', { name: /Include credentials/ }))
    const master = screen.getByLabelText('Vault master password')
    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'a sealing passphrase' } })
    fireEvent.change(screen.getByLabelText('Confirm passphrase'), { target: { value: 'a sealing passphrase' } })
    const exportButton = screen.getByRole('button', { name: /^Export$/ })
    expect((exportButton as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(master, { target: { value: 'my master password' } })
    fireEvent.click(exportButton)
    await waitFor(() =>
      expect(calls.export).toHaveBeenCalledWith(
        expect.objectContaining({ withCredentials: true, masterPassword: 'my master password' })
      )
    )
  })
})
