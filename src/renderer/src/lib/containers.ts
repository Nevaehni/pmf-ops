import type { DockerContainer } from '../../../shared/docker'
import type { K8sPod } from '../../../shared/kubernetes'
import { moduleEnabled, type ModuleState } from '../../../shared/modules'

/**
 * The Containers page: Docker and Kubernetes behind one rail button.
 *
 * They were two destinations doing the same job for two runtimes — "what is
 * running, is it healthy, show me its logs, restart it, get me a shell" — with
 * two toolbars, two row layouts and two ideas of what a healthy row looks like.
 * They are one page with a mode switch now.
 *
 * THE MODE IS THE MONITOR TAB. `docker` and `kubernetes` are still the two
 * module ids, still the two `monitorTab` values and still two switches in
 * Settings > Modules. Nothing that pointed at either page had to change: the
 * command palette, `openMonitor('docker')`, navigation history and the
 * onboarding tips all land on Containers with the right mode selected, because
 * the value they carry IS the mode. A third id ('containers') would have needed
 * every one of those pointers rewritten and a migration for each; this needed
 * none.
 */
export type ContainerMode = 'docker' | 'kubernetes'

export const CONTAINER_MODES: readonly ContainerMode[] = ['docker', 'kubernetes']

/**
 * "This machine" as a host, in both modes. A sentinel in the page's own
 * selection and never a row in `servers` — see shared/execTarget.ts for why a
 * pseudo-server would be an agent-addressable target the moment it was saved.
 */
export const CONTAINER_LOCAL_ID = 'local'

export function isContainerMode(tab: unknown): tab is ContainerMode {
  return tab === 'docker' || tab === 'kubernetes'
}

/** The modes this install has switched on, in switch order. */
export function enabledContainerModes(modules: ModuleState | undefined): ContainerMode[] {
  return CONTAINER_MODES.filter((m) => moduleEnabled(modules, m))
}

/**
 * Where the Containers rail button goes.
 *
 * Standing on a mode: stay on it, so pressing the lit button is not a mode
 * switch. Anywhere else: the mode last used, so coming back lands where you
 * left. A remembered mode whose module has since been switched off falls
 * through to the first one still on. `null` when both are off, in which case
 * the rail shows no button at all.
 */
export function containersRailTarget(
  currentTab: unknown,
  remembered: ContainerMode | null | undefined,
  enabled: readonly ContainerMode[]
): ContainerMode | null {
  if (isContainerMode(currentTab) && enabled.includes(currentTab)) return currentTab
  if (remembered && enabled.includes(remembered)) return remembered
  return enabled[0] ?? null
}

// ---------------------------------------------------------------------------
// Status at a glance
// ---------------------------------------------------------------------------

/**
 * One colour vocabulary for both runtimes.
 *
 *   ok      running and, where the runtime says, healthy
 *   warn    on its way somewhere: starting, pending, paused, not all ready
 *   danger  failing: crash-looping, unhealthy, exited with an error, dead
 *   idle    stopped on purpose, or finished: exited 0, Completed, created
 *
 * `idle` is the one the panels used to get wrong. A one-shot migration that
 * exited 0 was painted red beside the services it had just prepared, so the
 * eye was pulled to the one container that had done exactly its job.
 */
export type ContainerTone = 'ok' | 'warn' | 'danger' | 'idle'

/** The `.chip` modifier for a tone. `idle` is the plain chip. */
export function toneClass(tone: ContainerTone): string {
  return tone === 'idle' ? '' : tone
}

/** Docker's own health suffix on the status line: "Up 2 days (healthy)". */
export function dockerHealthOf(status: string): 'healthy' | 'unhealthy' | 'starting' | null {
  const m = /\((healthy|unhealthy|health: starting)\)/.exec(status)
  if (!m) return null
  return m[1] === 'health: starting' ? 'starting' : (m[1] as 'healthy' | 'unhealthy')
}

