// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { VaultView } from '../src/renderer/src/components/vault/VaultView'
import { useVault } from '../src/renderer/src/store/vault'

// The tags field re-joined the parsed list on every keystroke, so the comma
// that starts a second tag vanished the moment it was typed.

describe('the tags field', () => {
  it('keeps a typed comma so a second tag can follow', async () => {
    const entry = {
      id: 'k1',
      name: 'deploy key',
      kind: 'sshkey' as const,
      url: '',
      username: '',
      password: '',
      notes: '',
      tags: [],
      fields: [],
      createdAt: '',
      updatedAt: ''
    }
    stubBridge({
      vault: {
        status: async () => ({ exists: true, unlocked: true, stage: 'open' }),
        list: async () => ({ ok: true, entries: [entry] }),
        bioSupport: async () => ({ available: false, kind: 'none' }),
        bioEnabled: async () => false,
        bioScope: async () => null
      }
    } as never)
    const updateEntry = vi.fn(async () => true)
    useVault.setState({ exists: true, unlocked: true, stage: 'open', entries: [entry], selectedId: 'k1', updateEntry } as never)
    render(<VaultView />)

    const input = (await waitFor(() => screen.getByPlaceholderText('prod, aws'))) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'prod,' } })
    expect(input.value).toBe('prod,')
    fireEvent.change(input, { target: { value: 'prod, aws' } })
    expect(input.value).toBe('prod, aws')
    // Nothing is written while typing; Save writes the whole draft.
    expect(updateEntry).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(updateEntry).toHaveBeenCalled())
    expect(updateEntry).toHaveBeenLastCalledWith('k1', expect.objectContaining({ tags: ['prod', 'aws'] }))
  })
})

describe('editing an entry', () => {
  const entry = {
    id: 'k1',
    name: 'deploy key',
    kind: 'sshkey' as const,
    url: '',
    username: '',
    password: 'pass1',
    privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
    notes: '',
    tags: [],
    fields: [],
    createdAt: '',
    updatedAt: ''
  }
  const setup = (patch: Record<string, unknown> = {}) => {
    stubBridge({
      vault: {
        status: async () => ({ exists: true, unlocked: true, stage: 'open' }),
        list: async () => ({ ok: true, entries: [entry] }),
        bioSupport: async () => ({ available: false, kind: 'none' }),
        bioEnabled: async () => false,
        bioScope: async () => null
      }
    } as never)
    const updateEntry = vi.fn(async () => true)
    const createEntry = vi.fn(async () => 'k2')
    useVault.setState({ exists: true, unlocked: true, stage: 'open', entries: [entry], selectedId: 'k1', draftNew: null, updateEntry, createEntry, ...patch } as never)
    render(<VaultView />)
    return { updateEntry, createEntry }
  }

  it('puts a typo back on Cancel, and saves nothing', async () => {
    const { updateEntry } = setup()
    const name = (await waitFor(() => screen.getByDisplayValue('deploy key'))) as HTMLInputElement
    fireEvent.change(name, { target: { value: 'deploy kye' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(name.value).toBe('deploy key')
    expect(updateEntry).not.toHaveBeenCalled()
  })

  it('hides a saved private key until asked', async () => {
    setup()
    await waitFor(() => screen.getByDisplayValue('deploy key'))
    expect(screen.queryByDisplayValue(/BEGIN OPENSSH/)).toBeNull()
  })

  it('shows the private key while a new entry is typed, and creates it only on Create', async () => {
    const { createEntry } = setup({ entries: [], selectedId: null })
    await useVault.getState().addEntry('sshkey')
    const key = (await waitFor(() => screen.getByPlaceholderText(/BEGIN OPENSSH PRIVATE KEY/))) as HTMLTextAreaElement
    fireEvent.change(key, { target: { value: 'secret-key-material' } })
    expect(key.value).toBe('secret-key-material')
    expect(createEntry).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(createEntry).toHaveBeenCalledWith('sshkey', expect.objectContaining({ privateKey: 'secret-key-material' })))
  })
})
