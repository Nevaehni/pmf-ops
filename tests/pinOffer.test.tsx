// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { PinOffer } from '../src/renderer/src/components/vault/PinOffer'
import { takeNewVaultPassword, useVault } from '../src/renderer/src/store/vault'

// A PIN was only offered in Settings › Security, which a new user does not
// visit. Now it is offered once, right after the vault is made, without asking
// for the master password a second time.

function stub(pin: { available: boolean; enabled: boolean }): { pinSet: ReturnType<typeof vi.fn> } {
  const pinSet = vi.fn().mockResolvedValue({ ok: true })
  stubBridge({
    vault: {
      create: vi.fn().mockResolvedValue({ ok: true }),
      status: vi.fn().mockResolvedValue({ exists: true, stage: 'open', unlocked: true, pin }),
      list: vi.fn().mockResolvedValue({ ok: true, entries: [] }),
      pinSet
    }
  })
  return { pinSet }
}

beforeEach(() => {
  useVault.getState().dismissPinOffer()
  useVault.setState({ pin: null })
})

describe('the PIN offer after creating a vault', () => {
  it('is offered, and sets the PIN with the master password just chosen', async () => {
    const { pinSet } = stub({ available: true, enabled: false })
    render(<PinOffer />)
    expect(await useVault.getState().create('correct horse battery')).toBe(true)
    await screen.findByText('Set a PIN for quick unlock?')
    const [pin, confirm] = screen.getAllByPlaceholderText(/PIN/)
    expect(document.activeElement).toBe(pin)
    await userEvent.type(pin, '482916')
    await userEvent.type(confirm, '482916{Enter}')
    await waitFor(() => expect(pinSet).toHaveBeenCalledWith('correct horse battery', '482916'))
    await waitFor(() => expect(useVault.getState().pinOffer).toBe(false))
    expect(takeNewVaultPassword()).toBeNull()
  })

  it('forgets the master password on Not now', async () => {
    const { pinSet } = stub({ available: true, enabled: false })
    render(<PinOffer />)
    await useVault.getState().create('correct horse battery')
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    expect(useVault.getState().pinOffer).toBe(false)
    expect(takeNewVaultPassword()).toBeNull()
    expect(pinSet).not.toHaveBeenCalled()
  })

  it('is not offered where a PIN cannot be used', async () => {
    stub({ available: false, enabled: false })
    render(<PinOffer />)
    await useVault.getState().create('correct horse battery')
    expect(screen.queryByText('Set a PIN for quick unlock?')).toBeNull()
  })
})
