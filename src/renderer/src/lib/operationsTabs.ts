import { moduleEnabled, type ModuleState, type OperateModuleId } from '../../../shared/modules'
import type { MessageKey } from '../../../shared/i18n'

// The tabs of the Operations page, and which module each one needs.
//
// The page used to have one tab per operate module, with three panels folded
// under Jobs as sub-tabs and the switched-off modules behind a `+` at the far
// end of the strip. People could not tell what the page was for, could not find
// "edit a crontab" (it was Jobs › Change a schedule), and once they had turned a
// module on, the list that offered it disappeared and nothing on the page could
// turn it off again.
//
// So: an Overview tab that is always there and lists every operation with its
// switch, and one flat tab per TASK. A task tab still belongs to exactly one
// module, which is what keeps a nav pointer from naming a tab whose module is
// off: `resolveOperationsTab` sends it to the Overview instead, where the
// switch for that module is.

export type OperationsTab =
  | 'overview'
  | 'broadcast'
  | 'patch'
  | 'jobs'
  | 'schedule'
  | 'install'
  | 'keyRevoke'

export type OperationsTaskTab = Exclude<OperationsTab, 'overview'>

/** Which module turns each task tab on. Three tabs share `jobs`. */
export const OPERATIONS_TAB_MODULE: Record<OperationsTaskTab, OperateModuleId> = {
  broadcast: 'broadcast',
  patch: 'patch',
  jobs: 'jobs',
  schedule: 'jobs',
  install: 'jobs',
  keyRevoke: 'keyRevoke'
}

/** What each tab is called, on the strip and in the sidebar. */
export const OPERATIONS_TAB_LABEL: Record<OperationsTab, MessageKey> = {
  overview: 'operations.tab.overview',
  broadcast: 'operations.tab.broadcast',
  patch: 'operations.tab.patch',
  jobs: 'operations.tab.jobs',
  schedule: 'operations.tab.schedule',
  install: 'operations.tab.install',
  keyRevoke: 'operations.tab.keyRevoke'
}

/** Strip order. */
export const OPERATIONS_TASK_TABS: readonly OperationsTaskTab[] = [
  'broadcast',
  'patch',
  'jobs',
  'schedule',
  'install',
  'keyRevoke'
]

export function isOperationsTab(v: unknown): v is OperationsTab {
  return v === 'overview' || (OPERATIONS_TASK_TABS as readonly unknown[]).includes(v)
}

/** The tabs a person with these modules sees: the Overview, then every task
 *  whose module is on. */
export function operationsTabsShown(modules: ModuleState | undefined): OperationsTab[] {
  return ['overview', ...OPERATIONS_TASK_TABS.filter((t) => moduleEnabled(modules, OPERATIONS_TAB_MODULE[t]))]
}

/** The tab to show for a request: the one asked for if its module is on,
 *  otherwise the Overview, which has the switch for it. */
export function resolveOperationsTab(requested: OperationsTab, modules: ModuleState | undefined): OperationsTab {
  if (requested === 'overview') return 'overview'
  return moduleEnabled(modules, OPERATIONS_TAB_MODULE[requested]) ? requested : 'overview'
}

/**
 * The module a request for this tab is really asking about, so the Overview
 * can say "X is switched off" and offer the switch. Null for the Overview.
 */
export function moduleForOperationsTab(tab: OperationsTab): OperateModuleId | null {
  return tab === 'overview' ? null : OPERATIONS_TAB_MODULE[tab]
}

/**
 * Where a module's own entry point lands on this page.
 *
 * `cicdTrigger` has no tab: its buttons render inside the CI/CD page beside the
 * runs they act on. Asking for it here lands on the Overview, where its switch
 * and its "Open CI/CD" button are.
 */
export function operationsTabForModule(id: OperateModuleId): OperationsTab {
  return id === 'cicdTrigger' ? 'overview' : id
}
