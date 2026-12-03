import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, FileCode2, Loader2, Plus, Trash2, Undo2 } from 'lucide-react'
import { toast } from '../../store/toast'
import { bridgeHas } from '../../lib/bridge'
import { withVaultUnlock } from '../../lib/withVaultUnlock'
import { useT } from '../../lib/i18n'
import {
  addRemote,
  directive,
  droppedBlocks,
  remoteLines,
  removeRemote,
  setRemote
} from '../../../../shared/ovpnRemotes'
import type { OvpnRemoteLine } from '../../../../shared/ovpnRemotes'
import type { VpnProfile } from '../../types'

/** An edit of the stored .ovpn in progress. `original` is what main handed
 *  out, so Save can tell whether anything changed. */
export interface OvpnEditState {
  editId: string
  original: string
  text: string
  blocks: string[]
}

/** What a new server row starts as, selected so the first keystroke replaces it. */
const NEW_HOST = 'vpn.example.com'

const PROTOCOLS = ['udp', 'tcp', 'udp4', 'udp6', 'tcp4', 'tcp6', 'tcp-client']

/**
 * The contents of an OpenVPN profile: its servers as rows, and the whole file
 * beneath them for everything else.
 *
 * Certificates and keys are never shown. Main swaps each inline block for a
 * `### PMFOPS-KEEP <tag> ###` line before the text leaves it and puts the
 * block back on Save (services/vpn/edit.ts), so this editor is safe to open
 * on a profile that carries a private key.
 */
