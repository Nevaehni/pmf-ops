/**
 * A collection as a Postman collection (v2.1), which Postman, Hoppscotch,
 * Insomnia, Bruno and PMF Ops itself can import.
 *
 * Nothing secret leaves: the collection goes through the same strip as a save
 * (typed credentials, Authorization and Cookie values, URL passwords), and a
 * vault reference is exported empty, since it means nothing anywhere else.
 * What a Postman collection has no place for (WebSocket requests, the route a
 * collection is sent from, its certificate settings) is counted, not guessed
 * at.
 *
 * Pure: the caller writes the text where the user chooses.
 */

import {
  stripLiteralSecrets,
  type ApiCollectionV2,
  type Auth,
  type Body,
  type HttpRequest,
  type GraphQlRequest,
  type Item,
  type Row
} from './apiModel'

export const POSTMAN_SCHEMA_V21 = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'

export interface ExportReport {
  /** The collection, as JSON text. */
  text: string
  requests: number
  /** WebSocket requests, which a Postman collection cannot hold. */
  skippedWs: number
  /** Values held in the vault, exported empty. */
  vaultValues: number
  /** Typed credentials removed, as on every save. */
  stripped: number
  /** Whether the collection is sent through a server or VPN, or has its own certificate settings. */
  connectionSettings: boolean
}

const VAULT_TOKEN = /vault:[A-Za-z0-9_-]{1,64}#(?:password|username)/g

type Json = Record<string, unknown>

/** The collection as Postman collection v2.1 text, and what did not come along. */
export function exportPostmanCollection(col: ApiCollectionV2): ExportReport {
  const { value, stripped } = stripLiteralSecrets(col)
  const counts = { requests: 0, skippedWs: 0, vaultValues: 0 }
  const clean = (s: string): string =>
    s.replace(VAULT_TOKEN, () => {
      counts.vaultValues++
      return ''
    })

  const rows = (list: Row[]): Json[] =>
    list.map((r) => ({
      key: r.key,
      value: clean(r.value),
      ...(r.enabled ? {} : { disabled: true }),
      ...(r.description ? { description: r.description } : {})
    }))

  const auth = (a: Auth): Json | undefined => {
    const kv = (pairs: [string, string][]): Json[] => pairs.map(([key, v]) => ({ key, value: clean(v), type: 'string' }))
    switch (a.type) {
      case 'inherit':
        return undefined
      case 'none':
        return { type: 'noauth' }
      case 'bearer':
        return { type: 'bearer', bearer: kv([['token', a.token]]) }
      case 'basic':
        return { type: 'basic', basic: kv([['username', a.username], ['password', a.password]]) }
      case 'apikey':
        return { type: 'apikey', apikey: kv([['key', a.name], ['value', a.value], ['in', a.in]]) }
    }
  }

  const body = (b: Body): Json | undefined => {
    switch (b.mode) {
      case 'none':
        return undefined
      case 'json':
      case 'text':
      case 'xml':
        return { mode: 'raw', raw: clean(b.text), options: { raw: { language: b.mode } } }
      case 'urlencoded':
        return { mode: 'urlencoded', urlencoded: rows(b.rows) }
      case 'multipart':
        return {
          mode: 'formdata',
          formdata: b.rows.map((r) =>
            r.kind === 'file'
              ? { key: r.key, type: 'file', src: r.fileName ?? '', ...(r.enabled ? {} : { disabled: true }) }
              : { key: r.key, value: clean(r.value), type: 'text', ...(r.enabled ? {} : { disabled: true }) }
          )
        }
      case 'binary':
        return { mode: 'file', file: { src: b.fileName ?? '' } }
    }
  }

  const url = (r: HttpRequest | GraphQlRequest): Json => ({
    raw: clean(r.url),
    ...(r.kind === 'http' && r.params.length ? { query: rows(r.params) } : {}),
    ...(r.kind === 'http' && r.pathParams.length ? { variable: rows(r.pathParams) } : {})
  })

  const request = (r: HttpRequest | GraphQlRequest): Json => {
    const a = auth(r.auth)
    const b =
      r.kind === 'graphql'
        ? { mode: 'graphql', graphql: { query: r.query, variables: clean(r.variables) } }
        : body(r.body)
    return {
      method: r.kind === 'graphql' ? 'POST' : r.method.toUpperCase(),
      header: rows(r.headers),
      url: url(r),
      ...(b ? { body: b } : {}),
      ...(a ? { auth: a } : {}),
      ...(r.description ? { description: r.description } : {})
    }
  }

  const item = (i: Item): Json | null => {
    if (i.kind === 'folder') return { name: i.name, item: i.items.map(item).filter((x): x is Json => x !== null) }
    if (i.kind === 'ws') {
      counts.skippedWs++
      return null
    }
    counts.requests++
    return {
      name: i.name,
      request: request(i),
      ...(i.kind === 'http' && !i.settings.followRedirects ? { protocolProfileBehavior: { followRedirects: false } } : {})
    }
  }

  const items = value.items.map(item).filter((x): x is Json => x !== null)
  const colAuth = auth(value.auth)
  const out: Json = {
    info: {
      name: value.name,
      ...(value.description ? { description: value.description } : {}),
      schema: POSTMAN_SCHEMA_V21
    },
    item: items,
    ...(colAuth && colAuth.type !== 'noauth' ? { auth: colAuth } : {}),
    ...(value.variables.length
      ? {
          variable: value.variables.map((v) => ({
            key: v.key,
            value: clean(v.value),
            ...(v.enabled ? {} : { disabled: true })
          }))
        }
      : {})
  }
  return {
    text: JSON.stringify(out, null, 2),
    ...counts,
    stripped: stripped.length,
    connectionSettings: !!(value.viaServerId || value.vpnProfileId || value.insecureTls || value.caPem)
  }
}

/**
 * A file name for the export: the collection's name with Postman's suffix.
 * Only a suggestion: main sanitises it again, and the user picks the path.
 */
export function exportFileName(name: string): string {
  const unsafe = (ch: string): boolean => ch < ' ' || '\\/:*?"<>|'.includes(ch)
  const safe = Array.from(name, (ch) => (unsafe(ch) ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim().slice(0, 80) || 'collection'
  return `${safe}.postman_collection.json`
}
