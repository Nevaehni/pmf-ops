// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { CapsLockHint } from '../src/renderer/src/components/common/CapsLockHint'

function Form(): React.JSX.Element {
  return (
    <>
      <input aria-label="name" />
      <input aria-label="password" type="password" />
      <CapsLockHint />
    </>
  )
}

const caps = (el: Element, on: boolean): void => {
  const ev = new KeyboardEvent('keydown', { key: 'a', bubbles: true })
  Object.defineProperty(ev, 'getModifierState', { value: (k: string) => k === 'CapsLock' && on })
  act(() => {
    el.dispatchEvent(ev)
  })
}

describe('the Caps Lock hint', () => {
  it('shows under a password field while Caps Lock is on, and only there', () => {
    render(<Form />)
    const password = screen.getByLabelText('password')
    const name = screen.getByLabelText('name')
    act(() => password.focus())
    caps(password, true)
    expect(screen.getByRole('status').textContent).toBe('Caps Lock is on')
    caps(password, false)
    expect(screen.queryByRole('status')).toBeNull()
    caps(password, true)
    act(() => name.focus())
    fireEvent.focusIn(name)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
