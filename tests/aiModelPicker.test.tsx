// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { AiModelPicker } from '../src/renderer/src/components/settings/AiModelPicker'
import { useApp } from '../src/renderer/src/store/app'

describe('the AI model picker', () => {
  it('lists what the CLI reports and saves a choice per CLI, without a render loop', async () => {
    const models = vi.fn(async () => ({
      ok: true as const,
      models: [
        { id: 'opus', name: 'Opus', efforts: ['low', 'high'] },
        { id: 'haiku', name: 'Haiku', efforts: [] }
      ]
    }))
    stubBridge({ aiCommand: { models } })
    useApp.getState().setSettings({ aiCommandEngine: 'claude', aiCommandChoice: undefined })
    render(<AiModelPicker />)

    await waitFor(() => expect(screen.getByRole('option', { name: 'Opus' })).toBeTruthy())
    expect(models).toHaveBeenCalledWith('claude', false)
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'opus' } })
    fireEvent.change(screen.getByLabelText('Reasoning effort'), { target: { value: 'high' } })
    expect(useApp.getState().settings.aiCommandChoice?.claude).toEqual({ model: 'opus', effort: 'high' })

    // A model that takes no effort drops the one chosen for the last.
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'haiku' } })
    expect(useApp.getState().settings.aiCommandChoice?.claude).toEqual({ model: 'haiku' })
  })
})