/** The exit code in "Exited (137) 3 minutes ago", or null when there is none. */
export function dockerExitCode(status: string): number | null {
  const m = /^Exited \((-?\d+)\)/.exec(status.trim())
  return m ? Number(m[1]) : null
}

export function dockerTone(c: Pick<DockerContainer, 'state' | 'status'>): ContainerTone {
  switch (c.state) {
    case 'running': {
      const health = dockerHealthOf(c.status)
      if (health === 'unhealthy') return 'danger'
      if (health === 'starting') return 'warn'
      return 'ok'
    }
    // A container docker keeps restarting is the Docker spelling of a crash
    // loop, not a container on its way up.
    case 'restarting':
    case 'dead':
      return 'danger'
    case 'exited': {
      const code = dockerExitCode(c.status)
      // Unknown is not success. Only an exit docker reported as 0 is "done".
      return code === 0 ? 'idle' : 'danger'
    }
    case 'paused':
    case 'removing':
      return 'warn'
    default:
      return 'idle'
  }
}

/** The label the status chip shows: the state, with health when docker gave one. */
export function dockerStateLabel(c: Pick<DockerContainer, 'state' | 'status'>): string {
  const health = dockerHealthOf(c.status)
  if (c.state === 'running' && health && health !== 'healthy') return health
  return c.state
}

const POD_FAILING = /CrashLoopBackOff|Error|Failed|Evicted|BackOff|ErrImage|OOMKilled|Invalid|Unknown/i

export function podTone(p: Pick<K8sPod, 'status' | 'ready'>): ContainerTone {
  if (POD_FAILING.test(p.status)) return 'danger'
  if (p.status === 'Succeeded' || p.status === 'Completed') return 'idle'
  const [ready, total] = p.ready.split('/')
  if (p.status === 'Running' && ready === total) return 'ok'
  return 'warn'
}

/** Whether a row belongs under "Needs attention". */
export const needsAttention = (tone: ContainerTone): boolean => tone === 'warn' || tone === 'danger'

export interface StatusSummary {
  total: number
  ok: number
  attention: number
  idle: number
}

export function summariseTones(tones: readonly ContainerTone[]): StatusSummary {
  const s: StatusSummary = { total: tones.length, ok: 0, attention: 0, idle: 0 }
  for (const tone of tones) {
    if (tone === 'ok') s.ok++
    else if (tone === 'idle') s.idle++
    else s.attention++
  }
  return s
}

/** The list filter both modes share: everything, or only what needs a look. */
export type StatusFilter = 'all' | 'attention'

/**
 * The rows a filter and a search leave on screen.
 *
 * `text` is whatever the row shows, so what you can read is what you can
 * search. Matching is case-insensitive and on every whitespace-separated term,
 * so "api prod" finds the api pod in the prod namespace.
 */
export function filterRows<T>(
  rows: readonly T[],
  opts: { filter: StatusFilter; query: string; tone: (row: T) => ContainerTone; text: (row: T) => string }
): T[] {
  const terms = opts.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((row) => {
    if (opts.filter === 'attention' && !needsAttention(opts.tone(row))) return false
    if (terms.length === 0) return true
    const hay = opts.text(row).toLowerCase()
    return terms.every((t) => hay.includes(t))
  })
}

/**
 * A pod's age the way `kubectl get pods` prints it: "40s", "12m", "5h", "3d".
 *
 * The read carries the pod's start time, an ISO timestamp: exact, and
 * unreadable at a glance in a list. Anything that is not a timestamp is shown
 * as it came, and nothing at all as "-".
 */
export function podAge(start: string, now = Date.now()): string {
  if (!start) return '-'
  const at = Date.parse(start)
  if (Number.isNaN(at)) return start
  const s = Math.max(0, Math.floor((now - at) / 1000))
  if (s < 120) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 120) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h`
  return `${Math.floor(h / 24)}d`
}
