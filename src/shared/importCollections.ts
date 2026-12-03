/**
 * Collections and environments from other API clients: Postman (collection
 * v2.0 and v2.1, environments, and the Postman API's `{ collection }` /
 * `{ environment }` wrappers) and Hoppscotch (collection and environment
 * exports, REST and GraphQL).
 *
 * Pure: no network and no filesystem. The text comes from a file the user
 * chose, a paste, a link fetched through `http:request`, or the Postman API
 * read in main; this module only maps it. Hostile input is expected: every
 * lookup is `Object.hasOwn`, nesting and size are capped, and nothing the far
 * end wrote is ever used as an id.
 *
 * What does not map is reported, never silently dropped: scripts (PMF Ops does
 * not run them), saved examples, auth types the client has no editor for, and
 * Postman's `{{$dynamic}}` variables.
 */

import {
  isReferenceOnly,
  stableId,
  type Auth,
  type Body,
  type Environment,
  type GraphQlRequest,
  type HostColor,
  type HttpRequest,
  type Id,
  type Item,
  type MultipartRow,
  type Row,
  type Variable
} from './apiModel'
import { pathParamNames, splitUrl, withParams } from './apiUrl'
import { st } from './i18n'

export type ImportFormat =
  | 'curl'
  | 'openapi'
  | 'postman-collection'
  | 'postman-environment'
  | 'hoppscotch-collection'
  | 'hoppscotch-environment'
  | 'insomnia'
  | 'unknown'

/** A collection as imported: what `createCollection` + `replaceItems` need. */
export interface ImportedCollection {
  name: string
  description?: string
  items: Item[]
  variables: Variable[]
  auth: Exclude<Auth, { type: 'inherit' }>
}

export interface ImportedEnvironment {
  name: string
  production: boolean
  variables: Variable[]
}

export interface ImportBundle {
  format: 'postman' | 'hoppscotch'
  collections: ImportedCollection[]
  environments: ImportedEnvironment[]
  requests: number
  folders: number
  /** What did not come across, in the user's words. */
  notes: string[]
}

export type ImportResult = { ok: true; bundle: ImportBundle } | { ok: false; error: string }

/** The largest text accepted: the same ceiling as an OpenAPI file. */
export const MAX_IMPORT_CHARS = 32 * 1024 * 1024
const MAX_DEPTH = 32
const MAX_REQUESTS = 10_000
const MAX_NAME = 200

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = (o: unknown, k: string): unknown => (isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined)
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '')
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const nameOf = (v: unknown, fallback: string): string => str(v).trim().slice(0, MAX_NAME) || fallback
const PROD_NAME = /\bprod(uction)?\b/i

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

function unwrapPostman(raw: unknown): unknown {
  // The Postman API answers `{ collection: {...} }` and `{ environment: {...} }`.
  if (isObj(raw) && Object.keys(raw).length === 1) {
    const inner = own(raw, 'collection') ?? own(raw, 'environment')
    if (isObj(inner)) return inner
  }
  return raw
}

const isHoppCollection = (v: unknown): boolean => isObj(v) && Array.isArray(own(v, 'folders')) && Array.isArray(own(v, 'requests'))
const isHoppEnvironment = (v: unknown): boolean =>
  isObj(v) &&
  typeof own(v, 'name') === 'string' &&
  Array.isArray(own(v, 'variables')) &&
  !Array.isArray(own(v, 'requests')) &&
  !Array.isArray(own(v, 'values'))

/** Which format a parsed JSON value is. */
export function detectJson(raw: unknown): ImportFormat {
  const v = unwrapPostman(raw)
  if (Array.isArray(v)) {
    if (v.length > 0 && v.every(isHoppCollection)) return 'hoppscotch-collection'
    if (v.length > 0 && v.every(isHoppEnvironment)) return 'hoppscotch-environment'
    return 'unknown'
  }
  if (!isObj(v)) return 'unknown'
  if (typeof own(v, 'openapi') === 'string' || own(v, 'swagger') !== undefined) return 'openapi'
  if (own(v, '_type') === 'export' && Array.isArray(own(v, 'resources'))) return 'insomnia'
  const info = own(v, 'info')
  if (isObj(info) && (Array.isArray(own(v, 'item')) || /postman/i.test(str(own(info, 'schema'))))) return 'postman-collection'
  if (own(v, '_postman_variable_scope') === 'environment' || (Array.isArray(own(v, 'values')) && typeof own(v, 'name') === 'string')) {
    return 'postman-environment'
  }
  if (isHoppCollection(v)) return 'hoppscotch-collection'
  if (isHoppEnvironment(v)) return 'hoppscotch-environment'
  return 'unknown'
}

