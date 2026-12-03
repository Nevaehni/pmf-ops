import { WS_ACME } from './fixtures'

/**
 * The HTTP client's demo collections: two collections with folders and every
 * request kind, so the sidebar, its filters and the request page have
 * something real to show. Plain v2 data, saved by the store like any other.
 */

type Json = Record<string, unknown>

const row = (id: string, key: string, value: string, enabled = true): Json => ({ id, key, value, enabled })

function http(id: string, name: string, method: string, url: string, extra: Json = {}): Json {
  return {
    kind: 'http',
    id,
    name,
    method,
    url,
    headers: [],
    params: [],
    pathParams: [],
    auth: { type: 'inherit' },
    body: { mode: 'none' },
    settings: { followRedirects: true, maxRedirects: 5 },
    ...extra
  }
}

const folder = (id: string, name: string, items: Json[]): Json => ({ kind: 'folder', id, name, items })

// Built on call, never at import: index.ts imports the demo statically, and a
// production build keeps any module-level call it cannot prove pure, which
// would put these names in the shipped bundle (tests/demoMode.test.ts).
export const demoApiCollections = (): Json[] => [
  {
    version: 2,
    id: 'col_demo_orders',
    workspaceId: WS_ACME,
    name: 'Orders API',
    description: 'The public orders API, v1.',
    variables: [row('var_demo_base', 'baseUrl', 'https://api.example.com/v1')],
    auth: { type: 'bearer', token: '{{token}}' },
    viaServerId: null,
    insecureTls: false,
    items: [
      http('req_demo_health', 'Health', 'GET', '{{baseUrl}}/health'),
      folder('fld_demo_orders', 'Orders', [
        http('req_demo_list', 'List orders', 'GET', '{{baseUrl}}/orders', {
          params: [row('row_demo_p1', 'status', 'paid'), row('row_demo_p2', 'limit', '50')]
        }),
        http('req_demo_get', 'Get order', 'GET', '{{baseUrl}}/orders/:id', {
          pathParams: [row('row_demo_pp1', 'id', '48213')]
        }),
        http('req_demo_create', 'Create order', 'POST', '{{baseUrl}}/orders', {
          headers: [row('row_demo_h1', 'Content-Type', 'application/json')],
          body: { mode: 'json', text: '{\n  "customer": "Northwind Traders",\n  "items": [{ "sku": "A-100", "qty": 2 }]\n}' }
        }),
        http('req_demo_update', 'Update order', 'PATCH', '{{baseUrl}}/orders/:id'),
        http('req_demo_delete', 'Cancel order', 'DELETE', '{{baseUrl}}/orders/:id')
      ]),
      folder('fld_demo_refunds', 'Refunds', [
        http('req_demo_refund', 'Refund an order', 'POST', '{{baseUrl}}/orders/:id/refunds'),
        http('req_demo_refunds', 'List refunds', 'GET', '{{baseUrl}}/refunds')
      ]),
      {
        kind: 'ws',
        id: 'req_demo_ws',
        name: 'Order events',
        url: 'wss://api.example.com/v1/events',
        headers: [],
        auth: { type: 'inherit' },
        params: [],
        protocols: [],
        messages: []
      }
    ]
  },
  {
    version: 2,
    id: 'col_demo_billing',
    workspaceId: WS_ACME,
    name: 'Billing (internal)',
    variables: [row('var_demo_base2', 'baseUrl', 'http://billing.internal:8080')],
    auth: { type: 'none' },
    viaServerId: 'srv-demo-api1',
    insecureTls: false,
    items: [
      http('req_demo_inv', 'List invoices', 'GET', '{{baseUrl}}/invoices'),
      http('req_demo_inv_put', 'Replace invoice', 'PUT', '{{baseUrl}}/invoices/:id'),
      {
        kind: 'graphql',
        id: 'req_demo_gql',
        name: 'Customer balance',
        url: '{{baseUrl}}/graphql',
        headers: [],
        auth: { type: 'inherit' },
        query: 'query Balance($id: ID!) {\n  customer(id: $id) { name balance }\n}',
        variables: '{ "id": "48213" }',
        settings: {}
      }
    ]
  }
]

export const demoApiWorkspace = (): Json => ({
  version: 2,
  environments: [
    {
      id: 'env_demo_staging',
      workspaceId: WS_ACME,
      name: 'Staging',
      color: 'jade',
      production: false,
      variables: [row('var_demo_env1', 'token', 'demo-staging-token')]
    },
    {
      id: 'env_demo_prod',
      workspaceId: WS_ACME,
      name: 'Production',
      color: 'rust',
      production: true,
      variables: [row('var_demo_env2', 'token', '')]
    }
  ],
  activeEnvironment: { [WS_ACME]: 'env_demo_staging' },
  globals: {}
})
