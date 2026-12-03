import { create } from 'zustand'
import { isContainerMode, type ContainerMode } from '../lib/containers'

/**
 * What the Containers page remembers between visits and between launches.
 *
 * The host, context and namespace used to be component state in each panel, so
 * every launch started on the first server in the list with nothing read, and
 * the first three clicks of every visit were the same three clicks: pick the
 * host, pick the context, press Read. Now the page opens where it was left and
 * reads it.
 *
 * Browser storage, and deliberately so: these are a viewer's conveniences, not
 * data. Nothing here is synced, backed up or read by an agent, and losing it
 * costs one click. Every access is guarded, because storage can be missing or
 * throw (a private profile, a cleared site, a test environment).
 *
 * An empty string means "never chosen", which is not the same as "This
 * machine" ('local'): the panels resolve an empty host to their default, and
 * only a host that was actually chosen or read is read again on its own.
 */
export interface ContainerPrefs {
  /** The mode last on screen, for the rail button. */
  mode: ContainerMode | null
  dockerHost: string
  k8sHost: string
  /** '' = the kubeconfig's current context. */
  k8sContext: string
  /** '' = all namespaces. */
  k8sNamespace: string
}

export const CONTAINER_PREFS_KEY = 'pmf-ops.containers'

export const EMPTY_CONTAINER_PREFS: ContainerPrefs = {
  mode: null,
  dockerHost: '',
  k8sHost: '',
  k8sContext: '',
  k8sNamespace: ''
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Whatever was stored, cleaned: an unknown shape or a later version's extra fields are ignored. */
export function parseContainerPrefs(raw: string | null): ContainerPrefs {
  if (!raw) return { ...EMPTY_CONTAINER_PREFS }
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return { ...EMPTY_CONTAINER_PREFS }
  }
  if (!v || typeof v !== 'object') return { ...EMPTY_CONTAINER_PREFS }
  const o = v as Record<string, unknown>
  return {
    mode: isContainerMode(o.mode) ? o.mode : null,
    dockerHost: str(o.dockerHost),
    k8sHost: str(o.k8sHost),
    k8sContext: str(o.k8sContext),
    k8sNamespace: str(o.k8sNamespace)
  }
}

function load(): ContainerPrefs {
  try {
    return parseContainerPrefs(localStorage.getItem(CONTAINER_PREFS_KEY))
  } catch {
    return { ...EMPTY_CONTAINER_PREFS }
  }
}

function save(p: ContainerPrefs): void {
  try {
    localStorage.setItem(CONTAINER_PREFS_KEY, JSON.stringify(p))
  } catch {
    /* A preference that did not stick costs one click next time. */
  }
}

interface ContainersState extends ContainerPrefs {
  setMode: (mode: ContainerMode) => void
  setDockerHost: (id: string) => void
  /** A host change forgets the context and namespace: both belong to the
   *  kubeconfig on the host they were chosen on. */
  setK8sHost: (id: string) => void
  /** A context change forgets the namespace, for the same reason. */
  setK8sContext: (ctx: string) => void
  setK8sNamespace: (ns: string) => void
}

const prefsOf = (s: ContainersState): ContainerPrefs => ({
  mode: s.mode,
  dockerHost: s.dockerHost,
  k8sHost: s.k8sHost,
  k8sContext: s.k8sContext,
  k8sNamespace: s.k8sNamespace
})

export const useContainers = create<ContainersState>((set, get) => {
  const put = (patch: Partial<ContainerPrefs>): void => {
    set(patch)
    save(prefsOf(get()))
  }
  return {
    ...load(),
    setMode: (mode) => {
      if (get().mode !== mode) put({ mode })
    },
    setDockerHost: (dockerHost) => {
      if (get().dockerHost !== dockerHost) put({ dockerHost })
    },
    setK8sHost: (k8sHost) => {
      if (get().k8sHost !== k8sHost) put({ k8sHost, k8sContext: '', k8sNamespace: '' })
    },
    setK8sContext: (k8sContext) => {
      if (get().k8sContext !== k8sContext) put({ k8sContext, k8sNamespace: '' })
    },
    setK8sNamespace: (k8sNamespace) => {
      if (get().k8sNamespace !== k8sNamespace) put({ k8sNamespace })
    }
  }
})
