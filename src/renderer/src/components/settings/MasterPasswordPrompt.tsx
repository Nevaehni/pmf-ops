import { useState } from 'react'
import { Modal } from '../common/Modal'
import { useT } from '../../lib/i18n'

/** Asks for the vault master password before something that carries
 *  credentials off this machine. Main checks it; this only collects it. */
export function MasterPasswordPrompt({
  title,
  subtitle,
  error,
  onSubmit,
  onClose
}: {
  title: string
  /** Why it is asked. Defaults to the backup sentence. */
  subtitle?: string
  error?: string | null
  onSubmit: (password: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const [pw, setPw] = useState('')
  return (
    <Modal
      title={title}
      subtitle={subtitle ?? t('settings.masterPrompt.why')}
      onClose={onClose}
      footerNote={error ? <span className="field-hint danger">{error}</span> : null}
      confirm={{ label: t('settings.masterPrompt.continue'), disabled: !pw, onClick: () => onSubmit(pw) }}
    >
      <input
        className="input"
        type="password"
        autoFocus
        aria-label={t('settings.masterPrompt.label')}
        placeholder={t('settings.masterPrompt.label')}
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && pw) onSubmit(pw)
        }}
      />
    </Modal>
  )
}
