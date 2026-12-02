import { useState } from 'react'
import { Modal } from '../common/Modal'
import { PinInput } from '../vault/PinInput'
import { useVault } from '../../store/vault'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'
import { VAULT_PIN_ATTEMPTS, VAULT_PIN_MAX, VAULT_PIN_MIN, vaultPinValid } from '../../../../shared/vault'

/**
 * PIN unlock, in Settings > Security next to the vault's other unlock options.
 *
 * Setting or changing the PIN always takes the master password, even with the
 * vault open: otherwise anyone at an open vault could leave themselves a way
 * back in. Turning it off takes nothing, because it only removes access.
 */
export function VaultPinPreference(): React.JSX.Element | null {
  const t = useT()
  const exists = useVault((s) => s.exists)
  const pin = useVault((s) => s.pin)
  const disablePin = useVault((s) => s.disablePin)
  const [editing, setEditing] = useState(false)

  if (!exists || !pin) return null
  return (
    <>
      <div className="setting-row">
        <div className="s-info">
          <div className="s-title">{t('settingsPage.vault.pin.title')}</div>
          <div className="s-desc">
            {pin.available
              ? t('settingsPage.vault.pin.desc', { min: VAULT_PIN_MIN, max: VAULT_PIN_MAX, attempts: VAULT_PIN_ATTEMPTS })
              : t('settingsPage.vault.pin.unavailable', { reason: pin.reason ?? '' })}
          </div>
        </div>
        <div className="row" style={{ gap: 6, flexShrink: 0 }}>
          {pin.available && (
            <button className="btn sm" onClick={() => setEditing(true)}>
              {pin.enabled ? t('settingsPage.vault.pin.change') : t('settingsPage.vault.pin.set')}
            </button>
          )}
          {pin.enabled && (
            <button
              className="btn sm"
              onClick={() => void disablePin().then((ok) => ok && toast(t('settingsPage.vault.pin.removed'), 'ok'))}
            >
              {t('settingsPage.vault.pin.turnOff')}
            </button>
          )}
        </div>
      </div>
      {editing && <SetPinDialog onClose={() => setEditing(false)} />}
    </>
  )
}

function SetPinDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useT()
  const setPin = useVault((s) => s.setPin)
  const busy = useVault((s) => s.busy)
  const [master, setMaster] = useState('')
  const [pin, setPinValue] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mismatch = confirm.length > 0 && pin !== confirm
  const ready = !busy && master.length > 0 && vaultPinValid(pin) && pin === confirm

  const save = async (): Promise<void> => {
    if (!ready) return
    setError(null)
    if (await setPin(master, pin)) {
      toast(t('settingsPage.vault.pin.saved'), 'ok')
      onClose()
      return
    }
    // Shown here, beside the fields that caused it, rather than wherever else
    // the vault's shared error happens to be on screen.
    const vault = useVault.getState()
    setError(vault.error)
    vault.clearError()
  }

  return (
    <Modal
      title={t('settingsPage.vault.pin.dialogTitle')}
      onClose={onClose}
      confirm={{ label: t('settingsPage.vault.pin.save'), onClick: () => void save(), disabled: !ready }}
    >
      <input
        className="input"
        style={{ width: '100%' }}
        type="password"
        autoFocus
        autoComplete="current-password"
        placeholder={t('settingsPage.vault.pin.masterPassword')}
        aria-label={t('settingsPage.vault.pin.masterPassword')}
        value={master}
        onChange={(e) => {
          setError(null)
          setMaster(e.target.value)
        }}
      />
      <div className="row" style={{ gap: 6, marginTop: 6 }}>
        <PinInput
          value={pin}
          onChange={setPinValue}
          placeholder={t('settingsPage.vault.pin.newPin', { min: VAULT_PIN_MIN, max: VAULT_PIN_MAX })}
        />
        <PinInput
          value={confirm}
          onChange={setConfirm}
          onEnter={() => void save()}
          placeholder={t('settingsPage.vault.pin.confirmPin')}
        />
      </div>
      {mismatch && <div className="vault-error" style={{ marginTop: 8 }}>{t('settingsPage.vault.pin.mismatch')}</div>}
      {error && <div className="vault-error" style={{ marginTop: 8 }}>{error}</div>}
    </Modal>
  )
}
