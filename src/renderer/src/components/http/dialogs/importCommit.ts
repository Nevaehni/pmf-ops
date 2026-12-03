import { newId, type Id, type Route } from '../../../../../shared/apiModel'
import { toEnvironment, type ImportBundle } from '../../../../../shared/importCollections'
import { useApi } from '../../../store/api'
import { useApp } from '../../../store/app'
import { useHttp } from '../../../store/http'
import { withFreshIds } from '../sidebar/treeMenus'

/** Two bundles as one: what a Postman pick of several collections becomes. */
export function mergeBundles(a: ImportBundle | null, b: ImportBundle): ImportBundle {
  if (!a) return b
  return {
    format: a.format,
    collections: [...a.collections, ...b.collections],
    environments: [...a.environments, ...b.environments],
    requests: a.requests + b.requests,
    folders: a.folders + b.folders,
    notes: [...new Set([...a.notes, ...b.notes])]
  }
}

/**
 * Writes an imported bundle into the active workspace: each collection is
 * created on `route` with fresh ids (so importing the same file twice gives
 * two independent copies), each environment is added beside the existing
 * ones, and the new collections are opened in the sidebar. `names` overrides
 * collection names by index, for the one the user renamed in the preview.
 */
export function commitBundle(bundle: ImportBundle, route: Route, names: Record<number, string> = {}): { collections: Id[]; environments: Id[] } {
  const api = useApi.getState()
  const http = useHttp.getState()
  const ws = useApp.getState().activeWorkspaceId
  const collections = bundle.collections.map((c, i) => {
    const id = api.createCollection(names[i]?.trim() || c.name, route)
    api.updateCollection(id, {
      auth: c.auth,
      variables: c.variables.map((v) => ({ ...v, id: newId('var') })),
      ...(c.description ? { description: c.description } : {})
    })
    api.replaceItems(id, c.items.map(withFreshIds))
    http.setExpanded(id, true)
    return id
  })
  const existing = useApi.getState().workspace.environments.filter((e) => e.workspaceId === ws).length
  const environments = bundle.environments.map((e, i) => {
    const id = newId('env')
    api.setEnvironment(
      toEnvironment({ ...e, variables: e.variables.map((v) => ({ ...v, id: newId('var') })) }, ws, id, existing + i)
    )
    return id
  })
  if (collections.length > 0) http.setSidebarTab('collections')
  return { collections, environments }
}
