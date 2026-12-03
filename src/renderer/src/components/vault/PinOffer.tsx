import { useState } from 'react'
import { Modal } from '../common/Modal'
import { PinInput } from './PinInput'
import { takeNewVaultPassword, useVault } from '../../store/vault'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'
import { VAULT_PIN_MAX, VAULT_PIN_MIN, vaultPinValid } from '../../../../shared/vault'

/**
 * Right after a new vault is made: "Set a PIN for quick unlock?"
 *
 * A PIN was only offered in Settings › Security, which a new user does not
 * visit, so they typed a long master password at every unlock. Asked once,
 * here, with the master password they just chose (nothing is typed twice),
 * and "Not now" leaves it for Settings. Not asked where a PIN cannot be used.
 */
export function PinOffer(): React.JSX.Element | null {
  const t = useT()
  const offer = useVault((s) => s.pinOffer)
  const available = useVault((s) => s.pin?.available === true && !s.pin.enabled)
  const dismiss = useVault((s) => s.dismissPinOffer)
  const setPin = useVault((s) => s.setPin)
  const busy = useVault((s) => s.busy)
  const [pin, setPinValue] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)

  if (!offer || !available) return null

  const mismatch = confirm.length > 0 && pin !== confirm
  const ready = !busy && vaultPinValid(pin) && pin === confirm
  const close = (): void => {
    setPinValue('')
    setConfirm('')
    setError(null)
    dismiss()
  }
  const save = async (): Promise<void> => {
    if (!ready) return
    const master = takeNewVaultPassword()
    if (!master) {
      // Gone already (a second window, a reload): Settings can still do it.
      toast(t('vault.pinOffer.later'), 'info')
      close()
      return
    }
    if (await setPin(master, pin)) {
      toast(t('settingsPage.vault.pin.saved'), 'ok')
      close()
      return
    }
    const vault = useVault.getState()
    setError(vault.error)
    vault.clearError()
  }

  return (
    <Modal
      title={t('vault.pinOffer.title')}
      subtitle={t('vault.pinOffer.subtitle')}
      onClose={close}
      cancelLabel={t('vault.pinOffer.notNow')}
      confirm={{ label: t('settingsPage.vault.pin.save'), onClick: () => void save(), disabled: !ready }}
    >
      <div className="row" style={{ gap: 6 }}>
        <PinInput
          autoFocus
          value={pin}
          onChange={setPinValue}
          placeholder={t('settingsPage.vault.pin.newPin', { min: VAULT_PIN_MIN, max: VAULT_PIN_MAX })}
        />
        <PinInput value={confirm} onChange={setConfirm} onEnter={() => void save()} placeholder={t('settingsPage.vault.pin.confirmPin')} />
      </div>
      {mismatch && <div className="vault-error" style={{ marginTop: 8 }}>{t('settingsPage.vault.pin.mismatch')}</div>}
      {error && <div className="vault-error" style={{ marginTop: 8 }}>{error}</div>}
      <div className="s-desc" style={{ marginTop: 10 }}>{t('vault.pinOffer.where')}</div>
    </Modal>
  )
}
