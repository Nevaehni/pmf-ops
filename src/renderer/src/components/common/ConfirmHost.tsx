import { Modal } from './Modal'
import { useConfirm } from '../../store/confirm'
import { useT } from '../../lib/i18n'

/** Listed names past this many become "and N more". */
const SHOWN = 12

export function ConfirmHost(): React.JSX.Element | null {
  const t = useT()
  const request = useConfirm((s) => s.request)
  const answer = useConfirm((s) => s.answer)
  if (!request) return null
  const items = request.items ?? []
  return (
    <Modal
      title={request.title}
      onClose={() => answer(false)}
      confirm={{ label: request.confirmLabel, destructive: request.destructive ?? true, onClick: () => answer(true) }}
    >
      {request.message && <p className="confirm-message">{request.message}</p>}
      {items.length > 0 && (
        <ul className="confirm-items">
          {items.slice(0, SHOWN).map((name, i) => (
            <li key={`${i}:${name}`}>{name}</li>
          ))}
          {items.length > SHOWN && <li className="faint">{t('common.andMore', { count: items.length - SHOWN })}</li>}
        </ul>
      )}
    </Modal>
  )
}
