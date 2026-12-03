import { useCallback, useEffect, useState } from 'react'
import { Info, KeyRound, RefreshCw } from 'lucide-react'
import { Field } from '../../common/Modal'
import { useVault } from '../../../store/vault'
import { useVaultPrompt } from '../../../store/vaultPrompt'
import { parseVaultReference } from '../../../../../shared/apiSecrets'
import { importCollectionText, type ImportBundle } from '../../../../../shared/importCollections'
import type { PostmanAnswer, PostmanListItem, PostmanOp } from '../../../../../shared/postmanApi'
import { HOPPSCOTCH_CLOUD_API, type HoppscotchAnswer } from '../../../../../shared/hoppscotchApi'
import { MoveToVaultDialog } from './MoveToVaultDialog'
import { mergeBundles } from './importCommit'
import { useT } from '../../../lib/i18n'
import type { MessageKey } from '../../../../../shared/i18n'

/**
 * The two account-backed import sources. Each keeps its key in the vault (an
 * entry the user can see, rename and delete in Vault) and remembers only the
 * entry's id on this device. Main reads the key and talks to the service;
 * this side only ever holds the entry id.
 */

const POSTMAN_KEY = 'pmf-ops.http.import.postmanKey'
const HOPP_KEY = 'pmf-ops.http.import.hoppscotchKey'
const HOPP_SERVER = 'pmf-ops.http.import.hoppscotchServer'

function readLocal(key: string): string {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}
function writeLocal(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    /* a per-device convenience: without storage the key is asked for again */
  }
}

const ERRORS: Record<string, MessageKey> = {
  'bad-request': 'http.import.err.badRequest',
  'bad-server': 'http.import.err.badServer',
  'no-key': 'http.import.err.noKey',
  'vault-locked': 'http.import.err.vaultLocked',
  unauthorized: 'http.import.err.unauthorized',
  expired: 'http.import.err.expired',
  'not-found': 'http.import.err.notFound',
  'rate-limited': 'http.import.err.rateLimited',
  'too-large': 'http.import.err.tooLarge',
  network: 'http.import.err.network',
  http: 'http.import.err.http'
}

type Failure = { code: string; status?: number; detail?: string }

function useErrorText(): (f: Failure) => string {
  const t = useT()
  return (f) => {
    const base = t(ERRORS[f.code] ?? 'http.import.err.http', { status: f.status ?? '' })
    return f.detail ? `${base} (${f.detail})` : base
  }
}

/** Where the key lives: a password field until it is in the vault, then its entry's name. */
function StoredKey({
  storageKey,
  entryName,
  label,
  hint,
  onChange
}: {
  storageKey: string
  entryName: string
  label: string
  hint: React.ReactNode
  onChange: (entryId: string) => void
}): React.JSX.Element {
  const t = useT()
  const [entryId, setEntryId] = useState(() => readLocal(storageKey))
  const [typed, setTyped] = useState('')
  const [moving, setMoving] = useState(false)
  const entry = useVault((s) => s.entries.find((e) => e.id === entryId))
  const unlocked = useVault((s) => s.unlocked)
  const set = (id: string): void => {
    writeLocal(storageKey, id)
    setEntryId(id)
    onChange(id)
  }
  useEffect(() => onChange(entryId), []) // eslint-disable-line react-hooks/exhaustive-deps

  if (entryId) {
    return (
      <div className="hc-imp-key">
        <KeyRound size={14} aria-hidden="true" />
        <span className="hc-imp-key-text">
          {t('http.import.keyStored', { name: entry?.name ?? (unlocked ? t('http.import.keyMissing') : t('http.import.keyInVault')) })}
        </span>
        <button
          className="btn ghost size-28"
          onClick={() => {
            // Removing the key here removes it everywhere: the entry was made for this.
            if (entry && unlocked) void useVault.getState().deleteEntry(entry.id)
            set('')
          }}
        >
          {t('http.import.removeKey')}
        </button>
      </div>
    )
  }
  return (
    <>
      <Field label={label} hint={hint}>
        <div className="hc-imp-row">
          <input
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && typed.trim() && setMoving(true)}
          />
          <button className="btn primary size-28" disabled={!typed.trim()} onClick={() => setMoving(true)}>
            {t('http.import.saveKey')}
          </button>
        </div>
      </Field>
      {moving && (
        <MoveToVaultDialog
          defaultName={entryName}
          value={typed.trim()}
          onMoved={(ref) => {
            const parsed = parseVaultReference(ref)
            if (parsed) set(parsed.entryId)
            setTyped('')
          }}
          onClose={() => setMoving(false)}
        />
      )}
    </>
  )
}

