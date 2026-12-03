// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import './setup/renderer'
import { Modal } from '../src/renderer/src/components/common/Modal'
import { FOCUS_RELEASED, dialogHoldsFocus } from '../src/renderer/src/lib/dialogFocus'

// At launch the vault asks for its password and focuses the field, and then
// the terminal tab restored from last time became visible and took the
// keyboard. Background panes now ask first, and get it back afterwards.

describe('focus and dialogs', () => {
  it('says a dialog holds the keyboard while one is open, and keeps its field focused', async () => {
    expect(dialogHoldsFocus()).toBe(false)
    const { getByPlaceholderText } = render(
      <Modal title="Unlock" onClose={() => {}}>
        <input autoFocus placeholder="Master password" />
      </Modal>
    )
    expect(dialogHoldsFocus()).toBe(true)
    expect(document.activeElement).toBe(getByPlaceholderText('Master password'))
    cleanup()
    expect(dialogHoldsFocus()).toBe(false)
    // Let its release go before the next case listens.
    await new Promise((r) => setTimeout(r, 10))
  })

  it('hands the keyboard back to the app when a dialog nobody opened closes', async () => {
    const released = vi.fn()
    window.addEventListener(FOCUS_RELEASED, released)
    render(
      <Modal title="Unlock" onClose={() => {}}>
        <input autoFocus />
      </Modal>
    )
    cleanup()
    await vi.waitFor(() => expect(released).toHaveBeenCalledTimes(1))
    window.removeEventListener(FOCUS_RELEASED, released)
  })

  it('does not, when the dialog gave focus back to what opened it', async () => {
    const released = vi.fn()
    window.addEventListener(FOCUS_RELEASED, released)
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    render(
      <Modal title="Rename" onClose={() => {}}>
        <input autoFocus />
      </Modal>
    )
    cleanup()
    await new Promise((r) => setTimeout(r, 10))
    expect(document.activeElement).toBe(opener)
    expect(released).not.toHaveBeenCalled()
    window.removeEventListener(FOCUS_RELEASED, released)
    opener.remove()
  })
})
