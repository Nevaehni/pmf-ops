import { useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ClipboardPaste, FileUp, Link2, type LucideIcon } from 'lucide-react'
import { Field, Modal } from '../../common/Modal'
import { useApp, useWorkspaceServers } from '../../../store/app'
import { useApi } from '../../../store/api'
import { clsx } from '../../../lib/format'
import { sshTargetFor } from '../../../lib/ssh'
import type { Id, Route } from '../../../../../shared/apiModel'
// `importedFrom.url` syncs: no userinfo and no credential-named query parameter in it.
import { withoutCredentials } from '../../../../../shared/apiUrl'
import type { HttpVia } from '../../../../../shared/httpClient'
import { detectFormat, importCollectionText, MAX_IMPORT_CHARS, type ImportBundle } from '../../../../../shared/importCollections'
import { collectionRoute, RouteSelect } from '../collection/RouteSelect'
import { BundlePreview, CurlPreview, OpenApiPreview, type Loaded } from './importPreviews'
import { HoppscotchSource, PostmanSource } from './ImportAccounts'
import { useT } from '../../../lib/i18n'
import type { MessageKey } from '../../../../../shared/i18n'
import './import.css'

/**
 * Import, from wherever the requests are now: a file (dropped or chosen), a
 * paste, a link, a Postman account or a Hoppscotch team workspace. Whatever
 * arrives is recognised by its content — Postman or Hoppscotch collections and
 * environments, OpenAPI, or a cURL command — and previewed before anything is
 * written.
 *
 * Everything the far end wrote is rendered as text nodes. A link is fetched
 * through `http:request` on the route the user picks, like any request; the
 * two account sources go through main, which holds their keys. Nothing here
 * reads a path: a chosen file comes back as a basename and its text, and a
 * dropped one is read from the drop itself.
 */
export type ImportSource = 'file' | 'paste' | 'link' | 'postman' | 'hoppscotch'

export interface ImportDialogProps {
  onClose: () => void
  /** `curl` and `openapi` are the sources' older names: Paste and Link. */
  initialTab?: ImportSource | 'curl' | 'openapi'
  /** Re-import into this collection: its items are replaced after a confirm. */
  reimportInto?: Id
  /** Text already in hand, e.g. a file dropped on the sidebar. */
  initialText?: Loaded
}

const SOURCES: { id: ImportSource; label: MessageKey; caption: MessageKey; icon?: LucideIcon; mark?: string }[] = [
  { id: 'file', label: 'http.import.src.file', caption: 'http.import.src.fileCaption', icon: FileUp },
  { id: 'paste', label: 'http.import.src.paste', caption: 'http.import.src.pasteCaption', icon: ClipboardPaste },
  { id: 'link', label: 'http.import.src.link', caption: 'http.import.src.linkCaption', icon: Link2 },
  { id: 'postman', label: 'http.import.src.postman', caption: 'http.import.src.postmanCaption', mark: 'P' },
  { id: 'hoppscotch', label: 'http.import.src.hoppscotch', caption: 'http.import.src.hoppscotchCaption', mark: 'H' }
]

const initialSource = (tab: ImportDialogProps['initialTab']): ImportSource =>
  tab === 'curl' ? 'paste' : tab === 'openapi' ? 'link' : (tab ?? 'file')

/**
 * What the next dialog opens with: a source (the palette's "Import from
 * cURL" opens on Paste) or text already in hand (a file dropped on the
 * sidebar). Taken once, by the dialog that opens next.
 */
let pending: { source?: ImportSource; text?: Loaded } | null = null
export function setPendingImport(next: { source?: ImportSource; text?: Loaded }): void {
  pending = next
}
function takePending(): { source?: ImportSource; text?: Loaded } {
  const p = pending ?? {}
  pending = null
  return p
}

/** What a text turns out to be, and the preview for it. */
function Preview({
  loaded,
  route,
  onRoute,
  onDone,
  reimportInto,
  routeAbove
}: {
  loaded: Loaded
  route: Route
  onRoute: (r: Route) => void
  onDone: () => void
  reimportInto?: Id
  /** The source already shows Send from, so the preview does not repeat it. */
  routeAbove: boolean
}): React.JSX.Element | null {
  const t = useT()
  const into = useApi((s) => (reimportInto ? s.collections.find((c) => c.id === reimportInto) : undefined))
  const format = useMemo(() => detectFormat(loaded.text), [loaded])
  const bundle = useMemo(
    () => (format.startsWith('postman') || format.startsWith('hoppscotch') || format === 'insomnia' || format === 'unknown' ? importCollectionText(loaded.text, 'preview') : null),
    [format, loaded]
  )
  if (!loaded.text.trim()) return null
  if (format === 'curl') return reimportInto ? null : <CurlPreview text={loaded.text} onDone={onDone} />
  if (format === 'openapi') return <OpenApiPreview loaded={loaded} route={route} onRoute={onRoute} into={into} onDone={onDone} routeAbove={routeAbove} />
  if (reimportInto) return <p className="field-error" role="alert">{t('http.import.notOpenApi')}</p>
  if (!bundle || !bundle.ok) {
    return (
      <p className="field-error" role="alert">
        {bundle && !bundle.ok ? bundle.error : t('http.import.unknown')}
      </p>
    )
  }
  return <BundlePreview bundle={bundle.bundle} route={route} onRoute={onRoute} onDone={onDone} routeAbove={routeAbove} />
}

