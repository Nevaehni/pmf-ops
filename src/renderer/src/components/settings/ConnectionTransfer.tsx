import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, KeyRound, Loader2, Upload } from 'lucide-react'
import { Modal } from '../common/Modal'
import { Switch } from '../common/Switch'
import { useApp } from '../../store/app'
import { useVault } from '../../store/vault'
import { useVaultPrompt } from '../../store/vaultPrompt'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'
import {
  applyImport,
  countPlan,
  defaultTargets,
  exportRecords,
  neededVaultEntries,
  planImport,
  type ImportTarget
} from '../../lib/connectionTransfer'
import { MIN_PASSPHRASE } from '../../../../shared/backup'
import type { TransferContents } from '../../../../shared/transfer'
import type { Translate } from '../../../../shared/i18n'

// Settings → Backup: moving or sharing part of an estate. The backup above it
// is the whole machine and replaces it on restore; this adds to what is here.
// See shared/transfer.ts.

const fileName = (path: string): string => path.split(/[\\/]/).pop() || path

function SettingSwitch({
  label,
  desc,
  checked,
  onChange
}: {
  label: string
  desc: string
  checked: boolean
  onChange: (v: boolean) => void
}): React.JSX.Element {
  return (
    <div className="setting-row">
      <div className="s-info">
        <div className="s-title">{label}</div>
        <div className="s-desc">{desc}</div>
      </div>
      <Switch checked={checked} label={label} onChange={onChange} />
    </div>
  )
}

/** "3 servers · 1 database · 2 tunnels", leaving out what there is none of. */
function counts(t: Translate, c: { servers: number; databases: number; tunnels: number }): string {
  const parts = [
    c.servers ? t('settingsPage.transfer.count.servers', { count: c.servers }) : '',
    c.databases ? t('settingsPage.transfer.count.databases', { count: c.databases }) : '',
    c.tunnels ? t('settingsPage.transfer.count.tunnels', { count: c.tunnels }) : ''
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : t('settingsPage.transfer.count.none')
}

export function ConnectionTransfer(): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState<'export' | 'import' | null>(null)
  return (
    <>
      <h3 className="backup-h">{t('settingsPage.transfer.heading')}</h3>
      <p className="s-desc" style={{ marginBottom: 10 }}>
        {t('settingsPage.transfer.desc')}
      </p>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn" onClick={() => setOpen('export')}>
          <Download size={14} /> {t('settingsPage.transfer.exportButton')}
        </button>
        <button className="btn" onClick={() => setOpen('import')}>
          <Upload size={14} /> {t('settingsPage.transfer.importButton')}
        </button>
      </div>
      {open === 'export' && <ExportDialog onClose={() => setOpen(null)} />}
      {open === 'import' && <ImportDialog onClose={() => setOpen(null)} />}
    </>
  )
}

function ExportDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useT()
  const workspaces = useApp((s) => s.workspaces)
  const servers = useApp((s) => s.servers)
  const databases = useApp((s) => s.databases)
  const tunnels = useApp((s) => s.tunnels)
  const accessible = useApp((s) => s.isWorkspaceAccessible)

  const [picked, setPicked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(workspaces.map((w) => [w.id, accessible(w.id)]))
  )
  const [withSettings, setWithSettings] = useState(true)
  const [withCredentials, setWithCredentials] = useState(false)
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [master, setMaster] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const vaultExists = useVault((s) => s.exists)
  useEffect(() => {
    void useVault.getState().refresh()
  }, [])

  const chosen = workspaces.filter((w) => picked[w.id] && accessible(w.id)).map((w) => w.id)
  const sealing = withCredentials || pw !== ''
  const pwOk = !sealing || (pw.length >= MIN_PASSPHRASE && pw === pw2)
  // Credentials leave the machine, so a vault's master password is asked for
  // even when the vault is open: a PIN must not be enough. Main checks it.
  const needsMaster = withCredentials && vaultExists !== false
  const ready = chosen.length > 0 && pwOk && (!needsMaster || master !== '') && !busy

  const run = async (): Promise<void> => {
    const api = window.opsmaxx?.transfer
    if (!ready || !api) return
    setBusy(true)
    setError(null)
    try {
      const records = exportRecords(useApp.getState(), chosen, withSettings)
      const r = await api.export({
        records,
        withCredentials,
        passphrase: sealing ? pw : '',
        ...(needsMaster ? { masterPassword: master } : {})
      })
      if (!r.ok) {
        if (!('cancelled' in r)) setError(r.error)
        return
      }
      toast(
        withCredentials
          ? t('settingsPage.transfer.exportedWithCredentials', { file: fileName(r.path), count: r.credentials })
          : t('settingsPage.transfer.exported', { file: fileName(r.path) }),
        'ok'
      )
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={t('settingsPage.transfer.export.title')}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={!ready} onClick={() => void run()}>
            {busy ? <Loader2 size={14} className="spin" /> : <Download size={14} />}{' '}
            {t('settingsPage.transfer.export.button')}
          </button>
        </>
      }
    >
      <div className="s-title" style={{ marginBottom: 6 }}>
        {t('settingsPage.transfer.export.workspaces')}
      </div>
      <div style={{ maxHeight: 220, overflowY: 'auto', marginBottom: 10 }}>
        {workspaces.map((w) => {
          const usable = accessible(w.id)
          const c = {
            servers: servers.filter((s) => s.workspaceId === w.id && !s.demo).length,
            databases: databases.filter((d) => d.workspaceId === w.id).length,
            tunnels: tunnels.filter((x) => x.workspaceId === w.id).length
          }
          return (
            <label key={w.id} className="list-row" style={{ cursor: usable ? 'pointer' : 'default', opacity: usable ? 1 : 0.55 }}>
              <input
                type="checkbox"
                checked={usable && !!picked[w.id]}
                disabled={!usable}
                onChange={(e) => setPicked((p) => ({ ...p, [w.id]: e.target.checked }))}
              />
              <div>
                <div className="r-title">{w.name}</div>
                <div className="r-sub">{usable ? counts(t, c) : t('settingsPage.transfer.export.locked')}</div>
              </div>
            </label>
          )
        })}
      </div>

      <SettingSwitch
        label={t('settingsPage.transfer.export.settings.title')}
        desc={t('settingsPage.transfer.export.settings.desc')}
        checked={withSettings}
        onChange={setWithSettings}
      />
      <SettingSwitch
        label={t('settingsPage.transfer.export.credentials.title')}
        desc={t('settingsPage.transfer.export.credentials.desc')}
        checked={withCredentials}
        onChange={setWithCredentials}
      />

      {needsMaster && (
        <input
          className="input"
          style={{ width: '100%', marginTop: 10 }}
          type="password"
          autoComplete="current-password"
          aria-label={t('settingsPage.transfer.export.masterPassword')}
          placeholder={t('settingsPage.transfer.export.masterPassword')}
          value={master}
          onChange={(e) => {
            setError(null)
            setMaster(e.target.value)
          }}
        />
      )}

      <div className="row" style={{ gap: 8, marginTop: 10 }}>
        <input
          className="input grow"
          type="password"
          aria-label={t('settingsPage.transfer.export.passphraseLabel')}
          placeholder={
            withCredentials
              ? t('settingsPage.transfer.export.passphrase', { min: MIN_PASSPHRASE })
              : t('settingsPage.transfer.export.passphraseOptional')
          }
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
        <input
          className="input grow"
          type="password"
          aria-label={t('settingsPage.transfer.export.confirm')}
          placeholder={t('settingsPage.transfer.export.confirm')}
          value={pw2}
          disabled={!sealing}
          onChange={(e) => setPw2(e.target.value)}
        />
      </div>
      {pw2.length > 0 && pw !== pw2 && (
        <div className="s-desc" style={{ color: 'var(--danger)' }}>
          {t('settings.backupPanel.download.mismatch')}
        </div>
      )}
      <div className="s-desc" style={{ marginTop: 6 }}>
        {sealing ? t('settingsPage.transfer.export.sealedNote') : t('settingsPage.transfer.export.plainNote')}
      </div>
      {error && (
        <div className="vault-error" style={{ marginTop: 10 }}>
          {error}
        </div>
      )}
    </Modal>
  )
}

type Opened = { path: string; token: string | null; contents: TransferContents }

function ImportDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useT()
  const [stage, setStage] = useState<'opening' | 'passphrase' | 'error' | 'preview'>('opening')
  const [path, setPath] = useState('')
  const [pw, setPw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState<Opened | null>(null)
  const committed = useRef(false)

  const open = async (request: { path?: string; passphrase?: string }): Promise<void> => {
    const api = window.opsmaxx?.transfer
    if (!api) return
    setError(null)
    const r = await api.open(request)
    if (r.ok) {
      setOpened({ path: r.path, token: r.token, contents: r.contents })
      setStage('preview')
      return
    }
    if ('cancelled' in r) {
      // Nothing chosen on the first ask is the person changing their mind.
      if (!request.path) onClose()
      return
    }
    if ('needsPassphrase' in r) {
      setPath(r.path)
      setStage('passphrase')
      return
    }
    if (r.path) setPath(r.path)
    setError(r.error)
    setStage(r.code === 'passphrase' ? 'passphrase' : 'error')
  }

  // Once per dialog. StrictMode mounts twice in development, and a second
  // mount would put a second file picker on screen.
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current) return
    asked.current = true
    void open({})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A file's credentials wait in main until the import says where they go.
  // Closing without importing tells main to drop them now rather than when
  // they expire.
  const tokenRef = useRef<string | null>(null)
  tokenRef.current = opened?.token ?? null
  useEffect(
    () => () => {
      if (!committed.current && tokenRef.current) void window.opsmaxx?.transfer.discard(tokenRef.current)
    },
    []
  )

  return (
    <Modal
      title={t('settingsPage.transfer.import.title')}
      subtitle={path ? fileName(path) : undefined}
      size="lg"
      onClose={onClose}
      footer={
        stage === 'preview' && opened ? undefined : (
          <>
            <span className="spacer" />
            <button className="btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            {stage === 'passphrase' && (
              <button className="btn primary" disabled={!pw} onClick={() => void open({ path, passphrase: pw })}>
                {t('settingsPage.transfer.import.open')}
              </button>
            )}
            {stage === 'error' && (
              <button className="btn primary" onClick={() => void open({})}>
                {t('settingsPage.transfer.import.chooseAnother')}
              </button>
            )}
          </>
        )
      }
    >
      {stage === 'opening' && (
        <div className="row" style={{ gap: 8 }}>
          <Loader2 size={15} className="spin" /> {t('settingsPage.transfer.import.opening')}
        </div>
      )}
      {stage === 'passphrase' && (
        <>
          <p className="s-desc">{t('settingsPage.transfer.import.passphrase')}</p>
          <input
            className="input"
            type="password"
            autoFocus
            aria-label={t('settingsPage.transfer.import.passphrase')}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && pw) void open({ path, passphrase: pw })
            }}
          />
        </>
      )}
      {error && (
        <div className="vault-error" style={{ marginTop: 10 }}>
          {error}
        </div>
      )}
      {stage === 'preview' && opened && (
        <ImportPreview
          opened={opened}
          onDone={() => {
            committed.current = true
            onClose()
          }}
          onCancel={onClose}
        />
      )}
    </Modal>
  )
}

