// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { LiveIntervalPicker } from '../src/renderer/src/components/common/LiveIntervalPicker'
import { useApp } from '../src/renderer/src/store/app'

beforeEach(() => useApp.getState().setSettings({ liveMetricsIntervalMs: undefined }))
const saved = (): number | undefined => useApp.getState().settings.liveMetricsIntervalMs

describe('the live interval picker', () => {
  it('shows 2 s until changed, and saves a preset when one is picked', () => {
    render(<LiveIntervalPicker />)
    const select = screen.getByRole('combobox') as HTMLSelectElement
    expect(select.selectedOptions[0].textContent).toBe('2 s')
    fireEvent.change(select, { target: { value: '30000' } })
    expect(saved()).toBe(30_000)
  })

  it('takes a typed interval from Custom…, focused, and applies it on Enter', () => {
    render(<LiveIntervalPicker />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'custom' } })
    const input = screen.getByRole('textbox')
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '1h 30m' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(saved()).toBe(90 * 60_000)
    // A value that is not a preset is still shown, as itself.
    expect((screen.getByRole('combobox') as HTMLSelectElement).selectedOptions[0].textContent).toBe('1 h 30 min')
  })

  it('marks what it cannot use, and Escape leaves the setting alone', () => {
    render(<LiveIntervalPicker />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'custom' } })
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '100ms' } })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(saved()).toBeUndefined()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.getByRole('combobox')).toBeTruthy()
    expect(saved()).toBeUndefined()
  })
})
