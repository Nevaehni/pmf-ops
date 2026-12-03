import { useEffect, useState } from 'react'
import { useT } from '../../lib/i18n'

/** Whether a key event says Caps Lock is on. Null when the event cannot tell. */
function capsOf(e: KeyboardEvent | MouseEvent): boolean | null {
  return typeof e.getModifierState === 'function' ? e.getModifierState('CapsLock') : null
}

/**
 * "Caps Lock is on", under a password field, while a password field has focus.
 *
 * A master password typed with Caps Lock on fails with "wrong password" and
 * nothing to say why; every unlock prompt shows this so the cause is in view.
 * Read from key and pointer events, because the state is only reported on an
 * event: it appears with the first key typed, or the press of Caps Lock itself.
 */
export function CapsLockHint(): React.JSX.Element | null {
  const t = useT()
  const [on, setOn] = useState(false)
  const [inPassword, setInPassword] = useState(false)

  useEffect(() => {
    const read = (e: KeyboardEvent | MouseEvent): void => {
      const caps = capsOf(e)
      if (caps !== null) setOn(caps)
    }
    const focus = (): void => {
      const el = document.activeElement
      setInPassword(el instanceof HTMLInputElement && el.type === 'password')
    }
    focus()
    window.addEventListener('keydown', read, true)
    window.addEventListener('keyup', read, true)
    window.addEventListener('mousedown', read, true)
    window.addEventListener('focusin', focus)
    window.addEventListener('focusout', focus)
    return () => {
      window.removeEventListener('keydown', read, true)
      window.removeEventListener('keyup', read, true)
      window.removeEventListener('mousedown', read, true)
      window.removeEventListener('focusin', focus)
      window.removeEventListener('focusout', focus)
    }
  }, [])

  if (!on || !inPassword) return null
  return (
    <div className="caps-lock-hint" role="status">
      {t('common.capsLockOn')}
    </div>
  )
}
