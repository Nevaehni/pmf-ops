import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { AlertTriangle } from 'lucide-react'
import { Field } from '../../common/Modal'
import { useApp } from '../../../store/app'
import { useApi } from '../../../store/api'
import { useHttp } from '../../../store/http'
import { toast } from '../../../store/toast'
import { parseCurl } from '../../../../../shared/curl'
import { parseOpenApi } from '../../../../../shared/openapiImport'
import { requestsFromOpenApi } from '../../../../../shared/apiOpenApi'
import { stableId, type ApiCollectionV2, type Item, type Route } from '../../../../../shared/apiModel'
import type { ImportBundle } from '../../../../../shared/importCollections'
import { RouteSelect } from '../collection/RouteSelect'
import { commitBundle } from './importCommit'
import { useT } from '../../../lib/i18n'

/** Text the dialog has in hand, and where it came from. */
export interface Loaded {
  text: string
  source: { url?: string; fileName?: string }
}

const countRequests = (items: Item[]): number =>
  items.reduce((n, i) => n + (i.kind === 'folder' ? countRequests(i.items) : 1), 0)

/** Things that did not come across, as a quiet list under the summary. */
export function ImportNotes({ notes, label }: { notes: string[]; label: string }): React.JSX.Element | null {
  if (notes.length === 0) return null
  return (
    <ul className="hc-imp-notes" aria-label={label}>
      {notes.map((n) => (
        <li key={n}>
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{n}</span>
        </li>
      ))}
    </ul>
  )
}

