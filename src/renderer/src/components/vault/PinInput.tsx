import { forwardRef } from 'react'
import { VAULT_PIN_MAX } from '../../../../shared/vault'
import { useT } from '../../lib/i18n'

interface Props {
  value: string
  onChange: (pin: string) => void
  onEnter?: () => void
  autoFocus?: boolean
  placeholder?: string
  id?: string
  /** Added to `input`; `pin-field` is the large, centred entry of the unlock dialog. */
  className?: string
}

/**
 * A masked PIN field: digits only, so a number pad works and a stray letter
 * cannot reach main and spend nothing but the user's patience.
 */
export const PinInput = forwardRef<HTMLInputElement, Props>(function PinInput(
  { value, onChange, onEnter, autoFocus, placeholder, id, className },
  ref
) {
  const t = useT()
  const label = placeholder ?? t('vault.pin.placeholder')
  return (
    <input
      ref={ref}
      id={id}
      className={className ? `input ${className}` : 'input'}
      // Fills a row where it sits beside another field; a styled field sizes itself.
      style={className ? undefined : { flex: 1, minWidth: 0 }}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      autoFocus={autoFocus}
      maxLength={VAULT_PIN_MAX}
      placeholder={label}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ''))}
      onKeyDown={(e) => e.key === 'Enter' && onEnter?.()}
    />
  )
})