function ImportPreview({
  opened,
  onDone,
  onCancel
}: {
  opened: Opened
  onDone: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useT()
  const { contents, token } = opened
  const workspaces = useApp((s) => s.workspaces)
  const folders = useApp((s) => s.folders)
  const servers = useApp((s) => s.servers)
  const databases = useApp((s) => s.databases)
  const tunnels = useApp((s) => s.tunnels)
  const accessible = useApp((s) => s.isWorkspaceAccessible)
  const vaultStage = useVault((s) => s.stage)
  const vaultExists = useVault((s) => s.exists)

  const [targets, setTargets] = useState<Record<string, ImportTarget>>(() =>
    defaultTargets(contents, useApp.getState().workspaces, useApp.getState().isWorkspaceAccessible)
  )
  const [skipExisting, setSkipExisting] = useState(true)
  const hasSettings = !!contents.settings && Object.keys(contents.settings).length > 0
  const [withSettings, setWithSettings] = useState(false)
  const credentialCount = Object.keys(contents.credentials).length
  const [withCredentials, setWithCredentials] = useState(credentialCount > 0)
  const [busy, setBusy] = useState(false)

  const plan = useMemo(
    () => planImport(contents, { folders, servers, databases, tunnels }, targets, skipExisting),
    [contents, folders, servers, databases, tunnels, targets, skipExisting]
  )
  const c = { servers: countPlan(plan.servers), databases: countPlan(plan.databases), tunnels: countPlan(plan.tunnels) }
  const creating = c.servers.create + c.databases.create + c.tunnels.create
  const reusing = c.servers.reuse + c.databases.reuse + c.tunnels.reuse
  const unresolved = c.servers.unresolved + c.databases.unresolved + c.tunnels.unresolved
  const needed = withCredentials && token ? neededVaultEntries(contents, plan).length : 0
  const usable = workspaces.filter((w) => accessible(w.id))

  const run = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const report = await applyImport(contents, {
        targets,
        skipExisting,
        withSettings: hasSettings && withSettings,
        withCredentials: withCredentials && !!token,
        token
      })
      toast(
        t('settingsPage.transfer.imported', {
          what: counts(t, {
            servers: report.servers.create,
            databases: report.databases.create,
            tunnels: report.tunnels.create
          })
        }),
        'ok'
      )
      if (report.credentials.failed > 0)
        toast(t('settingsPage.transfer.credentialsFailed', { count: report.credentials.failed }), 'error')
      else if (report.credentials.error) toast(report.credentials.error, 'error')
      onDone()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <p className="s-desc" style={{ marginTop: 0 }}>
        {t('settingsPage.transfer.import.from', {
          when: contents.createdAt ? new Date(contents.createdAt).toLocaleString() : '?',
          version: contents.app || '?'
        })}
      </p>

      {contents.workspaces.map((w) => {
        const target = targets[w.id]
        const value = target && 'existing' in target ? target.existing : ''
        const inFile = {
          servers: contents.servers.filter((s) => s.workspaceId === w.id).length,
          databases: contents.databases.filter((d) => d.workspaceId === w.id).length,
          tunnels: contents.tunnels.filter((x) => x.workspaceId === w.id).length
        }
        return (
          <div key={w.id} className="setting-row">
            <div className="s-info">
              <div className="s-title">{w.name}</div>
              <div className="s-desc">{counts(t, inFile)}</div>
            </div>
            <select
              className="input"
              aria-label={t('settingsPage.transfer.import.into', { name: w.name })}
              value={value}
              onChange={(e) =>
                setTargets((all) => ({
                  ...all,
                  [w.id]: e.target.value ? { existing: e.target.value } : { create: w.name.trim() || t('settingsPage.transfer.import.fallbackName') }
                }))
              }
            >
              <option value="">{t('settingsPage.transfer.import.newWorkspace', { name: w.name })}</option>
              {usable.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
        )
      })}

      <SettingSwitch
        label={t('settingsPage.transfer.import.skipExisting.title')}
        desc={t('settingsPage.transfer.import.skipExisting.desc')}
        checked={skipExisting}
        onChange={setSkipExisting}
      />
      {hasSettings && (
        <SettingSwitch
          label={t('settingsPage.transfer.import.settings.title')}
          desc={t('settingsPage.transfer.import.settings.desc')}
          checked={withSettings}
          onChange={setWithSettings}
        />
      )}
      {credentialCount > 0 && token && (
        <SettingSwitch
          label={t('settingsPage.transfer.import.credentials.title')}
          desc={t('settingsPage.transfer.import.credentials.desc', { count: credentialCount })}
          checked={withCredentials}
          onChange={setWithCredentials}
        />
      )}
      {needed > 0 && vaultStage !== 'open' && (
        <div className="backup-banner warn" style={{ marginTop: 8 }}>
          <KeyRound size={16} />
          <div style={{ flex: 1 }}>
            <div className="s-desc">
              {vaultExists === false
                ? t('settingsPage.transfer.import.vaultNone', { count: needed })
                : t('settingsPage.transfer.import.vaultLocked', { count: needed })}
            </div>
            {vaultExists !== false && (
              <button
                className="btn sm"
                style={{ marginTop: 6 }}
                onClick={() => void useVaultPrompt.getState().request(t('settingsPage.transfer.import.unlockReason'))}
              >
                {t('settingsPage.transfer.import.unlock')}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="s-desc" style={{ marginTop: 10 }}>
        {creating > 0
          ? t('settingsPage.transfer.import.adds', {
              what: counts(t, { servers: c.servers.create, databases: c.databases.create, tunnels: c.tunnels.create })
            })
          : t('settingsPage.transfer.import.nothingNew')}
        {reusing > 0 && <> {t('settingsPage.transfer.import.reused', { count: reusing })}</>}
        {unresolved > 0 && <> {t('settingsPage.transfer.import.unresolved', { count: unresolved })}</>}
      </div>

      <div className="row" style={{ gap: 8, marginTop: 14 }}>
        <span className="spacer" />
        <button className="btn" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button
          className="btn primary"
          disabled={busy || (creating === 0 && !(hasSettings && withSettings))}
          onClick={() => void run()}
        >
          {busy ? <Loader2 size={14} className="spin" /> : <Upload size={14} />} {t('settingsPage.transfer.import.button')}
        </button>
      </div>
    </>
  )
}
