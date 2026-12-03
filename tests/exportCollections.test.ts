import { describe, expect, it } from 'vitest'
import { defaults, type ApiCollectionV2, type Folder, type GraphQlRequest, type HttpRequest, type Item } from '../src/shared/apiModel'
import { exportFileName, exportPostmanCollection, POSTMAN_SCHEMA_V21 } from '../src/shared/exportCollections'
import { importPostmanCollection } from '../src/shared/importCollections'

const row = (key: string, value: string, enabled = true) => ({ id: `row_${key}`, key, value, enabled })

function collection(): ApiCollectionV2 {
  const create: HttpRequest = {
    ...defaults.http(),
    id: 'req_create',
    name: 'Create order',
    method: 'POST',
    url: '{{baseUrl}}/orders/:shop?dry=1',
    params: [row('dry', '1'), row('debug', 'true', false)],
    pathParams: [row('shop', 'eu')],
    headers: [row('X-Trace', '{{trace}}'), row('X-Off', 'x', false)],
    auth: { type: 'bearer', token: 'vault:entry_1#password' },
    body: { mode: 'json', text: '{"sku":"A1"}' },
    settings: { followRedirects: false, maxRedirects: 5 }
  }
  const login: HttpRequest = {
    ...defaults.http(),
    id: 'req_login',
    name: 'Login',
    method: 'post',
    url: 'https://u:hunter2@shop.example/login',
    // A credential typed in as text: never saved, so never exported.
    headers: [row('Authorization', 'Bearer eyJhbGciOi')],
    body: { mode: 'urlencoded', rows: [row('user', 'ops')] }
  }
  const query: GraphQlRequest = { ...defaults.graphql(), id: 'req_gql', name: 'Shop query', url: '{{baseUrl}}/graphql', query: '{ shop { id } }', variables: '{}' }
  const folder: Folder = { kind: 'folder', id: 'fld_orders', name: 'Orders', items: [create, login] }
  return {
    ...defaults.collection('ws_1', 'Shop API'),
    id: 'col_shop',
    description: 'The shop',
    variables: [
      { id: 'var_1', key: 'baseUrl', value: 'https://shop.example', enabled: true },
      { id: 'var_2', key: 'apiKey', value: 'vault:entry_2#password', enabled: true }
    ],
    auth: { type: 'apikey', name: 'X-Api-Key', value: '{{apiKey}}', in: 'header' },
    viaServerId: 'srv_1',
    items: [folder, query, { ...defaults.ws(), id: 'req_ws', name: 'Events', url: 'wss://shop.example/events' }]
  }
}

const find = (items: Item[], name: string): Item | undefined => {
  for (const i of items) {
    if (i.name === name) return i
    if (i.kind === 'folder') {
      const hit = find(i.items, name)
      if (hit) return hit
    }
  }
  return undefined
}

describe('exportPostmanCollection', () => {
  it('writes Postman v2.1 that imports back to the same requests', () => {
    const r = exportPostmanCollection(collection())
    const json = JSON.parse(r.text)
    expect(json.info).toMatchObject({ name: 'Shop API', description: 'The shop', schema: POSTMAN_SCHEMA_V21 })
    expect(r).toMatchObject({ requests: 3, skippedWs: 1, connectionSettings: true })

    const back = importPostmanCollection(json, 'seed')
    if (!back.ok) throw new Error(back.error)
    const col = back.bundle.collections[0]
    expect(col.name).toBe('Shop API')
    expect(col.items.map((i) => i.name)).toEqual(['Orders', 'Shop query'])
    expect(col.auth).toEqual({ type: 'apikey', name: 'X-Api-Key', value: '{{apiKey}}', in: 'header' })
    const create = find(col.items, 'Create order') as HttpRequest
    expect(create.method).toBe('POST')
    expect(create.url).toBe('{{baseUrl}}/orders/:shop?dry=1')
    expect(create.params.map((p) => [p.key, p.value, p.enabled])).toEqual([['dry', '1', true], ['debug', 'true', false]])
    expect(create.pathParams.map((p) => [p.key, p.value])).toEqual([['shop', 'eu']])
    expect(create.headers.map((h) => [h.key, h.enabled])).toEqual([['X-Trace', true], ['X-Off', false]])
    expect(create.body).toEqual({ mode: 'json', text: '{"sku":"A1"}' })
    expect(find(col.items, 'Shop query')).toMatchObject({ kind: 'graphql', query: '{ shop { id } }' })
    expect(json.item[0].item[0].protocolProfileBehavior).toEqual({ followRedirects: false })
  })

  it('exports no secret: vault values empty, typed credentials and URL passwords removed', () => {
    const r = exportPostmanCollection(collection())
    expect(r.text).not.toContain('vault:')
    expect(r.text).not.toContain('eyJhbGciOi')
    expect(r.text).not.toContain('hunter2')
    expect(r.vaultValues).toBe(2)
    expect(r.stripped).toBeGreaterThanOrEqual(2)
    const json = JSON.parse(r.text)
    expect(json.variable).toEqual([
      { key: 'baseUrl', value: 'https://shop.example' },
      { key: 'apiKey', value: '' }
    ])
    expect(json.item[0].item[0].request.auth).toEqual({ type: 'bearer', bearer: [{ key: 'token', value: '', type: 'string' }] })
  })

  it('leaves the collection itself as it was', () => {
    const c = collection()
    const before = JSON.stringify(c)
    exportPostmanCollection(c)
    expect(JSON.stringify(c)).toBe(before)
  })

  it('names the file after the collection, safely', () => {
    expect(exportFileName('Shop API')).toBe('Shop API.postman_collection.json')
    expect(exportFileName('a/b:c*?')).toBe('a b c.postman_collection.json')
    expect(exportFileName('  ')).toBe('collection.postman_collection.json')
  })
})
