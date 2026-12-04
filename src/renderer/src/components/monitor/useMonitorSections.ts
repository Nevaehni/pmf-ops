import { useEffect, useMemo } from 'react'
import { useApp } from '../../store/app'
import { useNav } from '../../store/nav'
import { useAlerts } from '../../store/alerts'
import { firingCount, useAlertChecks, watchAlertChecks } from '../../store/alertChecks'
import { useArmedRules } from '../../hooks/useArmedRules'
import {
  isOperateModule,
  isPromotedModule,
  moduleEnabled,
  modulesOnSurface,
  type ModuleDef,
  type ModuleId
} from '../../../../shared/modules'

export type MonitorSection = 'overview' | 'alerts' | ModuleId

export interface MonitorSections {
  /** Every read module that is on, promoted ones included. Panels mount from this. */
  enabledRead: ModuleDef[]
  /** The sections a person picks from: `enabledRead` without the promoted
   *  modules (they have their own activity-bar buttons) and without `rules`
   *  (the Automations view of Alerts). */
  tabs: ModuleDef[]
  /** Read modules that are switched off, so the navigation can say they exist. */
  offTabs: ModuleDef[]
  /** The section on screen, after the guards below. */
  activeTab: MonitorSection
  /** Built-in alerts plus firing rule rows in this workspace. */
  alertCount: number
}

/**
 * What Monitoring's navigation offers, shared by the page and its sidebar so
 * the two cannot disagree about which sections exist or which one is open.
 *
 * TWO LISTS, and the difference between them is load-bearing. `enabledRead` is
 * every read module that is on; `tabs` is the subset the navigation draws. A
 * promoted module (Docker, Kubernetes, CI/CD, local processes) is reached from
 * the activity bar instead, but it is still a `monitorTab` whose panel is
 * mounted in FleetMonitor — see PROMOTED_MODULE_IDS. Collapsing the two lists
 * would make `activeTab` fall back to Overview the moment somebody pressed
 * Docker on the rail.
 *
 * `rules` is the one module that can be in `enabledRead` while switched off:
 * the module toggle hides panels, it does not stop the rule engine, so while
 * anything is armed its list and its disarm control stay reachable.
 */
export function useMonitorSections(): MonitorSections {
  const modules = useApp((s) => s.settings.modules)
  const activeWs = useApp((s) => s.activeWorkspaceId)
  const tab = useNav((s) => s.monitorTab)
  const builtinAlertCount = useAlerts((s) => Object.keys(s.active).length)
  const ruleChecks = useAlertChecks((s) => s.checks)
  // Idempotent: the first caller subscribes, later ones do nothing.
  useEffect(() => watchAlertChecks(), [])
  const rulesArmed = useArmedRules()

  const enabledRead = useMemo<ModuleDef[]>(
    () =>
      modulesOnSurface('read').filter(
        (m) => moduleEnabled(modules, m.id) || (m.id === 'rules' && rulesArmed)
      ),
    [modules, rulesArmed]
  )
  const tabs = useMemo<ModuleDef[]>(
    () => enabledRead.filter((m) => !isPromotedModule(m.id) && m.id !== 'rules'),
    [enabledRead]
  )
  // A promoted module that is off stays in here on purpose: its rail icon is
  // hidden while it is off, so this is the only thing left that says it exists.
  const offTabs = useMemo<ModuleDef[]>(
    () =>
      modulesOnSurface('read').filter(
        (m) => !moduleEnabled(modules, m.id) && !(m.id === 'rules' && rulesArmed)
      ),
    [modules, rulesArmed]
  )

  // A module switched off while its section is open would otherwise leave the
  // page blank, and an `operate` id can still arrive from a store written
  // before the Operations split; both land on Overview.
  const activeTab: MonitorSection =
    tab === 'rules'
      ? 'alerts'
      : tab === 'overview' ||
          tab === 'alerts' ||
          (!isOperateModule(tab) && enabledRead.some((m) => m.id === tab))
        ? tab
        : 'overview'

  return {
    enabledRead,
    tabs,
    offTabs,
    activeTab,
    alertCount: builtinAlertCount + firingCount(ruleChecks, activeWs)
  }
}
