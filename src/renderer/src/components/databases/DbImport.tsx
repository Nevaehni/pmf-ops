import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, FileUp, KeyRound, Loader2, Network } from 'lucide-react'
import { Modal } from '../common/Modal'
import { Switch } from '../common/Switch'
import { useApp, useWorkspaceDatabases } from '../../store/app'
import { useVault } from '../../store/vault'
import { useVaultPrompt } from '../../store/vaultPrompt'
import { flushSave } from '../../store/persist'
import { toast } from '../../store/toast'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { KIND_COLOR } from './DatabaseSidebar'
import {
  DB_IMPORT_SOURCES,
  sameDatabase,
  sshTunnelKey,
  tunnelCredential,
  type DbImportCommitResult,
  type DbImportNote,
  type DbImportScanResult,
  type DbImportSkip,
  type DbImportSource,
  type DbImportSourceStatus,
  type FoundDbConnection,
  type FoundSshTunnel
} from '../../../../shared/dbImport'
import type { MessageKey, Translate } from '../../../../shared/i18n'
import type { FolderKind, Server } from '../../types'

// Importing database connections from DBeaver and HeidiSQL.
//
// One list, both apps. Main looks where each keeps its settings and answers
// with rows that carry no password -- only whether one was found -- so this
// component holds no credential at any point. It makes the records, then hands
// main a map from each row to the record it became, and main stores the
// passwords it kept back under those ids. See services/dbImport.ts.
//
// Pre-selected: everything that can be imported and is not already here, which
// is the "import all" the dialog is opened for. What cannot be imported is
// still listed, greyed, with the reason -- a list that quietly leaves out the
// Oracle connections reads as one that lost them.

const APP_NAME: Record<DbImportSource, MessageKey> = {
  dbeaver: 'databases.import.app.dbeaver',
  heidisql: 'databases.import.app.heidisql'
}

const NOTE_TEXT: Record<DbImportNote, MessageKey> = {
  'no-password': 'databases.import.note.noPassword',
  'password-unreadable': 'databases.import.note.passwordUnreadable',
  'windows-auth': 'databases.import.note.windowsAuth',
  'other-auth': 'databases.import.note.otherAuth',
  'login-prompt': 'databases.import.note.loginPrompt',
  'ssl-files': 'databases.import.note.sslFiles',
  'ssh-incomplete': 'databases.import.note.sshIncomplete',
  'ssh-jump': 'databases.import.note.sshJump',
  'ssh-key-inline': 'databases.import.note.sshKeyInline',
  'ssh-ppk': 'databases.import.note.sshPpk',
  'ssh-profile-missing': 'databases.import.note.sshProfileMissing',
  'network-handler': 'databases.import.note.networkHandler',
  'clickhouse-port': 'databases.import.note.clickhousePort'
}

function skipText(t: Translate, s: DbImportSkip): string {
  switch (s.code) {
    case 'engine':
      return t('databases.import.skip.engine', { engine: s.engine })
    case 'transport':
      return t('databases.import.skip.transport', { transport: s.transport })
    case 'no-host':
      return t('databases.import.skip.noHost')
  }
}

function statusText(t: Translate, status: DbImportSourceStatus | undefined, rows: FoundDbConnection[]): string {
  if (rows.length > 0) {
    const origins = [...new Set(rows.map((r) => r.origin))].join(', ')
    return t('databases.import.status.found', { count: rows.length, origins })
  }
  if (!status) return ''
  switch (status.state) {
    case 'found':
    case 'none':
      return status.source === 'dbeaver'
        ? t('databases.import.status.noneDbeaver')
        : t('databases.import.status.noneHeidisql')
    case 'error':
      return t('databases.import.status.error', { error: status.error })
  }
}

function address(r: FoundDbConnection): string {
  const user = r.username ? `${r.username}@` : ''
  const db = r.database ? `/${r.database}` : ''
  return `${user}${r.host}${r.port ? `:${r.port}` : ''}${db}`
}

const importable = (r: FoundDbConnection): boolean => r.skip === null && r.kind !== null