export function OvpnConfigEditor({
  profile,
  edit,
  onEdit,
  error
}: {
  /** The saved profile: what main reads the configuration of. */
  profile: VpnProfile
  edit: OvpnEditState | null
  onEdit: (edit: OvpnEditState | null) => void
  /** Why the last Save was refused, shown against the text it is about. */
  error: string | null
}): React.JSX.Element | null {
  const t = useT()
  const [opening, setOpening] = useState(false)
  // The row just added, whose address is selected so typing replaces it.
  const [addedLine, setAddedLine] = useState<number | null>(null)
  if (profile.spec.kind !== 'openvpn') return null
  if (!bridgeHas(window.pmfOps?.vpn as Record<string, unknown> | undefined, 'editRead')) return null

  const open = async (): Promise<void> => {
    setOpening(true)
    try {
      const r = await withVaultUnlock(t('vpn.configEditor.unlockReason', { name: profile.name }), () =>
        Promise.resolve(window.pmfOps?.vpn.editRead(profile))
      )
      if (r?.ok) onEdit({ editId: r.editId, original: r.text, text: r.text, blocks: r.blocks })
      else if (r) toast(r.error, 'error')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setOpening(false)
    }
  }

  if (!edit) {
    return (
      <div className="field ovpn-config">
        <span className="field-label">{t('vpn.configEditor.title')}</span>
        <div className="row ovpn-config-closed">
          <span className="field-hint grow">{t('vpn.configEditor.closedHint')}</span>
          <button className="btn sm" disabled={opening} aria-busy={opening} onClick={() => void open()}>
            {opening ? <Loader2 size={13} className="spin" /> : <FileCode2 size={13} />}
            {t('vpn.configEditor.open')}
          </button>
        </div>
      </div>
    )
  }

  const text = edit.text
  const setText = (next: string): void => onEdit({ ...edit, text: next })
  const remotes = remoteLines(text)
  const defaultPort = directive(text, 'port') ?? '1194'
  const defaultProto = directive(text, 'proto') ?? 'udp'
  const dropped = droppedBlocks(text, edit.blocks)
  const changed = text !== edit.original

  return (
    <div className="field ovpn-config">
      <div className="row ovpn-config-head">
        <span className="field-label grow">{t('vpn.configEditor.servers')}</span>
        <button
          className="btn sm ghost"
          onClick={() => {
            const next = addRemote(text, { host: NEW_HOST, port: '', proto: '' })
            const added = remoteLines(next).find((r) => !remotes.some((o) => o.line === r.line))
            setAddedLine(added?.line ?? null)
            setText(next)
          }}
        >
          <Plus size={13} />
          {t('vpn.configEditor.addServer')}
        </button>
      </div>
      {remotes.length === 0 ? (
        <span className="field-hint">{t('vpn.configEditor.noServers')}</span>
      ) : (
        <div className="ovpn-remotes" role="list">
          {remotes.map((r, i) => (
            <RemoteRow
              key={r.line}
              n={i + 1}
              remote={r}
              defaultPort={defaultPort}
              defaultProto={defaultProto}
              autoFocus={r.line === addedLine}
              onChange={(next) => setText(setRemote(text, r.line, next))}
              onRemove={() => setText(removeRemote(text, r.line))}
            />
          ))}
        </div>
      )}

      <div className="row ovpn-config-head">
        <span className="field-label grow">{t('vpn.configEditor.file')}</span>
        <button
          className="btn sm ghost"
          disabled={!changed}
          onClick={() => setText(edit.original)}
          title={t('vpn.configEditor.revertHint')}
        >
          <Undo2 size={13} />
          {t('vpn.configEditor.revert')}
        </button>
      </div>
      <textarea
        className={`textarea mono ovpn-config-text${error ? ' invalid' : ''}`}
        aria-label={t('vpn.configEditor.file')}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={14}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <span className="field-hint">{t('vpn.configEditor.keepHint')}</span>
      {dropped.length > 0 && (
        <span className="field-hint ovpn-config-warn" role="status">
          <AlertTriangle size={12} />
          {t('vpn.configEditor.dropped', { blocks: dropped.map((b) => `<${b}>`).join(', ') })}
        </span>
      )}
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}

/**
 * One server. The address is held here while it is being typed: a `remote`
 * line needs one, so an emptied field is not written back to the file (the
 * row would vanish mid-edit) and is put back as it was if left empty.
 */
function RemoteRow({
  n,
  remote,
  defaultPort,
  defaultProto,
  autoFocus,
  onChange,
  onRemove
}: {
  n: number
  remote: OvpnRemoteLine
  defaultPort: string
  defaultProto: string
  autoFocus: boolean
  onChange: (next: Pick<OvpnRemoteLine, 'host' | 'port' | 'proto'>) => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useT()
  const [host, setHost] = useState(remote.host)
  const hostRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // The file changed underneath (typed in the text below, or undone).
    setHost((h) => (h.trim() === '' ? h : remote.host))
  }, [remote.host])
  useEffect(() => {
    if (autoFocus) {
      hostRef.current?.focus()
      hostRef.current?.select()
    }
  }, [autoFocus])

  return (
    <div className="ovpn-remote" role="listitem">
      <input
        ref={hostRef}
        className="input mono"
        aria-label={t('vpn.configEditor.host', { n })}
        value={host}
        spellCheck={false}
        onChange={(e) => {
          const v = e.target.value.replace(/\s/g, '')
          setHost(v)
          if (v) onChange({ ...remote, host: v })
        }}
        onBlur={() => {
          if (!host) setHost(remote.host)
        }}
      />
      <input
        className="input mono"
        aria-label={t('vpn.configEditor.port', { n })}
        inputMode="numeric"
        placeholder={defaultPort}
        value={remote.port}
        onChange={(e) => onChange({ ...remote, port: e.target.value.replace(/[^\d]/g, '').slice(0, 5) })}
      />
      <select
        className="input"
        aria-label={t('vpn.configEditor.protocol', { n })}
        value={remote.proto}
        onChange={(e) => onChange({ ...remote, proto: e.target.value })}
      >
        <option value="">{t('vpn.configEditor.protoDefault', { proto: defaultProto })}</option>
        {[...new Set([...PROTOCOLS, ...(remote.proto ? [remote.proto] : [])])].map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </select>
      <button
        className="icon-btn"
        aria-label={t('vpn.configEditor.removeServer', { host: remote.host })}
        title={t('vpn.configEditor.removeServer', { host: remote.host })}
        onClick={onRemove}
      >
        <Trash2 size={13} />
      </button>
    </div>
  )
}