export function ImportDialog({ onClose, initialTab, reimportInto, initialText }: ImportDialogProps): React.JSX.Element {
  const t = useT()
  const into = useApi((s) => (reimportInto ? s.collections.find((c) => c.id === reimportInto) : undefined))
  const [handed] = useState(takePending)
  const text = initialText ?? handed.text
  const [source, setSource] = useState<ImportSource>(
    reimportInto ? 'link' : text ? 'file' : (handed.source ?? initialSource(initialTab))
  )
  const [loaded, setLoaded] = useState<Loaded | null>(text ?? null)
  const [bundle, setBundle] = useState<ImportBundle | null>(null)
  const [route, setRoute] = useState<Route>(into ? collectionRoute(into) : { kind: 'direct' })

  const pick = (s: ImportSource): void => {
    setSource(s)
    setLoaded(null)
    setBundle(null)
  }

  const preview = bundle ? (
    <BundlePreview bundle={bundle} route={route} onRoute={setRoute} onDone={onClose} />
  ) : loaded ? (
    <Preview loaded={loaded} route={route} onRoute={setRoute} onDone={onClose} reimportInto={reimportInto} routeAbove={source === 'link'} />
  ) : null

  return (
    <Modal
      title={into ? t('http.import.reimportTitle', { name: into.name }) : t('http.import.title')}
      subtitle={into ? undefined : t('http.import.subtitle')}
      onClose={onClose}
      size="lg"
      cancelLabel={t('common.close')}
    >
      <div className={clsx('hc-imp', into && 'hc-imp-single')}>
        {!into && (
          <div className="hc-imp-sources" role="tablist" aria-orientation="vertical" aria-label={t('http.import.from')}>
            {SOURCES.map((s) => {
              const Icon = s.icon
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={source === s.id}
                  className={clsx('hc-imp-src', source === s.id && 'is-active')}
                  onClick={() => pick(s.id)}
                >
                  <span className="hc-imp-src-icon" aria-hidden="true">
                    {Icon ? <Icon size={15} /> : <span className={`hc-imp-mark hc-imp-mark--${s.id}`}>{s.mark}</span>}
                  </span>
                  <span className="hc-imp-src-text">
                    <span className="hc-imp-src-label">{t(s.label)}</span>
                    <span className="hc-imp-src-caption">{t(s.caption)}</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
        <div className="hc-imp-body" role={into ? undefined : 'tabpanel'}>
          {source === 'file' && <FileSource onLoaded={setLoaded} loaded={loaded} />}
          {source === 'paste' && <PasteSource onLoaded={setLoaded} />}
          {source === 'link' && <LinkSource onLoaded={setLoaded} route={route} onRoute={setRoute} reimportInto={reimportInto} />}
          {source === 'postman' && <PostmanSource onBundle={setBundle} />}
          {source === 'hoppscotch' && <HoppscotchSource onBundle={setBundle} onUseFile={() => pick('file')} />}
          {preview && <div className="hc-imp-result">{preview}</div>}
        </div>
      </div>
    </Modal>
  )
}

/** Reads a dropped file in the window: its name and text, capped like a chosen one. */
export async function readDroppedFile(file: File): Promise<Loaded | { error: string }> {
  if (file.size > MAX_IMPORT_CHARS) return { error: 'too-large' }
  return { text: await file.text(), source: { fileName: file.name.split(/[\\/]/).pop() ?? file.name } }
}

function FileSource({ onLoaded, loaded }: { onLoaded: (l: Loaded | null) => void; loaded: Loaded | null }): React.JSX.Element {
  const t = useT()
  const [over, setOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const depth = useRef(0)
  const choose = async (): Promise<void> => {
    setError(null)
    try {
      const chosen = await window.pmfOps.http.chooseSpecFile()
      if (!chosen) return
      if ('error' in chosen) return setError(chosen.error)
      // Main hands over the basename only: `importedFrom` syncs, and a path is
      // a map of this machine's directories (SEC-L6).
      onLoaded({ text: chosen.text, source: { fileName: chosen.name } })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <div className="hc-imp-source">
      <div
        className={clsx('hc-imp-drop', over && 'is-over')}
        onDragEnter={(e) => {
          e.preventDefault()
          depth.current++
          setOver(true)
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => {
          depth.current = Math.max(0, depth.current - 1)
          if (depth.current === 0) setOver(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          depth.current = 0
          setOver(false)
          const file = e.dataTransfer.files[0]
          if (!file) return
          void readDroppedFile(file).then((r) => ('error' in r ? setError(t('http.import.fileTooLarge')) : (setError(null), onLoaded(r))))
        }}
      >
        <FileUp size={22} aria-hidden="true" />
        <div className="hc-imp-drop-title">{loaded?.source.fileName ?? t('http.import.dropTitle')}</div>
        <div className="field-hint">{t('http.import.dropHint')}</div>
        <button className="btn secondary size-28" onClick={() => void choose()}>
          {loaded ? t('http.import.chooseAnother') : t('http.import.chooseFile')}
        </button>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function PasteSource({ onLoaded }: { onLoaded: (l: Loaded | null) => void }): React.JSX.Element {
  const t = useT()
  const [text, setText] = useState('')
  return (
    <div className="hc-imp-source">
      <Field label={t('http.import.pasteLabel')} hint={t('http.import.pasteHint')}>
        <textarea
          className="input mono hc-imp-text"
          rows={8}
          value={text}
          autoFocus
          spellCheck={false}
          aria-label={t('http.import.pasteLabel')}
          placeholder="curl https://api.example.com/items -H 'Accept: application/json'"
          onChange={(e) => {
            setText(e.target.value)
            onLoaded(e.target.value.trim() ? { text: e.target.value, source: {} } : null)
          }}
        />
      </Field>
    </div>
  )
}

function LinkSource({
  onLoaded,
  route,
  onRoute,
  reimportInto
}: {
  onLoaded: (l: Loaded | null) => void
  route: Route
  onRoute: (r: Route) => void
  reimportInto?: Id
}): React.JSX.Element {
  const t = useT()
  const servers = useWorkspaceServers()
  const workspaceId = useApp((s) => s.activeWorkspaceId)
  const collections = useApi(useShallow((s) => s.collectionsIn(workspaceId)))
  const into = reimportInto ? collections.find((c) => c.id === reimportInto) : undefined
  const [url, setUrl] = useState(into?.importedFrom?.url ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchUrl = async (): Promise<void> => {
    let via: HttpVia = { kind: 'direct' }
    if (route.kind === 'server') {
      const server = servers.find((s) => s.id === route.serverId)
      // A route that no longer exists is refused, never quietly sent direct.
      if (!server) return setError(t('http.import.serverGone'))
      via = { kind: 'server', server: sshTargetFor(server) }
    } else if (route.kind === 'vpn') via = { kind: 'vpn', vpnProfileId: route.vpnProfileId }
    setBusy(true)
    setError(null)
    try {
      const res = await window.pmfOps.http.request({
        url: url.trim(),
        method: 'GET',
        headers: { Accept: 'application/json, application/yaml;q=0.9, */*;q=0.5' },
        via,
        maxRedirects: 5
      })
      if (!res.ok) return setError(res.error)
      if (res.status < 200 || res.status >= 300) return setError(t('http.import.serverAnswered', { status: res.status, statusText: res.statusText }))
      if (res.truncated) return setError(t('http.import.tooLarge'))
      onLoaded({ text: new TextDecoder().decode(res.body), source: { url: withoutCredentials(url.trim()) } })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const chooseFile = async (): Promise<void> => {
    setError(null)
    const chosen = await window.pmfOps.http.chooseSpecFile()
    if (!chosen) return
    if ('error' in chosen) return setError(chosen.error)
    onLoaded({ text: chosen.text, source: { fileName: chosen.name } })
  }

  // Imported from a file: only its name was kept (SEC-L6), so the way back is
  // picking it again, and that is offered first rather than a blank URL.
  const fileName = into?.importedFrom?.fileName
  return (
    <div className="hc-imp-source">
      {fileName && (
        // Not a <Field>: that is a <label>, which would rename the button after itself.
        <div className="field" role="group" aria-label={t('http.import.fromFile')}>
          <span className="field-label">{t('http.import.fromFile')}</span>
          <span className="field-control">
            <button className="btn primary size-28" autoFocus onClick={() => void chooseFile()}>
              {t('http.import.chooseAgain', { file: fileName })}
            </button>
          </span>
          <span className="field-hint">{t('http.import.importedFromFile', { name: into?.name ?? '', file: fileName })}</span>
        </div>
      )}
      <Field label={fileName ? t('http.import.orFromUrl') : t('http.import.fromUrl')} error={error ?? undefined} hint={t('http.import.fromUrlHint')}>
        <div className="hc-imp-row">
          <input
            className="input"
            value={url}
            autoFocus={!fileName}
            aria-label={t('http.import.linkUrl')}
            placeholder="https://api.example.com/openapi.json"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && url.trim() && !busy && void fetchUrl()}
          />
          <button className="btn secondary size-28" disabled={busy || !url.trim()} onClick={() => void fetchUrl()}>
            {busy ? t('http.import.fetching') : t('http.import.fetch')}
          </button>
        </div>
      </Field>
      <Field label={t('http.import.sendFrom')} hint={t('http.import.sendFromHint')}>
        <RouteSelect value={route} onChange={onRoute} />
      </Field>
    </div>
  )
}
