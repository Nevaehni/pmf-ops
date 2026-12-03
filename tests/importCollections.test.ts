import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  detectFormat,
  importCollectionText,
  importHoppscotchCollections,
  importPostmanCollection,
  toEnvironment,
  type ImportBundle
} from '../src/shared/importCollections'
import { isValidId, type Folder, type GraphQlRequest, type HttpRequest, type Item } from '../src/shared/apiModel'

const fixture = (name: string): string => readFileSync(join(__dirname, 'fixtures', 'import', name), 'utf8')

function bundleOf(name: string, seed = 'seed'): ImportBundle {
  const r = importCollectionText(fixture(name), seed)
  if (!r.ok) throw new Error(r.error)
  return r.bundle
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
const http = (items: Item[], name: string): HttpRequest => find(items, name) as HttpRequest
const allIds = (items: Item[]): string[] => items.flatMap((i) => [i.id, ...(i.kind === 'folder' ? allIds(i.items) : [])])

describe('detectFormat', () => {
  it('names each supported format', () => {
    expect(detectFormat(fixture('postman-v21.postman_collection.json'))).toBe('postman-collection')
    expect(detectFormat(fixture('postman.postman_environment.json'))).toBe('postman-environment')
    expect(detectFormat(fixture('hoppscotch-collections.json'))).toBe('hoppscotch-collection')
    expect(detectFormat(fixture('hoppscotch-environments.json'))).toBe('hoppscotch-environment')
    expect(detectFormat("curl -X POST https://x.test -d 'a=1'")).toBe('curl')
    expect(detectFormat('$ curl https://x.test')).toBe('curl')
    expect(detectFormat('openapi: 3.0.0\ninfo: {}')).toBe('openapi')
    expect(detectFormat('{"openapi": "3.1.0"}')).toBe('openapi')
    expect(detectFormat('{"swagger": "2.0"}')).toBe('openapi')
    expect(detectFormat('{"_type": "export", "resources": []}')).toBe('insomnia')
    expect(detectFormat('hello')).toBe('unknown')
    expect(detectFormat('{not json')).toBe('unknown')
  })

  it('unwraps what the Postman API answers', () => {
    const wrapped = JSON.stringify({ collection: JSON.parse(fixture('postman-v21.postman_collection.json')) })
    expect(detectFormat(wrapped)).toBe('postman-collection')
    const env = JSON.stringify({ environment: JSON.parse(fixture('postman.postman_environment.json')) })
    expect(detectFormat(env)).toBe('postman-environment')
  })
})

describe('Postman collection v2.1', () => {
  const b = bundleOf('postman-v21.postman_collection.json')
  const col = b.collections[0]

  it('keeps the name, description, folders and counts', () => {
    expect(b.format).toBe('postman')
    expect(col.name).toBe('Orders API')
    expect(col.description).toBe('The public orders API.')
    expect(b.requests).toBe(7)
    expect(b.folders).toBe(1)
    expect(col.items.map((i) => i.name)).toEqual(['Health', 'Orders', 'Login', 'Customer (GraphQL)'])
    expect((col.items[1] as Folder).items.map((i) => i.name)).toEqual(['List orders', 'Get order', 'Create order', 'Upload invoice'])
  })

  it('mints valid, deterministic ids', () => {
    const ids = allIds(col.items)
    expect(ids.every(isValidId)).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
    expect(allIds(bundleOf('postman-v21.postman_collection.json').collections[0].items)).toEqual(ids)
    expect(allIds(bundleOf('postman-v21.postman_collection.json', 'other').collections[0].items)).not.toEqual(ids)
  })

  it('maps collection variables, keeping disabled ones disabled', () => {
    expect(col.variables.map((v) => [v.key, v.value, v.enabled])).toEqual([
      ['baseUrl', 'https://api.example.com/v1', true],
      ['apiSecret', 's3cr3t', true],
      ['old', 'x', false]
    ])
  })

  it('maps collection auth, and folder auth onto the requests that inherit', () => {
    expect(col.auth).toEqual({ type: 'bearer', token: '{{token}}' })
    expect(http(col.items, 'Health').auth).toEqual({ type: 'inherit' })
    expect(http(col.items, 'List orders').auth).toEqual({ type: 'basic', username: 'ops', password: '{{pw}}' })
    expect(http(col.items, 'Create order').auth).toEqual({ type: 'none' })
    // OAuth 2 has no editor here: inherited, and reported.
    expect(http(col.items, 'Upload invoice').auth).toEqual({ type: 'basic', username: 'ops', password: '{{pw}}' })
  })

  it('keeps the query in the URL and disabled params as rows', () => {
    const r = http(col.items, 'List orders')
    expect(r.url).toBe('{{baseUrl}}/orders?status=paid')
    expect(r.params.map((p) => [p.key, p.value, p.enabled, p.description])).toEqual([
      ['status', 'paid', true, undefined],
      ['limit', '50', false, 'Page size']
    ])
    expect(r.headers.map((h) => [h.key, h.enabled])).toEqual([
      ['Accept', true],
      ['X-Debug', false]
    ])
  })

  it('fills path variables and builds a URL from its parts', () => {
    expect(http(col.items, 'Get order').pathParams.map((p) => [p.key, p.value])).toEqual([['id', '48213']])
    expect(http(col.items, 'Login').url).toBe('https://auth.example.com/login')
  })

  it('maps body modes', () => {
    expect(http(col.items, 'Create order').body).toEqual({ mode: 'json', text: '{"customer": "{{customer}}"}' })
    const form = http(col.items, 'Login').body
    expect(form.mode).toBe('urlencoded')
    if (form.mode === 'urlencoded') expect(form.rows.map((r) => [r.key, r.enabled])).toEqual([['user', true], ['otp', false]])
    const multi = http(col.items, 'Upload invoice').body
    expect(multi.mode).toBe('multipart')
    if (multi.mode === 'multipart') {
      expect(multi.rows.map((r) => [r.key, r.kind, r.value, r.fileName])).toEqual([
        ['note', 'text', 'hello', undefined],
        // A path on someone else's machine: only its name is kept.
        ['file', 'file', '', 'invoice.pdf']
      ])
    }
  })

  it('turns a GraphQL body into a GraphQL request', () => {
    const g = find(col.items, 'Customer (GraphQL)') as GraphQlRequest
    expect(g.kind).toBe('graphql')
    expect(g.query).toContain('customer(id: 1)')
    expect(g.auth).toEqual({ type: 'apikey', name: 'X-Api-Key', value: 'literal-key-123', in: 'header' })
  })

  it('reports what did not come across', () => {
    const notes = b.notes.join('\n')
    expect(notes).toMatch(/2 pre-request and test scripts/)
    expect(notes).toMatch(/1 saved example response/)
    expect(notes).toMatch(/oauth2/)
    expect(notes).toMatch(/1 credential is typed in as plain text/)
    expect(notes).toMatch(/1 variable was marked secret/)
    expect(notes).toMatch(/dynamic variables/)
  })

  it('reads v2.0 auth objects and string requests', () => {
    const r = importPostmanCollection(
      {
        info: { name: 'Old', schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json' },
        item: [
          { name: 'A', request: 'https://a.test/x?y=1' },
          { name: 'B', request: { method: 'delete', url: 'https://b.test', auth: { type: 'bearer', bearer: { token: '{{t}}' } } } }
        ]
      },
      's'
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const items = r.bundle.collections[0].items
    expect(http(items, 'A').params.map((p) => p.key)).toEqual(['y'])
    expect(http(items, 'B').method).toBe('DELETE')
    expect(http(items, 'B').auth).toEqual({ type: 'bearer', token: '{{t}}' })
    expect(r.bundle.collections[0].auth).toEqual({ type: 'none' })
  })

  it('refuses v1 and survives hostile shapes', () => {
    const v1 = importPostmanCollection({ info: { name: 'x', schema: 'https://schema.getpostman.com/json/collection/v1.0.0/collection.json' }, item: [] }, 's')
    expect(v1.ok).toBe(false)
    const hostile = importCollectionText(
      JSON.stringify({ info: { name: { evil: 1 } }, item: [null, 3, { name: '__proto__', item: [{ request: { url: 5, header: 'A: 1\nB: 2' } }] }] }),
      's'
    )
    expect(hostile.ok).toBe(true)
    if (!hostile.ok) return
    const folder = hostile.bundle.collections[0].items[0] as Folder
    expect(folder.name).toBe('__proto__')
    expect(isValidId(folder.id)).toBe(true)
    expect((folder.items[0] as HttpRequest).headers.map((h) => [h.key, h.value])).toEqual([
      ['A', '1'],
      ['B', '2']
    ])
  })
})

describe('Postman environment', () => {
  it('maps values and flags production by name', () => {
    const b = bundleOf('postman.postman_environment.json')
    expect(b.environments).toHaveLength(1)
    const env = b.environments[0]
    expect(env.name).toBe('Production')
    expect(env.production).toBe(true)
    expect(env.variables.map((v) => [v.key, v.value, v.enabled])).toEqual([
      ['baseUrl', 'https://api.example.com/v1', true],
      ['token', 'prod-token', true],
      ['unused', '', false]
    ])
    expect(b.notes.join()).toMatch(/1 variable was marked secret/)
    const store = toEnvironment(env, 'ws1', 'env_x', 0)
    expect(store).toMatchObject({ id: 'env_x', workspaceId: 'ws1', color: 'rust', production: true })
  })
})

describe('Hoppscotch collections', () => {
  const b = bundleOf('hoppscotch-collections.json')

  it('imports every collection in the export', () => {
    expect(b.format).toBe('hoppscotch')
    expect(b.collections.map((c) => c.name)).toEqual(['Billing', 'Customers GraphQL'])
    expect(b.requests).toBe(4)
    expect(b.folders).toBe(1)
  })

  it('rewrites <<variables>> and keeps params, path values and bodies', () => {
    const items = b.collections[0].items
    const list = http(items, 'List invoices')
    expect(list.url).toBe('{{baseUrl}}/invoices?page=1')
    expect(list.params.map((p) => [p.key, p.enabled])).toEqual([['page', true], ['debug', false]])
    const put = http(items, 'Replace invoice')
    expect(put.pathParams.map((p) => [p.key, p.value])).toEqual([['id', '7']])
    expect(put.auth).toEqual({ type: 'apikey', name: 'X-Api-Key', value: '{{apiKey}}', in: 'header' })
    expect(put.body).toEqual({ mode: 'json', text: '{"total": 10}' })
    const login = http(items, 'Login')
    expect(login.body.mode).toBe('urlencoded')
    if (login.body.mode === 'urlencoded') {
      expect(login.body.rows.map((r) => [r.key, r.value, r.enabled])).toEqual([
        ['user', 'ops', true],
        ['remember', 'yes', false]
      ])
    }
  })

  it('applies folder auth to inheriting requests and collection headers to every request', () => {
    const items = b.collections[0].items
    expect(http(items, 'List invoices').auth).toEqual({ type: 'bearer', token: '{{token}}' })
    expect(http(items, 'Login').headers[0]).toMatchObject({ key: 'X-Team', value: 'billing' })
    expect(http(items, 'List invoices').headers.map((h) => h.key)).toEqual(['X-Team', 'Accept'])
    expect(b.collections[0].auth).toEqual({ type: 'none' })
    expect(b.collections[0].variables.map((v) => [v.key, v.value])).toEqual([['baseUrl', 'https://billing.example.com']])
  })

  it('maps GraphQL requests and reports scripts, auth and plain secrets', () => {
    const g = b.collections[1].items[0] as GraphQlRequest
    expect(g.kind).toBe('graphql')
    expect(g.url).toBe('https://api.example.com/graphql')
    expect(g.variables).toBe('{ "id": 1 }')
    const notes = b.notes.join('\n')
    expect(notes).toMatch(/1 pre-request or test script/)
    expect(notes).toMatch(/oauth-2/)
    expect(notes).toMatch(/1 credential is typed in as plain text/)
  })

  it('accepts a single collection object', () => {
    const one = JSON.parse(fixture('hoppscotch-collections.json'))[0]
    const r = importHoppscotchCollections(one, 's')
    expect(r.ok && r.bundle.collections.length).toBe(1)
  })
})

describe('Hoppscotch environments', () => {
  it('reads value, initialValue and currentValue', () => {
    const b = bundleOf('hoppscotch-environments.json')
    expect(b.environments.map((e) => [e.name, e.production])).toEqual([
      ['Staging', false],
      ['prod', true]
    ])
    expect(b.environments[0].variables.map((v) => [v.key, v.value])).toEqual([
      ['baseUrl', 'https://staging.example.com'],
      ['token', 'abc']
    ])
    expect(b.notes.join()).toMatch(/1 variable was marked secret/)
  })
})

describe('Hoppscotch team collection, as its API answers', () => {
  it('reads title, data and request strings', () => {
    const raw = {
      id: 'c1',
      title: 'Team API',
      parentID: null,
      data: JSON.stringify({ auth: { authType: 'bearer', authActive: true, token: '<<t>>' }, headers: [], variables: [{ key: 'host', initialValue: 'h' }] }),
      folders: [
        {
          id: 'c2',
          title: 'Users',
          data: null,
          folders: [],
          requests: [
            {
              id: 'r1',
              title: 'List users',
              request: JSON.stringify({ v: '6', endpoint: '<<host>>/users', method: 'GET', name: 'List users', params: [], headers: [], auth: { authType: 'inherit', authActive: true }, body: { contentType: null, body: null } })
            }
          ]
        }
      ],
      requests: [{ id: 'r2', title: 'Ping', request: '{not json' }]
    }
    const r = importHoppscotchCollections(raw, 's')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const c = r.bundle.collections[0]
    expect(c.name).toBe('Team API')
    expect(c.auth).toEqual({ type: 'bearer', token: '{{t}}' })
    expect(c.variables.map((v) => [v.key, v.value])).toEqual([['host', 'h']])
    expect(http(c.items, 'List users').url).toBe('{{host}}/users')
    // An unreadable request keeps its title and comes in empty, not dropped silently.
    expect(http(c.items, 'Ping').url).toBe('')
  })
})

describe('importCollectionText', () => {
  it('names what it cannot read', () => {
    const bad = importCollectionText('{oops', 's')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toMatch(/not valid JSON/)
    const insomnia = importCollectionText('{"_type":"export","resources":[]}', 's')
    if (!insomnia.ok) expect(insomnia.error).toMatch(/Insomnia/)
    const other = importCollectionText('{"hello": 1}', 's')
    if (!other.ok) expect(other.error).toMatch(/does not recognise/)
  })
})
