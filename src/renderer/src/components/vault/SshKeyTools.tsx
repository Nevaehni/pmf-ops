import { useState } from 'react'
import { Download, FileUp, KeyRound, Wand2 } from 'lucide-react'
import { Modal } from '../common/Modal'
import { ContextMenu } from '../connections/ContextMenu'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'

type KeyType = 'ed25519' | 'rsa' | 'ecdsa'

/** Algorithm names, which are not translated. */
const KEY_TYPES: [KeyType, string][] = [
  ['ed25519', 'Ed25519'],
  ['rsa', 'RSA 4096'],
  ['ecdsa', 'ECDSA P-256']
]

/**
 * Generate, import and export for an SSH key entry.
 *
 * Generate and import fill the editor's draft; nothing is saved until Save.
 * Export works on the saved entry, so it is offered only once the entry is
 * saved and has no unsaved changes, and a private key takes the master
 * password (main checks it).
 */
export function SshKeyTools({
  entryId,
  canExport,
  hasPrivateKey,
  onKey
}: {
  entryId: string
  canExport: boolean
  hasPrivateKey: boolean
  onKey: (k: { privateKey: string; publicKey: string; passphrase?: string }) => void
}): React.JSX.Element {
  const t = useT()
  const bridge = window.opsmaxx?.vault
  const [generating, setGenerating] = useState(false)
  const [type, setType] = useState<KeyType>('ed25519')
  const [comment, setComment] = useState('')
  const [askPassphrase, setAskPassphrase] = useState<{ path: string } | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number } | null>(null)
  const [exportPrivate, setExportPrivate] = useState<'openssh' | 'ppk' | null>(null)
  const [master, setMaster] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirmReplace = (): boolean => !hasPrivateKey || window.confirm(t('vault.keys.replaceConfirm'))

  const generate = async (): Promise<void> => {
    if (!bridge?.keyGenerate || !confirmReplace()) return
    setBusy(true)
    const r = await bridge.keyGenerate(type, comment)
    setBusy(false)
    if (!r.ok) {
      toast(r.error, 'error')
      return
    }
    onKey({ privateKey: r.privateKey, publicKey: r.publicKey, passphrase: '' })
    setGenerating(false)
    toast(t('vault.keys.generated', { fingerprint: r.fingerprint }), 'ok')
  }

  const importKey = async (path?: string, pass?: string): Promise<void> => {
    if (!bridge?.keyImport) return
    if (!path && !confirmReplace()) return
    setBusy(true)
    const r = await bridge.keyImport(path, pass)
    setBusy(false)
    if (r.ok) {
      onKey({ privateKey: r.privateKey, publicKey: r.publicKey, passphrase: r.encrypted ? pass : '' })
      setAskPassphrase(null)
      setPassphrase('')
      setError(null)
      toast(t('vault.keys.imported', { fingerprint: r.fingerprint }), 'ok')
      return
    }
    if (r.canceled) return
    if (r.needsPassphrase && r.path) {
      setError(pass ? t('vault.keys.wrongPassphrase') : null)
      setAskPassphrase({ path: r.path })
      return
    }
    toast(r.error ?? t('vault.keys.importFailed'), 'error')
  }

  const doExport = async (format: 'openssh' | 'ppk' | 'public', password?: string): Promise<void> => {
    if (!bridge?.keyExport) return
    setBusy(true)
    const r = await bridge.keyExport(entryId, format, password)
    setBusy(false)
    if (r.ok) {
      setExportPrivate(null)
      setMaster('')
      setError(null)
      toast(t('vault.keys.exported', { path: r.path ?? '' }), 'ok')
    } else if (!r.canceled) {
      if (format === 'public') toast(r.error ?? t('vault.keys.exportFailed'), 'error')
      else setError(r.error ?? t('vault.keys.exportFailed'))
    }
  }

  return (
    <div className="vault-key-tools">
      <button className="btn sm" onClick={() => setGenerating((v) => !v)} title={t('vault.keys.generateTitle')}>
        <Wand2 size={13} /> {t('vault.keys.generate')}
      </button>
      <button className="btn sm" disabled={busy} onClick={() => void importKey()} title={t('vault.keys.importTitle')}>
        <FileUp size={13} /> {t('vault.keys.import')}
      </button>
      <button
        className="btn sm"
        disabled={!canExport || busy}
        title={canExport ? t('vault.keys.exportTitle') : t('vault.keys.saveFirst')}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setExportMenu({ x: r.left, y: r.bottom + 2 })
        }}
      >
        <Download size={13} /> {t('vault.keys.export')}
      </button>

      {generating && (
        <div className="vault-key-generate">
          <select className="input" value={type} onChange={(e) => setType(e.target.value as KeyType)} aria-label={t('vault.keys.type')}>
            {KEY_TYPES.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          <input
            className="input"
            placeholder={t('vault.keys.commentPlaceholder')}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <button className="btn sm primary" disabled={busy} onClick={() => void generate()}>
            <KeyRound size={13} /> {t('vault.keys.generateNow')}
          </button>
        </div>
      )}

      {exportMenu && (
        <ContextMenu
          x={exportMenu.x}
          y={exportMenu.y}
          entries={[
            { label: t('vault.keys.exportPublic'), onClick: () => void doExport('public') },
            { label: t('vault.keys.exportOpenssh'), onClick: () => setExportPrivate('openssh') },
            { label: t('vault.keys.exportPpk'), onClick: () => setExportPrivate('ppk') }
          ]}
          onClose={() => setExportMenu(null)}
        />
      )}

      {askPassphrase && (
        <Modal
          title={t('vault.keys.passphraseTitle')}
          onClose={() => setAskPassphrase(null)}
          footerNote={error ? <span className="field-hint danger">{error}</span> : null}
          confirm={{ label: t('vault.keys.import'), disabled: !passphrase || busy, onClick: () => void importKey(askPassphrase.path, passphrase) }}
        >
          <input
            className="input"
            type="password"
            autoFocus
            aria-label={t('vault.keys.passphraseTitle')}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
          />
        </Modal>
      )}

      {exportPrivate && (
        <Modal
          title={exportPrivate === 'ppk' ? t('vault.keys.exportPpk') : t('vault.keys.exportOpenssh')}
          subtitle={t('vault.keys.masterNeeded')}
          onClose={() => setExportPrivate(null)}
          footerNote={error ? <span className="field-hint danger">{error}</span> : null}
          confirm={{ label: t('vault.keys.export'), disabled: !master || busy, onClick: () => void doExport(exportPrivate, master) }}
        >
          <input
            className="input"
            type="password"
            autoFocus
            aria-label={t('vault.keys.masterPassword')}
            placeholder={t('vault.keys.masterPassword')}
            value={master}
            onChange={(e) => setMaster(e.target.value)}
          />
        </Modal>
      )}
    </div>
  )
}
