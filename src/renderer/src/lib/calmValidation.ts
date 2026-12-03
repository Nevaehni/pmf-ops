import { useCallback, useRef, useState } from 'react'

/**
 * When a form field says what is wrong with it: once the person has typed in
 * it and left it, never for merely passing through.
 *
 * The forms used to mark a field on blur, so clicking into "Connection name"
 * and then anywhere else (to pick the engine first, say) turned it red with
 * "Give this connection a name." before anything had been attempted. Required
 * fields are marked Required at rest, and the dialog's footer says calmly what
 * the commit is waiting on; the red message is for a value that was entered and
 * is wrong, or was entered and then removed.
 *
 * Spread `watch(key)` onto the control (it supplies onInput and onBlur) and ask
 * `problem(key, message)` for what to show under it.
 */
export function useCalmValidation(): {
  watch: (key: string) => { onInput: () => void; onBlur: () => void }
  problem: (key: string, message: string | null) => string | null
} {
  const edited = useRef(new Set<string>())
  const [shown, setShown] = useState<Record<string, boolean>>({})

  const watch = useCallback(
    (key: string) => ({
      onInput: (): void => {
        edited.current.add(key)
      },
      onBlur: (): void => {
        if (edited.current.has(key)) setShown((was) => (was[key] ? was : { ...was, [key]: true }))
      }
    }),
    []
  )
  const problem = (key: string, message: string | null): string | null => (shown[key] ? message : null)
  return { watch, problem }
}
