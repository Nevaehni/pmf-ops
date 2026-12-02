import { useEffect, useState } from 'react'
import type { ForwardSource } from '../../../../shared/ssh'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'

interface KeyOption {
  id: string
  label: string
  detail: string
}

/**
 * Where a connection's forwarded keys come from (this computer's agent, or
 * the vault), and which of them: all, or only some.
 *
 * The source is the connection's own, so switching it is one click in the
 * connection editor; Settings, SSH only holds the default for new ones. The
 * list is enforced in main, by the agent the server talks to: a key left out
 * is never offered and cannot be signed with.
 */
export function ForwardKeysPicker({
  source,
  onSourceChange,
  value,
  onChange
}: {
  source: ForwardSource
  onSourceChange: (next: ForwardSource) => void
  /** Chosen key ids for the current source; empty means all. */
  value: string[]
  onChange: (next: string[]) => void
}): React.JSX.Element {
  const t = useT()
  const [options, setOptions] = useState<KeyOption[] | null>(null)
  const [choosing, setChoosing] = useState(value.length > 0)

  useEffect(() => {
    let live = true
    const load = async (): Promise<void> => {
      const api = window.pmfOps?.sshAgent
      if (source === 'vault') {
        const ids = (await api?.identities?.()) ?? []
        if (live)
          setOptions(
            ids.filter((k) => !k.problem).map((k) => ({ id: k.entryId, label: k.name, detail: k.fingerprint }))
          )
      } else {
        const ids = (await api?.systemIdentities?.()) ?? []
        if (live) setOptions(ids.map((k) => ({ id: k.fingerprint, label: k.comment || k.type, detail: k.fingerprint })))
      }
    }
    void load()
    return () => {
      live = false
    }
  }, [source])

  return (
    <div className="forward-keys">
      <div className="segment" role="radiogroup" aria-label={t('connections.forwardKeys.sourceLabel')}>
        {(['system', 'vault'] as const).map((s) => (
          <button
            key={s}
            role="radio"
            aria-checked={source === s}
            className={clsx('seg-btn', source === s && 'active')}
            title={t(s === 'vault' ? 'connections.forwardKeys.sourceVaultTip' : 'connections.forwardKeys.sourceSystemTip')}
            onClick={() => {
              if (s === source) return
              setOptions(null)
              onSourceChange(s)
            }}
          >
            {t(s === 'vault' ? 'connections.forwardKeys.sourceVault' : 'connections.forwardKeys.sourceSystem')}
          </button>
        ))}
      </div>
      <div className="segment" role="radiogroup" aria-label={t('connections.forwardKeys.label')}>
        <button
          role="radio"
          aria-checked={!choosing}
          className={clsx('seg-btn', !choosing && 'active')}
          onClick={() => {
            setChoosing(false)
            onChange([])
          }}
        >
          {t('connections.forwardKeys.all')}
        </button>
        <button role="radio" aria-checked={choosing} className={clsx('seg-btn', choosing && 'active')} onClick={() => setChoosing(true)}>
          {t('connections.forwardKeys.some')}
        </button>
      </div>
      {choosing &&
        (options === null ? null : options.length === 0 ? (
          <span className="field-hint">
            {source === 'vault' ? t('connections.forwardKeys.noneVault') : t('connections.forwardKeys.noneSystem')}
          </span>
        ) : (
          <div className="forward-keys-list">
            {options.map((o) => (
              <label key={o.id} className="row" style={{ gap: 'var(--sp-2)' }} title={o.detail}>
                <input
                  type="checkbox"
                  checked={value.includes(o.id)}
                  onChange={(e) => onChange(e.target.checked ? [...value, o.id] : value.filter((x) => x !== o.id))}
                />
                <span className="grow">{o.label}</span>
              </label>
            ))}
          </div>
        ))}
    </div>
  )
}
