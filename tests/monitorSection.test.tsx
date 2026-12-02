// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MonitorSection } from '../src/renderer/src/components/panel/MonitorSection'
import { useApp } from '../src/renderer/src/store/app'

describe('a Monitor section', () => {
  it('folds, and stays folded the next time it is shown', () => {
    useApp.getState().setSettings({ monitorCollapsed: [] })
    const { unmount } = render(
      <MonitorSection id="ports" title="Listening ports">
        <p>22 tcp</p>
      </MonitorSection>
    )
    fireEvent.click(screen.getByRole('button', { name: /Listening ports/ }))
    expect(screen.queryByText('22 tcp')).toBeNull()
    unmount()
    render(
      <MonitorSection id="ports" title="Listening ports">
        <p>22 tcp</p>
      </MonitorSection>
    )
    expect(screen.getByRole('button', { name: /Listening ports/ }).getAttribute('aria-expanded')).toBe('false')
  })
})