/** Runs a keyed call, asking for the vault to be unlocked once if it is locked. */
async function withUnlock<T extends { ok: boolean; code?: string }>(call: () => Promise<T>, reason: string): Promise<T> {
  const first = await call()
  if (first.ok || first.code !== 'vault-locked') return first
  if (!(await useVaultPrompt.getState().request(reason))) return first
  return call()
}

// ---------------------------------------------------------------------------
// Postman
// ---------------------------------------------------------------------------

export function PostmanSource({ onBundle }: { onBundle: (b: ImportBundle) => void }): React.JSX.Element {
  const t = useT()
  const errorText = useErrorText()
  const [entryId, setEntryId] = useState('')
  const [user, setUser] = useState<string | null>(null)
  const [workspaces, setWorkspaces] = useState<PostmanListItem[]>([])
  const [workspace, setWorkspace] = useState('')
  const [collections, setCollections] = useState<PostmanListItem[] | null>(null)
  const [environments, setEnvironments] = useState<PostmanListItem[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const call = useCallback(
    (op: PostmanOp): Promise<PostmanAnswer> =>
      withUnlock(() => window.pmfOps.http.postman(entryId, op), t('http.import.unlockReason')),
    [entryId, t]
  )

  const connect = useCallback(async (): Promise<void> => {
    if (!entryId) return
    setBusy(true)
    setError(null)
    try {
      const [me, ws] = await Promise.all([call({ kind: 'me' }), call({ kind: 'workspaces' })])
      if (!me.ok) return setError(errorText(me))
      setUser(me.kind === 'me' ? me.user : '')
      if (ws.ok && ws.kind === 'workspaces') setWorkspaces(ws.items)
    } finally {
      setBusy(false)
    }
  }, [entryId, call, errorText])

  useEffect(() => {
    setUser(null)
    setCollections(null)
    if (entryId) void connect()
  }, [entryId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (user === null) return
    let live = true
    setPicked(new Set())
    setCollections(null)
    void (async () => {
      const ws = workspace || undefined
      const [c, e] = await Promise.all([call({ kind: 'collections', workspaceId: ws }), call({ kind: 'environments', workspaceId: ws })])
      if (!live) return
      if (!c.ok) setError(errorText(c))
      setCollections(c.ok && c.kind === 'collections' ? c.items : [])
      setEnvironments(e.ok && e.kind === 'environments' ? e.items : [])
    })()
    return () => {
      live = false
    }
  }, [user, workspace]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (key: string): void =>
    setPicked((p) => {
      const next = new Set(p)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const fetchPicked = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    let bundle: ImportBundle | null = null
    try {
      for (const key of picked) {
        const [kind, uid] = key.split(':') as ['collection' | 'environment', string]
        const r = await call({ kind, uid })
        if (!r.ok) return setError(errorText(r))
        if (r.kind !== 'collection' && r.kind !== 'environment') continue
        const parsed = importCollectionText(r.text, uid)
        if (!parsed.ok) return setError(parsed.error)
        bundle = mergeBundles(bundle, parsed.bundle)
      }
      if (bundle) onBundle(bundle)
    } finally {
      setBusy(false)
    }
  }

  const list = (kind: 'collection' | 'environment', items: PostmanListItem[], title: string): React.JSX.Element | null =>
    items.length === 0 ? null : (
      <fieldset className="hc-imp-pick">
        <legend>{title}</legend>
        {items.map((it) => {
          const key = `${kind}:${it.id}`
          return (
            <label key={key} className="hc-imp-check">
              <input type="checkbox" checked={picked.has(key)} onChange={() => toggle(key)} />
              <span>{it.name}</span>
            </label>
          )
        })}
      </fieldset>
    )

  return (
    <div className="hc-imp-source">
      <p className="hc-imp-lead">{t('http.import.postmanLead')}</p>
      <StoredKey
        storageKey={POSTMAN_KEY}
        entryName={t('http.import.postmanEntryName')}
        label={t('http.import.postmanKey')}
        hint={t('http.import.postmanKeyHint')}
        onChange={setEntryId}
      />
      {error && (
        <p className="field-error" role="alert">
          {error}{' '}
          <button className="btn ghost size-28" onClick={() => void connect()}>
            <RefreshCw size={12} aria-hidden="true" /> {t('http.import.retry')}
          </button>
        </p>
      )}
      {entryId && user !== null && (
        <>
          <div className="hc-imp-row hc-imp-between">
            <span className="field-hint">{user ? t('http.import.signedInAs', { user }) : t('http.import.connected')}</span>
            {workspaces.length > 0 && (
              <select className="input hc-imp-narrow" aria-label={t('http.import.workspace')} value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
                <option value="">{t('http.import.allWorkspaces')}</option>
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {collections === null ? (
            <p className="field-hint">{t('http.import.loading')}</p>
          ) : collections.length + environments.length === 0 ? (
            <p className="field-hint">{t('http.import.postmanEmpty')}</p>
          ) : (
            <div className="hc-imp-picklists">
              {list('collection', collections, t('http.import.collectionsLabel'))}
              {list('environment', environments, t('http.import.environmentsLabel'))}
            </div>
          )}
          <div className="hc-imp-actions">
            <button className="btn primary size-28" disabled={busy || picked.size === 0} onClick={() => void fetchPicked()}>
              {busy ? t('http.import.fetching') : t('http.import.fetchSelected', { count: picked.size })}
            </button>
          </div>
        </>
      )}
      {entryId && user === null && busy && <p className="field-hint">{t('http.import.connecting')}</p>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Hoppscotch
// ---------------------------------------------------------------------------

export function HoppscotchSource({ onBundle, onUseFile }: { onBundle: (b: ImportBundle) => void; onUseFile: () => void }): React.JSX.Element {
  const t = useT()
  const errorText = useErrorText()
  const [entryId, setEntryId] = useState('')
  const [server, setServer] = useState(() => readLocal(HOPP_SERVER))
  const [kind, setKind] = useState<'collection' | 'environment'>('collection')
  const [ids, setIds] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchIds = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    writeLocal(HOPP_SERVER, server.trim())
    let bundle: ImportBundle | null = null
    try {
      for (const id of ids.split(/[\s,]+/).filter(Boolean)) {
        const r: HoppscotchAnswer = await withUnlock(
          () => window.pmfOps.http.hoppscotch(entryId, server.trim(), { kind, id }),
          t('http.import.unlockReason')
        )
        if (!r.ok) return setError(errorText(r))
        const parsed = importCollectionText(r.text, id)
        if (!parsed.ok) return setError(parsed.error)
        bundle = mergeBundles(bundle, parsed.bundle)
      }
      if (bundle) onBundle(bundle)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="hc-imp-source">
      <p className="hc-imp-lead">{t('http.import.hoppLead')}</p>
      <StoredKey
        storageKey={HOPP_KEY}
        entryName={t('http.import.hoppEntryName')}
        label={t('http.import.hoppToken')}
        hint={t('http.import.hoppTokenHint')}
        onChange={setEntryId}
      />
      {entryId && (
        <>
          <div className="hc-imp-grid">
            <Field label={t('http.import.hoppServer')} hint={t('http.import.hoppServerHint')}>
              <input className="input" value={server} placeholder={HOPPSCOTCH_CLOUD_API} onChange={(e) => setServer(e.target.value)} />
            </Field>
            <Field label={t('http.import.hoppWhat')}>
              <select className="input" value={kind} onChange={(e) => setKind(e.target.value as 'collection' | 'environment')}>
                <option value="collection">{t('http.import.hoppCollection')}</option>
                <option value="environment">{t('http.import.hoppEnvironment')}</option>
              </select>
            </Field>
          </div>
          <Field label={t('http.import.hoppIds')} hint={t('http.import.hoppIdsHint')} error={error ?? undefined}>
            <div className="hc-imp-row">
              <input className="input mono" value={ids} spellCheck={false} onChange={(e) => setIds(e.target.value)} />
              <button className="btn primary size-28" disabled={busy || !ids.trim()} onClick={() => void fetchIds()}>
                {busy ? t('http.import.fetching') : t('http.import.fetch')}
              </button>
            </div>
          </Field>
        </>
      )}
      <p className="field-hint hc-imp-aside">
        <Info size={12} aria-hidden="true" />
        <span>
          {t('http.import.hoppPersonal')}{' '}
          <button className="hc-imp-link" onClick={onUseFile}>
            {t('http.import.hoppUseFile')}
          </button>
        </span>
      </p>
    </div>
  )
}