const APP_HINT: Record<DbImportSource, MessageKey> = {
  dbeaver: 'databases.import.app.dbeaverHint',
  heidisql: 'databases.import.app.heidisqlHint'
}

/**
 * The saved server a tunnel goes through, when there is one already: the same
 * host and port, and the same account when the tunnel names one.
 */
export function serverForTunnel(servers: Server[], ssh: FoundSshTunnel): Server | undefined {
  return servers.find(
    (s) => s.host.toLowerCase() === ssh.host.toLowerCase() && s.port === ssh.port && (!ssh.username || s.username === ssh.username)
  )
}

/** How often an open dialog tells main to keep holding what it found. */
const RENEW_MS = 5 * 60 * 1000

export function DbImport(): React.JSX.Element {
  const t = useT()
  const setModal = useApp((s) => s.setModal)
  const addDatabase = useApp((s) => s.addDatabase)
  const addServer = useApp((s) => s.addServer)
  const addFolder = useApp((s) => s.addFolder)
  const linkVaultEntries = useApp((s) => s.linkVaultEntries)
  const databases = useWorkspaceDatabases()
  const hasVault = useVault((s) => s.exists)
  const preferVault = useApp((s) => s.settings.preferVaultForNewCredentials)

  // Which app to import from, asked first: nothing is looked at until then.
  const [source, setSource] = useState<DbImportSource | null>(null)
  const [phase, setPhase] = useState<'choose' | 'scanning' | 'ready' | 'importing'>('choose')
  const workspaceServers = useApp((s) => s.workspaceServers)
  const [error, setError] = useState<string | null>(null)
  const [sources, setSources] = useState<DbImportSourceStatus[]>([])
  const [rows, setRows] = useState<FoundDbConnection[]>([])
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [pickNote, setPickNote] = useState<string | null>(null)
  const [intoFolders, setIntoFolders] = useState(true)
  const [vaultChoice, setVaultChoice] = useState<boolean>()
  const toVault = hasVault === true && (vaultChoice ?? preferVault ?? true)

  // The token names the passwords main is holding. Renewed while the dialog is
  // open, dropped when it closes without importing, so they neither run out
  // under an open dialog nor wait out their expiry for nothing.
  const token = useRef<string | null>(null)
  const committed = useRef(false)
  const running = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    const renew = window.setInterval(() => {
      if (token.current) void window.pmfOps?.dbImport?.touch?.(token.current)
    }, RENEW_MS)
    return () => {
      mounted.current = false
      window.clearInterval(renew)
      if (token.current && !committed.current) void window.pmfOps?.dbImport?.discard(token.current)
    }
  }, [])

  const already = (r: FoundDbConnection): boolean => databases.some((d) => sameDatabase(r, d))

  /** Take main's answer: the whole list, with new rows selected when they can be. */
  const take = (r: Extract<DbImportScanResult, { ok: true }>): void => {
    token.current = r.token
    if (r.sources.length > 0) setSources(r.sources)
    setPicked((prev) => {
      const next = { ...prev }
      for (const row of r.connections) {
        if (!(row.key in next)) next[row.key] = importable(row) && !already(row)
      }
      return next
    })
    setRows(r.connections)
  }

  /** Look in the chosen app. `note` stays above the list once the scan is done. */
  const scanAll = (from: DbImportSource, isLive: () => boolean, note: string | null = null): void => {
    setError(note)
    const scan = window.pmfOps?.dbImport?.scan
    if (!scan) {
      setPhase('ready')
      return
    }
    setPhase('scanning')
    void scan({ source: from }).then((r) => {
      if (!isLive()) {
        if (r.ok) void window.pmfOps?.dbImport?.discard(r.token)
        return
      }
      if (r.ok) take(r)
      else if (r.error) setError(r.error)
      setPhase('ready')
    })
  }

  const choose = (from: DbImportSource): void => {
    setSource(from)
    scanAll(from, () => mounted.current)
  }

  /** Back to the choice, letting go of what was found. */
  const startOver = (): void => {
    if (token.current) void window.pmfOps?.dbImport?.discard(token.current)
    token.current = null
    setRows([])
    setPicked({})
    setSources([])
    setPickNote(null)
    setError(null)
    setSource(null)
    setPhase('choose')
  }

  /**
   * Whether main still holds what was found. A computer that slept through the
   * renewal loses it; then the list is read again, with the reason, rather than
   * records being made that would be left without their passwords.
   */
  const stillHeld = async (): Promise<boolean> => {
    const current = token.current
    if (!current || (await window.pmfOps?.dbImport?.touch?.(current)) !== false) return true
    token.current = null
    setRows([])
    setPicked({})
    setSources([])
    setPickNote(null)
    if (source) scanAll(source, () => mounted.current, t('databases.import.expired'))
    return false
  }

  const chooseFile = async (): Promise<void> => {
    if (!(await stillHeld())) return
    const r = await window.pmfOps?.dbImport?.scan({ pick: true, token: token.current ?? undefined })
    if (!r || !mounted.current) return
    if (!r.ok) {
      if (r.error) setPickNote(r.error)
      return
    }
    take(r)
    if (r.picked) {
      const { name, found, count } = r.picked
      setPickNote(
        found === 0
          ? t('databases.import.pickedEmpty', { name })
          : count === 0
            ? t('databases.import.pickedNothingNew', { name })
            : t('databases.import.pickedAdded', { count, name })
      )
    }
  }

  const chosen = rows.filter((r) => picked[r.key] && importable(r))
  const withPassword = chosen.filter((r) => r.hasPassword).length

  const runImport = async (): Promise<void> => {
    if (chosen.length === 0 || running.current) return
    running.current = true
    setPhase('importing')
    try {
      if (!(await stillHeld())) return
      await importChosen()
    } catch (e) {
      // Whatever was made stays made; saying so beats a dialog stuck on "importing".
      toast(e instanceof Error ? e.message : String(e), 'error')
      setModal(null)
    } finally {
      running.current = false
    }
  }

  const importChosen = async (): Promise<void> => {
    const current = token.current
    if (!current) return

    // Folders: one per app when asked, and the app's own folders inside it.
    // An existing folder with the same name in the same place is used rather
    // than doubled, so importing again lands in the folders the first import
    // made.
    const folderIds = new Map<string, string | null>()
    const folder = (kind: FolderKind, name: string, parentId: string | null): string => {
      const id = `${kind}\u0000${parentId ?? ''}\u0000${name}`
      const known = folderIds.get(id)
      if (known) return known
      const existing = useApp
        .getState()
        .workspaceFolders(kind)
        .find((f) => f.name === name && (f.parentId ?? null) === parentId)
      const made = existing?.id ?? addFolder(name, parentId, kind)
      folderIds.set(id, made)
      return made
    }
    const appFolder = (kind: FolderKind, source: DbImportSource): string | null =>
      intoFolders ? folder(kind, t('databases.import.folderName', { app: t(APP_NAME[source]) }), null) : null
    const dbFolder = (r: FoundDbConnection): string | null => {
      let parent = appFolder('database', r.source)
      for (const name of r.folder) parent = folder('database', name, parent)
      return parent
    }

    // SSH tunnels become servers: one per tunnel, or the server that is already
    // here for it. A server this import makes is set up from the connection
    // with the most to give -- a key file, then a saved password -- and is the
    // only kind given a credential: a server already here keeps its own.
    const servers = useApp.getState().workspaceServers()
    const rank = (ssh: FoundSshTunnel): number => {
      const c = tunnelCredential(ssh)
      return c === 'key' ? 3 : c === 'password' ? 2 : ssh.auth === 'agent' ? 1 : 0
    }
    const tunnelFrom = new Map<string, FoundDbConnection>()
    for (const r of chosen) {
      if (!r.ssh) continue
      const k = sshTunnelKey(r.ssh)
      const best = tunnelFrom.get(k)?.ssh
      if (!best || rank(r.ssh) > rank(best)) tunnelFrom.set(k, r)
    }
    const tunnelServer = new Map<string, string>()
    const newServers: Record<string, string> = {}
    const madeServerNames: string[] = []
    const serverFor = (r: FoundDbConnection): string | null => {
      if (!r.ssh) return null
      const k = sshTunnelKey(r.ssh)
      const known = tunnelServer.get(k)
      if (known) return known
      const from = tunnelFrom.get(k) ?? r
      const ssh = from.ssh ?? r.ssh
      const existing = serverForTunnel(servers, ssh)
      if (existing) {
        tunnelServer.set(k, existing.id)
        return existing.id
      }
      const id = addServer({
        name: ssh.host,
        host: ssh.host,
        port: ssh.port,
        username: ssh.username || undefined,
        auth: ssh.auth,
        folderId: appFolder('server', from.source),
        tags: ['imported']
      })
      tunnelServer.set(k, id)
      newServers[from.key] = id
      madeServerNames.push(ssh.host)
      return id
    }

    const dbIds: Record<string, string> = {}
    for (const r of chosen) {
      if (!r.kind) continue
      dbIds[r.key] = addDatabase(
        {
          name: r.name,
          kind: r.kind,
          host: r.host,
          port: r.port,
          username: r.username,
          database: r.database,
          ssl: r.ssl,
          uri: false,
          folderId: dbFolder(r),
          sshServerId: serverFor(r),
          vpnProfileId: null,
          container: null
        },
        { open: false }
      )
    }

    const names = new Map<string, string>()
    for (const r of chosen) if (dbIds[r.key]) names.set(dbIds[r.key], r.name)
    const tunnelOf = (key: string): FoundSshTunnel | null => rows.find((r) => r.key === key)?.ssh ?? null
    for (const [key, id] of Object.entries(newServers)) names.set(id, tunnelOf(key)?.host ?? id)
    // Every record main is about to be handed a credential for.
    const withCredential = [
      ...chosen.filter((r) => r.hasPassword && dbIds[r.key]).map((r) => dbIds[r.key]),
      ...Object.entries(newServers)
        .filter(([key]) => {
          const ssh = tunnelOf(key)
          return !!ssh && tunnelCredential(ssh) !== null
        })
        .map(([, id]) => id)
    ]

    // Written before main is asked to store anything: moving a credential into
    // the vault reads the records from disk, and these are not there until the
    // debounced save has run.
    let res: DbImportCommitResult | undefined
    try {
      await flushSave()
      committed.current = true
      res = await window.pmfOps?.dbImport?.commit({ token: current, databases: dbIds, servers: newServers })
    } catch (e) {
      res = { ok: false, stored: 0, failed: withCredential, error: e instanceof Error ? e.message : String(e) }
    }
    if (res && !res.ok && res.error) toast(res.error, 'error')
    if (res && res.failed.length > 0) {
      toast(t('databases.import.unsaved', { names: res.failed.map((id) => names.get(id) ?? id).join(', ') }), 'error')
    }

    // Into the vault, through the same move the vault's own "keep these in the
    // vault" offer makes -- so an imported password ends up exactly where a
    // moved one does, linked the same way.
    const notStored = new Set(res?.failed ?? [])
    const vaultIds = withCredential.filter((id) => !notStored.has(id))
    if (toVault && vaultIds.length > 0 && res && res.stored > 0) {
      const open =
        useVault.getState().unlocked || (await useVaultPrompt.getState().request(t('databases.import.vaultReason')))
      const moved = open ? await window.pmfOps?.secrets?.moveToVault?.(vaultIds) : null
      if (!open) toast(t('databases.import.vaultLocked'))
      else if (moved && !moved.ok) toast(moved.error ?? t('databases.import.vaultLocked'), 'error')
      else if (moved) {
        await useVault.getState().refresh()
        linkVaultEntries(Object.fromEntries(moved.moved.map((m) => [m.id, m.vaultEntryId])))
        for (const sk of moved.skipped) {
          toast(t('databases.import.notMoved', { name: names.get(sk.id) ?? sk.id, reason: sk.reason }), 'error')
        }
      }
    }

    const count = Object.keys(dbIds).length
    toast(
      madeServerNames.length > 0
        ? t('databases.import.importedServers', { count, servers: madeServerNames.join(', ') })
        : t('databases.import.imported', { count }),
      'ok'
    )
    setModal(null)
  }

  const scanning = phase === 'scanning'
  const busy = phase === 'importing'
  const known = workspaceServers()
  const viaSsh = rows.filter((r) => importable(r) && r.ssh)

  if (phase === 'choose' || !source)
    return (
      <Modal title={t('databases.import.title')} subtitle={t('databases.import.chooseSource')} onClose={() => setModal(null)}>
        <div className="import-sources">
          {DB_IMPORT_SOURCES.map((s) => (
            <button key={s} className="import-source" onClick={() => choose(s)}>
              <strong>{t(APP_NAME[s])}</strong>
              <span className="muted">{t(APP_HINT[s])}</span>
            </button>
          ))}
        </div>
      </Modal>
    )

  return (
    <Modal
      title={t('databases.import.titleFrom', { app: t(APP_NAME[source]) })}
      subtitle={t('databases.import.subtitle')}
      size="lg"
      onClose={() => setModal(null)}
      footerNote={chosen.length > 0 ? t('databases.import.selected', { count: chosen.length }) : undefined}
      footer={
        <>
          <button className="btn ghost" disabled={busy} onClick={startOver}>
            <ArrowLeft size={14} /> {t('databases.import.otherApp')}
          </button>
          <button className="btn" disabled={scanning || busy} onClick={() => void chooseFile()} title={t('databases.import.chooseFileHint')}>
            <FileUp size={14} /> {t('databases.import.chooseFile')}
          </button>
        </>
      }
      confirm={{
        label: chosen.length ? t('databases.import.importCount', { count: chosen.length }) : t('databases.import.import'),
        onClick: () => void runImport(),
        disabled: chosen.length === 0 || busy
      }}
    >
      {scanning && (
        <div className="row" style={{ gap: 8, padding: 12 }}>
          <Loader2 size={15} className="spin" /> {t('databases.import.scanning')}
        </div>
      )}

      {error && <div className="vault-error">{error}</div>}

      {!scanning && (
        <>
          <div style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
            {DB_IMPORT_SOURCES.filter((app) => app === source || rows.some((r) => r.source === app)).map((app) => {
              const mine = rows.filter((r) => r.source === app)
              return (
                <div key={app} className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                  <strong style={{ minWidth: 80 }}>{t(APP_NAME[app])}</strong>
                  <span className="muted">
                    {statusText(
                      t,
                      sources.find((s) => s.source === app),
                      mine
                    )}
                  </span>
                </div>
              )
            })}
            {viaSsh.length > 0 && (
              // What "through an SSH server" will mean here, said once rather
              // than on every row: where the server goes, and where to see the route.
              <div className="import-ssh-note">
                <Network size={13} aria-hidden />
                <span>{t('databases.import.sshNote', { count: viaSsh.length })}</span>
              </div>
            )}
            {pickNote && <div className="faint">{pickNote}</div>}
          </div>

          {rows.length === 0 && (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span className="faint">{t('databases.import.nothingFoundIn', { app: t(APP_NAME[source]) })}</span>
              <span className="spacer" />
              <button className="btn sm" onClick={() => setModal('add-database')}>
                {t('databases.import.addManually')}
              </button>
            </div>
          )}

          {rows.length > 0 && (
            <>
              <div className="row" style={{ gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn sm"
                  disabled={busy}
                  onClick={() => setPicked(Object.fromEntries(rows.map((r) => [r.key, importable(r)])))}
                >
                  {t('databases.import.selectAll')}
                </button>
                <button className="btn sm" disabled={busy} onClick={() => setPicked({})}>
                  {t('databases.import.selectNone')}
                </button>
                <span className="spacer" />
                <label className="row" style={{ gap: 8 }}>
                  <Switch checked={intoFolders} onChange={setIntoFolders} label={t('databases.import.intoFolders')} />
                  <span className="muted">{t('databases.import.intoFolders')}</span>
                </label>
                {hasVault === true && withPassword > 0 && (
                  <label className="row" style={{ gap: 8 }}>
                    <Switch checked={toVault} onChange={setVaultChoice} label={t('databases.import.saveToVault')} />
                    <span className="muted">{t('databases.import.saveToVault')}</span>
                  </label>
                )}
              </div>

              <div role="group" aria-label={t('databases.import.list')} style={{ maxHeight: 360, overflowY: 'auto' }}>
                {DB_IMPORT_SOURCES.map((app) => {
                  const mine = rows.filter((r) => r.source === app)
                  if (mine.length === 0) return null
                  return (
                    <div key={app} style={{ marginBottom: 8 }}>
                      <div className="field-label" style={{ margin: '6px 0 2px' }}>
                        {t(APP_NAME[app])}
                      </div>
                      {mine.map((r) => (
                        <FoundRow
                          key={r.key}
                          row={r}
                          on={!!picked[r.key] && importable(r)}
                          exists={already(r)}
                          tunnelServer={r.ssh ? (serverForTunnel(known, r.ssh)?.name ?? null) : undefined}
                          disabled={busy}
                          onToggle={() => setPicked((p) => ({ ...p, [r.key]: !p[r.key] }))}
                        />
                      ))}
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </>
      )}
    </Modal>
  )
}

function FoundRow({
  row,
  on,
  exists,
  tunnelServer,
  disabled,
  onToggle
}: {
  row: FoundDbConnection
  on: boolean
  exists: boolean
  /** The saved server its tunnel goes through; null when it will be added; absent without a tunnel. */
  tunnelServer?: string | null
  disabled: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useT()
  const can = importable(row) && !disabled
  const toggle = (): void => {
    if (can) onToggle()
  }
  const where = row.folder.length ? `${row.folder.join(' / ')} / ` : ''
  return (
    <div
      className="list-row"
      role="checkbox"
      aria-checked={on}
      aria-disabled={!can}
      tabIndex={can ? 0 : -1}
      style={{ cursor: can ? 'pointer' : 'default', opacity: on ? 1 : importable(row) ? 0.6 : 0.45 }}
      onClick={toggle}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          toggle()
        }
      }}
    >
      <span className={clsx('status-dot', on ? 'online' : 'offline')} style={{ display: 'grid', placeItems: 'center' }}>
        {on && <Check size={9} />}
      </span>
      <div style={{ minWidth: 0 }}>
        <div className="r-title">
          <span className="faint">{where}</span>
          {row.name}
          <span
            className="chip"
            style={{ marginLeft: 8, color: row.kind ? KIND_COLOR[row.kind] : undefined }}
          >
            {row.engine}
          </span>
          {exists && (
            <span className="chip" style={{ marginLeft: 6 }}>
              {t('databases.import.alreadyAdded')}
            </span>
          )}
        </div>
        <div className="r-sub mono">
          {row.skip ? (
            skipText(t, row.skip)
          ) : (
            <>
              {address(row)}
              {row.hasPassword && (
                <>
                  {' · '}
                  <KeyRound size={11} /> {t('databases.import.hasPassword')}
                </>
              )}
            </>
          )}
        </div>
        {!row.skip && row.ssh && (
          <div className="import-route">
            <Network size={12} aria-hidden />
            <span>{t('databases.import.viaSsh', { host: row.ssh.host })}</span>
            {tunnelServer ? (
              <span className="chip ok">{t('databases.import.serverKnown', { name: tunnelServer })}</span>
            ) : (
              <span className="chip">{t('databases.import.serverAdded')}</span>
            )}
          </div>
        )}
        {!row.skip && row.notes.length > 0 && (
          // A sentence, so body size: colour is what sets it back (see tokens.css).
          <div className="faint">{row.notes.map((n) => t(NOTE_TEXT[n])).join(' · ')}</div>
        )}
      </div>
    </div>
  )
}
