// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ImproveToggle } from '../src/renderer/src/components/chat/ImproveToggle'
import { useApp } from '../src/renderer/src/store/app'

// Improve prompt's switch and its explanation. The explanation used to sit
// inside the helper and the composer, which clip what overflows them: it was
// cut in half, and stayed open until its button was pressed again.

describe('the improve-prompt switch', () => {
  it('is remembered for the place it is in', async () => {
    useApp.getState().setSettings({ aiImprovePrompt: {} })
    render(<ImproveToggle surface="chat" />)
    await userEvent.click(screen.getByRole('button', { name: 'Improve prompt' }))
    expect(useApp.getState().settings.aiImprovePrompt).toEqual({ chat: true })
  })

  it('explains itself outside the panel it is in, and closes on a press elsewhere or Escape', async () => {
    const { container } = render(
      <div style={{ overflow: 'hidden' }}>
        <ImproveToggle surface="helper" />
      </div>
    )
    const info = screen.getByRole('button', { name: /What does Improve prompt do/ })
    await userEvent.click(info)
    const note = screen.getByRole('note')
    expect(note.textContent).toMatch(/can never change anything on the server/)
    // In a portal, not inside the clipping container.
    expect(container.contains(note)).toBe(false)

    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('note')).toBeNull()

    await userEvent.click(info)
    expect(screen.getByRole('note')).toBeTruthy()
    // Its own button closes it again, rather than closing and reopening.
    await userEvent.click(info)
    expect(screen.queryByRole('note')).toBeNull()

    await userEvent.click(info)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('note')).toBeNull()
  })
})