/** A cURL command: open it as a tab, or save it straight into a collection. */
export function CurlPreview({ text, onDone }: { text: string; onDone: () => void }): React.JSX.Element {
  const [target, setTarget] = useState('')
  const workspaceId = useApp((s) => s.activeWorkspaceId)
  const collections = useApi(useShallow((s) => s.collectionsIn(workspaceId)))
  const parsed = useMemo(() => parseCurl(text), [text])
  const t = useT()
  if (!parsed.ok) return <p className="field-error" role="alert">{parsed.error}</p>
  const request = parsed.request
  return (
    <div className="hc-imp-preview" aria-label={t('http.import.preview')}>
      <div className="hc-imp-kind">{t('http.import.kindCurl')}</div>
      <div className="mono hc-imp-line">
        {request.method} {request.url}
      </div>
      <div className="field-hint">
        {request.auth.type !== 'none'
          ? t('http.import.summaryAuth', { count: request.headers.length, mode: request.body.mode, auth: request.auth.type })
          : t('http.import.summary', { count: request.headers.length, mode: request.body.mode })}
      </div>
      <ImportNotes notes={parsed.notes} label={t('http.import.notes')} />
      <div className="hc-imp-actions">
        <button
          className="btn primary size-28"
          onClick={() => {
            useHttp.getState().openScratch('http', request)
            onDone()
          }}
        >
          {t('http.import.openInNewTab')}
        </button>
        <span className="hc-imp-or">{t('http.import.or')}</span>
        <select className="input" aria-label={t('http.import.saveToCollection')} value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">{t('http.import.saveToOption')}</option>
          {collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <button
          className="btn secondary size-28"
          disabled={!target}
          onClick={() => {
            useApi.getState().addItem(target, null, request)
            useHttp.getState().openRequest({ collectionId: target, requestId: request.id })
            onDone()
          }}
        >
          {t('common.save')}
        </button>
      </div>
    </div>
  )
}

/** An OpenAPI description: a new collection, or a re-import into `into`. */
export function OpenApiPreview({
  loaded,
  route,
  onRoute,
  into,
  onDone,
  routeAbove = false
}: {
  loaded: Loaded
  route: Route
  onRoute: (r: Route) => void
  into?: ApiCollectionV2
  onDone: () => void
  routeAbove?: boolean
}): React.JSX.Element {
  const t = useT()
  const parsed = useMemo(() => parseOpenApi(loaded.text, loaded.source), [loaded])
  const preview = useMemo(() => (parsed.ok ? requestsFromOpenApi(parsed.doc) : null), [parsed])
  const title = parsed.ok ? (parsed.doc.info as { title?: unknown } | undefined)?.title : undefined
  const [name, setName] = useState(typeof title === 'string' ? title.slice(0, 100) : (loaded.source.fileName ?? ''))
  const [confirming, setConfirming] = useState(false)
  if (!parsed.ok || !preview) return <p className="field-error" role="alert">{parsed.ok ? '' : parsed.error}</p>
  const count = countRequests(preview.items)

  const commit = (): void => {
    const api = useApi.getState()
    const id = into ? into.id : api.createCollection(name.trim() || t('http.import.defaultName'), route)
    const { items, baseUrl } = requestsFromOpenApi(parsed.doc, { idSeed: id })
    api.replaceItems(id, items)
    const current = useApi.getState().collections.find((c) => c.id === id)
    const hasBaseUrl = current?.variables.some((v) => v.key === 'baseUrl')
    api.updateCollection(id, {
      importedFrom: { kind: 'openapi', ...loaded.source, at: new Date().toISOString() },
      needsReimport: false,
      ...(hasBaseUrl || !current
        ? {}
        : { variables: [...current.variables, { id: stableId('var', id, 'baseUrl', '0'), key: 'baseUrl', value: baseUrl ?? '', enabled: true }] })
    })
    useHttp.getState().setExpanded(id, true)
    toast(t('http.import.importedOne', { name: into?.name ?? (name.trim() || t('http.import.defaultName')), count }), 'ok')
    onDone()
  }

  return (
    <div className="hc-imp-preview" aria-label={t('http.import.report')}>
      <div className="hc-imp-kind">{t('http.import.kindOpenApi')}</div>
      <div>{t('http.import.requestsInFolders', { count, folders: preview.items.filter((i) => i.kind === 'folder').length })}</div>
      <div className="field-hint">{preview.baseUrl ? t('http.import.baseUrl', { url: preview.baseUrl }) : t('http.import.noBaseUrl')}</div>
      <ImportNotes
        label={t('http.import.skipped')}
        notes={[
          ...(parsed.externalRefs > 0 ? [t('http.import.externalRefs', { count: parsed.externalRefs })] : []),
          ...preview.skipped.map((s) => `${s.method} ${s.path}: ${s.reason}`)
        ]}
      />
      {!into && (
        <div className="hc-imp-grid">
          <Field label={t('http.import.collectionName')}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          {!routeAbove && (
            <Field label={t('http.import.sendFrom')} hint={t('http.import.sendFromHint')}>
              <RouteSelect value={route} onChange={onRoute} />
            </Field>
          )}
        </div>
      )}
      <div className="hc-imp-actions">
        {into && confirming ? (
          <>
            <span className="field-error" role="alert">
              {t('http.import.replaceConfirm', { name: into.name, count })}
            </span>
            <button className="btn danger size-28" onClick={commit}>
              {t('http.import.replace')}
            </button>
            <button className="btn secondary size-28" onClick={() => setConfirming(false)}>
              {t('http.import.keep')}
            </button>
          </>
        ) : (
          <button className="btn primary size-28" onClick={() => (into ? setConfirming(true) : commit())}>
            {into ? t('http.import.reimportInto', { name: into.name }) : t('http.import.createCollection')}
          </button>
        )}
      </div>
    </div>
  )
}

/** Postman or Hoppscotch collections and environments. */
export function BundlePreview({
  bundle,
  route,
  onRoute,
  onDone,
  routeAbove = false
}: {
  bundle: ImportBundle
  route: Route
  onRoute: (r: Route) => void
  onDone: () => void
  routeAbove?: boolean
}): React.JSX.Element {
  const t = useT()
  const [names, setNames] = useState<Record<number, string>>({})
  const one = bundle.collections.length === 1
  const commit = (): void => {
    const done = commitBundle(bundle, route, names)
    const first = names[0]?.trim() || bundle.collections[0]?.name
    toast(
      done.collections.length === 1 && done.environments.length === 0
        ? t('http.import.importedOne', { name: first ?? '', count: bundle.requests })
        : t('http.import.importedMany', { collections: done.collections.length, environments: done.environments.length }),
      'ok'
    )
    onDone()
  }
  const label = bundle.format === 'postman' ? t('http.import.kindPostman') : t('http.import.kindHoppscotch')
  return (
    <div className="hc-imp-preview" aria-label={t('http.import.report')}>
      <div className="hc-imp-kind">{label}</div>
      <div>
        {[
          bundle.collections.length > 0 ? t('http.import.requestsInFolders', { count: bundle.requests, folders: bundle.folders }) : '',
          bundle.environments.length > 0 ? t('http.import.environmentsCount', { count: bundle.environments.length }) : ''
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {!one && bundle.collections.length > 0 && (
        <ul className="hc-imp-list" aria-label={t('http.import.collectionsLabel')}>
          {bundle.collections.map((c) => (
            <li key={c.name}>
              <span>{c.name}</span>
              <span className="field-hint">{t('http.import.requestCount', { count: countRequests(c.items) })}</span>
            </li>
          ))}
        </ul>
      )}
      {bundle.environments.length > 0 && (
        <ul className="hc-imp-list" aria-label={t('http.import.environmentsLabel')}>
          {bundle.environments.map((e) => (
            <li key={e.name}>
              <span>{e.name}</span>
              <span className="field-hint">
                {t('http.import.variableCount', { count: e.variables.length })}
                {e.production ? ` · ${t('http.import.production')}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      <ImportNotes notes={bundle.notes} label={t('http.import.notes')} />
      {bundle.collections.length > 0 && (
        <div className="hc-imp-grid">
          {one && (
            <Field label={t('http.import.collectionName')}>
              <input
                className="input"
                value={names[0] ?? bundle.collections[0].name}
                onChange={(e) => setNames({ 0: e.target.value })}
              />
            </Field>
          )}
          {!routeAbove && (
            <Field label={t('http.import.sendFrom')} hint={t('http.import.sendFromHint')}>
              <RouteSelect value={route} onChange={onRoute} />
            </Field>
          )}
        </div>
      )}
      <div className="hc-imp-actions">
        <button className="btn primary size-28" onClick={commit} disabled={bundle.collections.length + bundle.environments.length === 0}>
          {t('http.import.importButton')}
        </button>
      </div>
    </div>
  )
}