/** Which format a pasted, dropped or fetched text is, without fully parsing it. */
export function detectFormat(text: string): ImportFormat {
  const t = text.trim()
  if (/^(\$\s*)?curl\s/i.test(t)) return 'curl'
  if (/^[{[]/.test(t)) {
    try {
      return detectJson(JSON.parse(t))
    } catch {
      return 'unknown'
    }
  }
  // YAML: only OpenAPI is written that way.
  if (/^(openapi|swagger)\s*:/m.test(t)) return 'openapi'
  return 'unknown'
}

// ---------------------------------------------------------------------------
// Shared mapping helpers
// ---------------------------------------------------------------------------

interface Ctx {
  seed: string
  requests: number
  folders: number
  scripts: number
  examples: number
  unsupportedAuth: Set<string>
  literalSecrets: number
  truncated: boolean
  /** Rewrites a value's variable syntax into `{{name}}`. */
  vars: (s: string) => string
}

function newCtx(seed: string, vars: (s: string) => string = (s) => s): Ctx {
  return {
    seed,
    requests: 0,
    folders: 0,
    scripts: 0,
    examples: 0,
    unsupportedAuth: new Set(),
    literalSecrets: 0,
    truncated: false,
    vars
  }
}

const rowsOf = (
  list: unknown,
  ctx: Ctx,
  idBase: string,
  pick: (o: Obj) => { key: unknown; value: unknown; enabled: boolean; description?: unknown }
): Row[] =>
  arr(list)
    .filter(isObj)
    .map((o, i) => {
      const p = pick(o)
      const description = str(p.description)
      return {
        id: stableId('row', idBase, String(i)),
        enabled: p.enabled,
        key: ctx.vars(str(p.key)),
        value: ctx.vars(str(p.value)),
        ...(description ? { description } : {})
      }
    })
    .filter((r) => r.key !== '' || r.value !== '')

function countSecret(auth: Auth, ctx: Ctx): void {
  const secret = auth.type === 'bearer' ? auth.token : auth.type === 'basic' ? auth.password : auth.type === 'apikey' ? auth.value : ''
  if (secret && !isReferenceOnly(secret)) ctx.literalSecrets++
}

/** A URL with its query split into rows, and `:name` segments listed. */
function urlParts(raw: string, extraQuery: Row[], pathValues: Map<string, string>, idBase: string): Pick<HttpRequest, 'url' | 'params' | 'pathParams'> {
  const { base, query } = splitUrl(raw)
  const params = [...query, ...extraQuery].map((r, i) => ({ ...r, id: stableId('row', idBase, 'params', String(i)) }))
  const url = withParams(base, params)
  const pathParams = pathParamNames(url).map((name, i) => ({
    id: stableId('row', idBase, 'path', String(i)),
    enabled: true,
    key: name,
    value: pathValues.get(name) ?? ''
  }))
  return { url, params, pathParams }
}

const JSON_TYPE = /json/i
const XML_TYPE = /xml/i

function httpRequest(id: Id, name: string, method: string, parts: Pick<HttpRequest, 'url' | 'params' | 'pathParams'>, headers: Row[], auth: Auth, body: Body, description?: string): HttpRequest {
  return {
    kind: 'http',
    id,
    name,
    method: /^[A-Za-z]{1,16}$/.test(method) ? method.toUpperCase() : 'GET',
    ...parts,
    headers,
    auth,
    body,
    settings: { followRedirects: true, maxRedirects: 5 },
    ...(description ? { description } : {})
  }
}

function notesFor(ctx: Ctx): string[] {
  const notes: string[] = []
  if (ctx.truncated) notes.push(st('shared.importCollections.truncated', { count: MAX_REQUESTS }))
  if (ctx.scripts > 0) notes.push(st('shared.importCollections.scripts', { count: ctx.scripts }))
  if (ctx.examples > 0) notes.push(st('shared.importCollections.examples', { count: ctx.examples }))
  if (ctx.unsupportedAuth.size > 0) {
    notes.push(st('shared.importCollections.unsupportedAuth', { types: [...ctx.unsupportedAuth].sort().join(', ') }))
  }
  if (ctx.literalSecrets > 0) notes.push(st('shared.importCollections.literalSecrets', { count: ctx.literalSecrets }))
  return notes
}

function environmentOut(name: string, variables: Variable[]): ImportedEnvironment {
  return { name, production: PROD_NAME.test(name), variables }
}

/** A colour for the n-th imported environment, so two of them can be told apart. */
export function environmentColor(index: number): HostColor {
  const colors: HostColor[] = ['blue', 'jade', 'violet', 'olive', 'pink', 'rust']
  return colors[index % colors.length]
}

/** An `Environment` for the store, from an imported one. */
export function toEnvironment(env: ImportedEnvironment, workspaceId: Id, id: Id, index: number): Environment {
  return {
    id,
    workspaceId,
    name: env.name,
    color: env.production ? 'rust' : environmentColor(index),
    production: env.production,
    variables: env.variables
  }
}

// ---------------------------------------------------------------------------
// Postman
// ---------------------------------------------------------------------------

/** Postman v2.1 writes auth params as `[{key, value}]`; v2.0 as `{key: value}`. */
function postmanAuthParams(auth: Obj, type: string): Map<string, string> {
  const out = new Map<string, string>()
  const p = own(auth, type)
  if (Array.isArray(p)) {
    for (const kv of p) if (isObj(kv)) out.set(str(own(kv, 'key')), str(own(kv, 'value')))
  } else if (isObj(p)) {
    for (const k of Object.keys(p)) out.set(k, str(p[k]))
  }
  return out
}

/** Postman auth → ours. Absent means inherit; a type we cannot edit is reported and inherited. */
function postmanAuth(auth: unknown, ctx: Ctx): Auth {
  if (!isObj(auth)) return { type: 'inherit' }
  const type = str(own(auth, 'type'))
  const p = postmanAuthParams(auth, type)
  const v = (k: string): string => ctx.vars(p.get(k) ?? '')
  let out: Auth
  switch (type) {
    case 'noauth':
      return { type: 'none' }
    case 'inherit':
    case '':
      return { type: 'inherit' }
    case 'bearer':
      out = { type: 'bearer', token: v('token') }
      break
    case 'basic':
      out = { type: 'basic', username: v('username'), password: v('password') }
      break
    case 'apikey':
      out = { type: 'apikey', name: v('key'), value: v('value'), in: p.get('in') === 'query' ? 'query' : 'header' }
      break
    default:
      ctx.unsupportedAuth.add(type)
      return { type: 'inherit' }
  }
  countSecret(out, ctx)
  return out
}

function postmanUrl(url: unknown, ctx: Ctx, idBase: string): Pick<HttpRequest, 'url' | 'params' | 'pathParams'> {
  if (typeof url === 'string') return urlParts(ctx.vars(url), [], new Map(), idBase)
  if (!isObj(url)) return urlParts('', [], new Map(), idBase)
  const pathValues = new Map<string, string>()
  for (const v of arr(own(url, 'variable'))) if (isObj(v)) pathValues.set(str(own(v, 'key')), ctx.vars(str(own(v, 'value'))))
  const query = rowsOf(own(url, 'query'), ctx, `${idBase}/q`, (o) => ({
    key: own(o, 'key'),
    value: own(o, 'value'),
    enabled: own(o, 'disabled') !== true,
    description: own(o, 'description')
  }))
  let raw = str(own(url, 'raw'))
  if (raw) {
    // `raw` carries the enabled query already; the disabled rows only live in
    // `query`, so that list wins when there is one.
    const split = splitUrl(raw)
    raw = split.base
    if (!Array.isArray(own(url, 'query'))) query.push(...split.query.map((r) => ({ ...r, key: ctx.vars(r.key), value: ctx.vars(r.value) })))
  } else {
    const protocol = str(own(url, 'protocol'))
    const hostValue = own(url, 'host')
    const host = Array.isArray(hostValue) ? hostValue.map(str).join('.') : str(hostValue)
    const pathValue = own(url, 'path')
    const path = Array.isArray(pathValue) ? pathValue.map(str).join('/') : str(pathValue)
    const port = str(own(url, 'port'))
    raw = `${protocol ? `${protocol}://` : ''}${host}${port ? `:${port}` : ''}${path ? `/${path.replace(/^\//, '')}` : ''}`
  }
  return urlParts(ctx.vars(raw), query, pathValues, idBase)
}

function postmanBody(body: unknown, headers: Row[], ctx: Ctx, idBase: string): Body | { graphql: { query: string; variables: string } } {
  if (!isObj(body) || own(body, 'disabled') === true) return { mode: 'none' }
  const mode = str(own(body, 'mode'))
  if (mode === 'raw') {
    const text = ctx.vars(str(own(body, 'raw')))
    if (!text) return { mode: 'none' }
    const language = str(own(own(own(body, 'options'), 'raw'), 'language'))
    const contentType = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value ?? ''
    if (language === 'json' || JSON_TYPE.test(contentType)) return { mode: 'json', text }
    if (language === 'xml' || XML_TYPE.test(contentType)) return { mode: 'xml', text }
    return { mode: 'text', text }
  }
  if (mode === 'urlencoded') {
    const rows = rowsOf(own(body, 'urlencoded'), ctx, `${idBase}/form`, (o) => ({
      key: own(o, 'key'),
      value: own(o, 'value'),
      enabled: own(o, 'disabled') !== true,
      description: own(o, 'description')
    }))
    return { mode: 'urlencoded', rows }
  }
  if (mode === 'formdata') {
    const rows: MultipartRow[] = arr(own(body, 'formdata'))
      .filter(isObj)
      .map((o, i) => {
        const file = own(o, 'type') === 'file'
        const src = own(o, 'src')
        const path = Array.isArray(src) ? str(src[0]) : str(src)
        // A path names a file on someone else's machine: its name only, chosen again here.
        const fileName = path.split(/[\\/]/).filter(Boolean).pop()
        return {
          id: stableId('row', idBase, 'multipart', String(i)),
          enabled: own(o, 'disabled') !== true,
          key: ctx.vars(str(own(o, 'key'))),
          value: file ? '' : ctx.vars(str(own(o, 'value'))),
          kind: file ? ('file' as const) : ('text' as const),
          ...(file && fileName ? { fileName } : {})
        }
      })
    return { mode: 'multipart', rows }
  }
  if (mode === 'file') {
    const src = str(own(own(body, 'file'), 'src'))
    const fileName = src.split(/[\\/]/).filter(Boolean).pop()
    return { mode: 'binary', ...(fileName ? { fileName } : {}) }
  }
  if (mode === 'graphql') {
    const g = own(body, 'graphql')
    return { graphql: { query: ctx.vars(str(own(g, 'query'))), variables: ctx.vars(str(own(g, 'variables'))) } }
  }
  return { mode: 'none' }
}

function postmanDescription(d: unknown): string {
  return isObj(d) ? str(own(d, 'content')) : str(d)
}

function countEvents(events: unknown, ctx: Ctx): void {
  for (const e of arr(events)) {
    const exec = own(own(e, 'script'), 'exec')
    const code = Array.isArray(exec) ? exec.map(str).join('\n') : str(exec)
    if (code.trim()) ctx.scripts++
  }
}

function postmanItems(list: unknown, ctx: Ctx, depth: number, path: string, inherited: Auth): Item[] {
  if (depth > MAX_DEPTH) return []
  const out: Item[] = []
  arr(list).forEach((raw, i) => {
    if (!isObj(raw)) return
    if (ctx.requests >= MAX_REQUESTS) {
      ctx.truncated = true
      return
    }
    const at = `${path}/${i}`
    countEvents(own(raw, 'event'), ctx)
    if (Array.isArray(own(raw, 'item'))) {
      // A folder's auth applies to everything inside that inherits; ours has no
      // folder auth, so it is written onto those requests instead.
      const own_ = postmanAuth(own(raw, 'auth'), ctx)
      ctx.folders++
      out.push({
        kind: 'folder',
        id: stableId('fld', ctx.seed, at),
        name: nameOf(own(raw, 'name'), st('shared.importCollections.folder')),
        items: postmanItems(own(raw, 'item'), ctx, depth + 1, at, own_.type === 'inherit' ? inherited : own_)
      })
      return
    }
    const req = own(raw, 'request')
    if (req === undefined) return
    ctx.examples += arr(own(raw, 'response')).length
    ctx.requests++
    const id = stableId('req', ctx.seed, at)
    // A request may be a bare URL string.
    const r: Obj = typeof req === 'string' ? { url: req, method: 'GET' } : isObj(req) ? req : {}
    const headerList = own(r, 'header')
    const headers =
      typeof headerList === 'string'
        ? rowsOf(
            headerList.split(/\r?\n/).map((line) => ({ key: line.split(':')[0]?.trim(), value: line.slice(line.indexOf(':') + 1).trim() })),
            ctx,
            `${id}/h`,
            (o) => ({ key: own(o, 'key'), value: own(o, 'value'), enabled: true })
          )
        : rowsOf(headerList, ctx, `${id}/h`, (o) => ({
            key: own(o, 'key'),
            value: own(o, 'value'),
            enabled: own(o, 'disabled') !== true,
            description: own(o, 'description')
          }))
    let auth = postmanAuth(own(r, 'auth'), ctx)
    if (auth.type === 'inherit' && inherited.type !== 'inherit') auth = inherited
    const name = nameOf(own(raw, 'name'), st('shared.importCollections.request'))
    const parts = postmanUrl(own(r, 'url'), ctx, id)
    const description = postmanDescription(own(r, 'description')) || postmanDescription(own(raw, 'description'))
    const body = postmanBody(own(r, 'body'), headers, ctx, id)
    if ('graphql' in body) {
      const gql: GraphQlRequest = {
        kind: 'graphql',
        id,
        name,
        url: parts.url,
        headers,
        auth,
        query: body.graphql.query,
        variables: body.graphql.variables,
        settings: {},
        ...(description ? { description } : {})
      }
      out.push(gql)
      return
    }
    out.push(httpRequest(id, name, str(own(r, 'method')) || 'GET', parts, headers, auth, body, description))
  })
  return out
}

function postmanVariables(list: unknown, idBase: string, ctx: Ctx): { variables: Variable[]; secrets: number } {
  let secrets = 0
  const variables = arr(list)
    .filter(isObj)
    .map((v, i) => {
      if (own(v, 'type') === 'secret' && str(own(v, 'value'))) secrets++
      return {
        id: stableId('var', idBase, String(i)),
        key: str(own(v, 'key')),
        value: ctx.vars(str(own(v, 'value'))),
        enabled: own(v, 'disabled') !== true && own(v, 'enabled') !== false
      }
    })
    .filter((v) => v.key !== '')
  return { variables, secrets }
}

const DYNAMIC = /\{\{\s*\$[A-Za-z]/

/** A Postman collection (v2.0 or v2.1, bare or as the Postman API wraps it). */
export function importPostmanCollection(raw: unknown, seed: string): ImportResult {
  const doc = unwrapPostman(raw)
  if (detectJson(doc) !== 'postman-collection') return { ok: false, error: st('shared.importCollections.notPostman') }
  const info = own(doc, 'info')
  if (/v1\.0\.0/.test(str(own(info, 'schema')))) return { ok: false, error: st('shared.importCollections.postmanV1') }
  const ctx = newCtx(seed)
  countEvents(own(doc, 'event'), ctx)
  const auth = postmanAuth(own(doc, 'auth'), ctx)
  const items = postmanItems(own(doc, 'item'), ctx, 0, '', { type: 'inherit' })
  const { variables, secrets } = postmanVariables(own(doc, 'variable'), `${seed}/vars`, ctx)
  const notes = notesFor(ctx)
  if (secrets > 0) notes.push(st('shared.importCollections.secretVariables', { count: secrets }))
  if (DYNAMIC.test(JSON.stringify(doc))) notes.push(st('shared.importCollections.dynamicVariables'))
  const description = postmanDescription(own(info, 'description'))
  return {
    ok: true,
    bundle: {
      format: 'postman',
      collections: [
        {
          name: nameOf(own(info, 'name'), st('shared.importCollections.collection')),
          ...(description ? { description } : {}),
          items,
          variables,
          auth: auth.type === 'inherit' ? { type: 'none' } : auth
        }
      ],
      environments: [],
      requests: ctx.requests,
      folders: ctx.folders,
      notes
    }
  }
}

/** A Postman environment (bare, or as the Postman API wraps it). */
export function importPostmanEnvironment(raw: unknown, seed: string): ImportResult {
  const doc = unwrapPostman(raw)
  if (detectJson(doc) !== 'postman-environment') return { ok: false, error: st('shared.importCollections.notPostman') }
  const ctx = newCtx(seed)
  const { variables, secrets } = postmanVariables(own(doc, 'values'), `${seed}/env`, ctx)
  const notes = secrets > 0 ? [st('shared.importCollections.secretVariables', { count: secrets })] : []
  return {
    ok: true,
    bundle: {
      format: 'postman',
      collections: [],
      environments: [environmentOut(nameOf(own(doc, 'name'), st('shared.importCollections.environment')), variables)],
      requests: 0,
      folders: 0,
      notes
    }
  }
}

// ---------------------------------------------------------------------------
// Hoppscotch
// ---------------------------------------------------------------------------

/** Hoppscotch writes variables as `<<name>>`. */
const hoppVars = (s: string): string => s.replace(/<<\s*([A-Za-z0-9_.-]+)\s*>>/g, '{{$1}}')

function hoppAuth(auth: unknown, ctx: Ctx): Auth {
  if (!isObj(auth)) return { type: 'inherit' }
  if (own(auth, 'authActive') === false) return { type: 'none' }
  const type = str(own(auth, 'authType'))
  const v = (k: string): string => ctx.vars(str(own(auth, k)))
  let out: Auth
  switch (type) {
    case 'none':
      return { type: 'none' }
    case 'inherit':
    case '':
      return { type: 'inherit' }
    case 'bearer':
      out = { type: 'bearer', token: v('token') }
      break
    case 'basic':
      out = { type: 'basic', username: v('username'), password: v('password') }
      break
    case 'api-key':
      out = { type: 'apikey', name: v('key'), value: v('value'), in: /query/i.test(str(own(auth, 'addTo'))) ? 'query' : 'header' }
      break
    default:
      ctx.unsupportedAuth.add(type)
      return { type: 'inherit' }
  }
  countSecret(out, ctx)
  return out
}

const hoppRow = (o: Obj): { key: unknown; value: unknown; enabled: boolean; description?: unknown } => ({
  key: own(o, 'key'),
  value: own(o, 'value'),
  enabled: own(o, 'active') !== false,
  description: own(o, 'description')
})

function hoppBody(body: unknown, ctx: Ctx, idBase: string): Body {
  if (!isObj(body)) return { mode: 'none' }
  const type = str(own(body, 'contentType'))
  const content = own(body, 'body')
  if (!type) return { mode: 'none' }
  if (type === 'multipart/form-data') {
    const rows: MultipartRow[] = arr(content)
      .filter(isObj)
      .map((o, i) => {
        const file = own(o, 'isFile') === true
        return {
          id: stableId('row', idBase, 'multipart', String(i)),
          enabled: own(o, 'active') !== false,
          key: ctx.vars(str(own(o, 'key'))),
          value: file ? '' : ctx.vars(str(own(o, 'value'))),
          kind: file ? ('file' as const) : ('text' as const)
        }
      })
    return { mode: 'multipart', rows }
  }
  if (type === 'application/x-www-form-urlencoded') {
    // Older exports: "key: value" lines. Newer ones: rows.
    const list = Array.isArray(content)
      ? content
      : str(content)
          .split(/\r?\n/)
          .filter((l) => l.trim())
          .map((line) => {
            const off = line.trim().startsWith('#')
            const l = line.trim().replace(/^#\s*/, '')
            const at = l.indexOf(':')
            return { key: at < 0 ? l : l.slice(0, at).trim(), value: at < 0 ? '' : l.slice(at + 1).trim(), active: !off }
          })
    return { mode: 'urlencoded', rows: rowsOf(list, ctx, `${idBase}/form`, hoppRow) }
  }
  if (type === 'application/octet-stream') return { mode: 'binary' }
  const text = ctx.vars(str(content))
  if (!text) return { mode: 'none' }
  if (JSON_TYPE.test(type)) return { mode: 'json', text }
  if (XML_TYPE.test(type)) return { mode: 'xml', text }
  return { mode: 'text', text }
}

function hoppRequest(raw: Obj, ctx: Ctx, at: string, inherited: Auth): Item | null {
  const id = stableId('req', ctx.seed, at)
  const name = nameOf(own(raw, 'name'), st('shared.importCollections.request'))
  const headers = rowsOf(own(raw, 'headers'), ctx, `${id}/h`, hoppRow)
  let auth = hoppAuth(own(raw, 'auth'), ctx)
  if (auth.type === 'inherit' && inherited.type !== 'inherit') auth = inherited
  if (str(own(raw, 'preRequestScript')).trim()) ctx.scripts++
  if (str(own(raw, 'testScript')).trim()) ctx.scripts++
  const description = str(own(raw, 'description'))
  // GraphQL requests carry `query` and `url`; REST ones `endpoint` and `method`.
  if (typeof own(raw, 'query') === 'string' && own(raw, 'endpoint') === undefined) {
    const gql: GraphQlRequest = {
      kind: 'graphql',
      id,
      name,
      url: ctx.vars(str(own(raw, 'url'))),
      headers,
      auth,
      query: ctx.vars(str(own(raw, 'query'))),
      variables: ctx.vars(str(own(raw, 'variables'))),
      settings: {},
      ...(description ? { description } : {})
    }
    return gql
  }
  const query = rowsOf(own(raw, 'params'), ctx, `${id}/q`, hoppRow)
  const pathValues = new Map<string, string>()
  for (const v of arr(own(raw, 'requestVariables'))) if (isObj(v)) pathValues.set(str(own(v, 'key')), ctx.vars(str(own(v, 'value'))))
  // The endpoint carries no query of its own in Hoppscotch; params are rows.
  const endpoint = ctx.vars(str(own(raw, 'endpoint')))
  const parts = urlParts(splitUrl(endpoint).base, [...splitUrl(endpoint).query, ...query], pathValues, id)
  return httpRequest(id, name, str(own(raw, 'method')) || 'GET', parts, headers, auth, hoppBody(own(raw, 'body'), ctx, id), description)
}

function hoppItems(collection: Obj, ctx: Ctx, depth: number, path: string, inherited: Auth): Item[] {
  if (depth > MAX_DEPTH) return []
  const out: Item[] = []
  arr(own(collection, 'folders')).forEach((f, i) => {
    if (!isObj(f)) return
    const at = `${path}/f${i}`
    const auth = hoppAuth(own(f, 'auth'), ctx)
    ctx.folders++
    out.push({
      kind: 'folder',
      id: stableId('fld', ctx.seed, at),
      name: nameOf(own(f, 'name'), st('shared.importCollections.folder')),
      items: hoppItems(f, ctx, depth + 1, at, auth.type === 'inherit' ? inherited : auth)
    })
  })
  arr(own(collection, 'requests')).forEach((r, i) => {
    if (!isObj(r)) return
    if (ctx.requests >= MAX_REQUESTS) {
      ctx.truncated = true
      return
    }
    const item = hoppRequest(r, ctx, `${path}/r${i}`, inherited)
    if (item) {
      ctx.requests++
      out.push(item)
    }
  })
  return out
}

function hoppVariableValue(v: Obj): string {
  for (const k of ['value', 'initialValue', 'currentValue']) {
    const x = own(v, k)
    if (typeof x === 'string' && x !== '') return x
  }
  return ''
}

function hoppVariables(list: unknown, idBase: string): { variables: Variable[]; secrets: number } {
  let secrets = 0
  const variables = arr(list)
    .filter(isObj)
    .map((v, i) => {
      const value = hoppVariableValue(v)
      if (own(v, 'secret') === true && value) secrets++
      return { id: stableId('var', idBase, String(i)), key: str(own(v, 'key')), value: hoppVars(value), enabled: true }
    })
    .filter((v) => v.key !== '')
  return { variables, secrets }
}

const parseJsonObj = (v: unknown): Obj => {
  if (isObj(v)) return v
  try {
    const parsed: unknown = typeof v === 'string' ? JSON.parse(v) : undefined
    return isObj(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * A team-workspace collection as Hoppscotch's access-token API answers it
 * (`title`, settings as a JSON string in `data`, each request as a JSON string
 * in `request`) turned into the export shape. An export passes through as is.
 */
function fromWorkspaceShape(c: Obj, depth = 0): Obj {
  if (typeof own(c, 'name') === 'string' || typeof own(c, 'title') !== 'string' || depth > MAX_DEPTH) return c
  const data = parseJsonObj(own(c, 'data'))
  return {
    name: own(c, 'title'),
    folders: arr(own(c, 'folders'))
      .filter(isObj)
      .map((f) => fromWorkspaceShape(f, depth + 1)),
    requests: arr(own(c, 'requests')).map((r) => {
      const req = parseJsonObj(own(r, 'request'))
      return own(req, 'name') === undefined && typeof own(r, 'title') === 'string' ? { ...req, name: own(r, 'title') } : req
    }),
    auth: own(data, 'auth'),
    headers: own(data, 'headers'),
    variables: own(data, 'variables'),
    description: own(data, 'description')
  }
}

/** A Hoppscotch collection export (one collection or an array), or a team collection read by API. */
export function importHoppscotchCollections(raw: unknown, seed: string): ImportResult {
  if (detectJson(raw) !== 'hoppscotch-collection') return { ok: false, error: st('shared.importCollections.notHoppscotch') }
  const list = (Array.isArray(raw) ? raw : [raw]).filter(isObj).map((c) => fromWorkspaceShape(c))
  const ctx = newCtx(seed, hoppVars)
  let secrets = 0
  const collections = list.map((c, i): ImportedCollection => {
    const auth = hoppAuth(own(c, 'auth'), ctx)
    const headers = rowsOf(own(c, 'headers'), ctx, `${seed}/c${i}/h`, hoppRow)
    const items = hoppItems(c, ctx, 0, `c${i}`, { type: 'inherit' })
    // Collection-level headers have no slot of their own here: each request gets them.
    if (headers.length > 0) {
      const add = (it: Item[]): void =>
        it.forEach((x) => {
          if (x.kind === 'folder') add(x.items)
          else x.headers = [...headers.map((h) => ({ ...h, id: stableId('row', x.id, 'colh', h.id) })), ...x.headers]
        })
      add(items)
    }
    const vars = hoppVariables(own(c, 'variables'), `${seed}/c${i}/vars`)
    secrets += vars.secrets
    const description = str(own(c, 'description'))
    return {
      name: nameOf(own(c, 'name'), st('shared.importCollections.collection')),
      ...(description ? { description } : {}),
      items,
      variables: vars.variables,
      auth: auth.type === 'inherit' ? { type: 'none' } : auth
    }
  })
  const notes = notesFor(ctx)
  if (secrets > 0) notes.push(st('shared.importCollections.secretVariables', { count: secrets }))
  return {
    ok: true,
    bundle: { format: 'hoppscotch', collections, environments: [], requests: ctx.requests, folders: ctx.folders, notes }
  }
}

/** A Hoppscotch environment export: one environment or an array of them. */
export function importHoppscotchEnvironments(raw: unknown, seed: string): ImportResult {
  if (detectJson(raw) !== 'hoppscotch-environment') return { ok: false, error: st('shared.importCollections.notHoppscotch') }
  let secrets = 0
  const environments = (Array.isArray(raw) ? raw : [raw]).filter(isObj).map((e, i) => {
    const vars = hoppVariables(own(e, 'variables'), `${seed}/e${i}`)
    secrets += vars.secrets
    return environmentOut(nameOf(own(e, 'name'), st('shared.importCollections.environment')), vars.variables)
  })
  return {
    ok: true,
    bundle: {
      format: 'hoppscotch',
      collections: [],
      environments,
      requests: 0,
      folders: 0,
      notes: secrets > 0 ? [st('shared.importCollections.secretVariables', { count: secrets })] : []
    }
  }
}

// ---------------------------------------------------------------------------
// One entry point
// ---------------------------------------------------------------------------

/**
 * Any supported collection or environment text, by what it turns out to be.
 * cURL and OpenAPI are not handled here (they have their own parsers and
 * previews); for those this answers with an error naming the format, which a
 * caller checks with `detectFormat` first.
 */
export function importCollectionText(text: string, seed: string): ImportResult {
  if (text.length > MAX_IMPORT_CHARS) return { ok: false, error: st('shared.importCollections.tooLarge') }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { ok: false, error: st('shared.importCollections.notJson', { error: err instanceof Error ? err.message : String(err) }) }
  }
  switch (detectJson(raw)) {
    case 'postman-collection':
      return importPostmanCollection(raw, seed)
    case 'postman-environment':
      return importPostmanEnvironment(raw, seed)
    case 'hoppscotch-collection':
      return importHoppscotchCollections(raw, seed)
    case 'hoppscotch-environment':
      return importHoppscotchEnvironments(raw, seed)
    case 'insomnia':
      return { ok: false, error: st('shared.importCollections.insomnia') }
    default:
      return { ok: false, error: st('shared.importCollections.unknown') }
  }
}
