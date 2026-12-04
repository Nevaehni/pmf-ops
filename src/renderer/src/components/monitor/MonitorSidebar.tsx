import { useEffect, useMemo } from 'react'
import { Bell, FolderPlus, Folder, LayoutDashboard, Plus } from 'lucide-react'
import { useApp, useWorkspaceMonitorGroups } from '../../store/app'
import { openSettings, useNav } from '../../store/nav'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import {
  OPERATIONS_TAB_LABEL,
  operationsTabsShown,
  resolveOperationsTab
} from '../../lib/operationsTabs'
import { useMonitorSections } from './useMonitorSections'

/**
 * Monitoring's navigation.
 *
 * This used to be a list of the workspace's servers, which is the one list the
 * page beside it already shows as cards, and pressing a row left Monitoring for
 * that server's own tab. People could not tell what it was for. The page's real
 * problem was the other way round: a long strip of tabs across the top, with
 * more behind `More` and more again behind `+`.
 *
 * So the sidebar is now where the sections are, and while it is showing the
 * page drops its strip (see `monitorNavInSidebar`). Collapse the sidebar and
 * the strip comes back, so nothing becomes unreachable.
 */
export function MonitorSidebar(): React.JSX.Element {
  const rail = useNav((s) => s.fleetRail)
  useEffect(() => {
    useNav.setState({ monitorNavInSidebar: true })
    return () => useNav.setState({ monitorNavInSidebar: false })
  }, [])
  return rail === 'operations' ? <OperationsNav /> : <MonitoringNav />
}

function MonitoringNav(): React.JSX.Element {
  const t = useT()
  const setTab = useNav((s) => s.setMonitorTab)
  const { tabs, offTabs, activeTab, alertCount } = useMonitorSections()
  const groups = useWorkspaceMonitorGroups()
  const named = useMemo(() => groups.filter((g) => !g.system), [groups])
  const addMonitorGroup = useApp((s) => s.addMonitorGroup)
  const toggleMonitorGroup = useApp((s) => s.toggleMonitorGroup)

  const showGroup = (id: string, collapsed: boolean): void => {
    setTab('overview')
    if (collapsed) toggleMonitorGroup(id)
    // After the Overview is on screen and the group has opened.
    requestAnimationFrame(() =>
      document.getElementById(`monitor-group-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    )
  }

  return (
    <nav aria-label={t('layout.sidebar.fleetMonitor')}>
      <div className="tree-section">
        <div
          className={clsx('tree-row', activeTab === 'overview' && 'active')}
          aria-current={activeTab === 'overview' ? 'page' : undefined}
          onClick={() => setTab('overview')}
        >
          <LayoutDashboard size={14} />
          <span className="label">{t('monitor.fleet.overview')}</span>
        </div>
        <div
          className={clsx('tree-row', activeTab === 'alerts' && 'active')}
          aria-current={activeTab === 'alerts' ? 'page' : undefined}
          onClick={() => setTab('alerts')}
        >
          <Bell size={14} />
          <span className="label">{t('monitor.fleet.alerts')}</span>
          {/* Only when there is one: a permanent "0" trains people to stop
              reading it. */}
          {alertCount > 0 && <span className="chip danger spacer">{alertCount}</span>}
        </div>
      </div>

      <div className="tree-section">
        <div className="tree-section-label">{t('monitor.sidebar.checks')}</div>
        {tabs.map((m) => (
          <div
            key={m.id}
            className={clsx('tree-row', activeTab === m.id && 'active')}
            aria-current={activeTab === m.id ? 'page' : undefined}
            title={t(m.detailKey)}
            onClick={() => setTab(m.id)}
          >
            <span className="label">{t(m.labelKey)}</span>
          </div>
        ))}
        {/* The checks that exist and are switched off, so a person who never
            opened Settings still learns they are there. */}
        {offTabs.length > 0 && (
          <div
            className="tree-row mon-nav-more"
            title={t('monitor.fleet.offModulesTitle', { count: offTabs.length })}
            onClick={() => openSettings('modules')}
          >
            <Plus size={14} />
            <span className="label">{t('monitor.sidebar.moreChecks', { count: offTabs.length })}</span>
          </div>
        )}
      </div>

      <div className="tree-section">
        <div className="tree-section-label">
          {t('monitor.sidebar.groups')}
          {named.length > 0 && <span className="count">{named.length}</span>}
        </div>
        {named.map((g) => (
          <div
            key={g.id}
            className="tree-row"
            title={t('monitor.sidebar.groupTitle', { name: g.name })}
            onClick={() => showGroup(g.id, g.collapsed)}
          >
            <Folder size={14} className="folder-icon" />
            <span className="label">{g.name}</span>
            <span className="spacer mon-nav-count">{g.serverIds.length}</span>
          </div>
        ))}
        {/* What a group is for, said where groups are made. "New group" alone
            left people guessing whether it grants access, changes alerts or
            does something to the servers: it does none of that. */}
        <div className="mon-nav-hint">
          <span>{t('monitor.sidebar.groupsWhy')}</span>
          <button
            className="btn sm ghost"
            onClick={() => {
              addMonitorGroup(t('monitor.fleet.newGroupName'))
              setTab('overview')
            }}
          >
            <FolderPlus size={13} /> {t('monitor.fleet.newGroup')}
          </button>
        </div>
      </div>
    </nav>
  )
}

function OperationsNav(): React.JSX.Element {
  const t = useT()
  const modules = useApp((s) => s.settings.modules)
  const requested = useNav((s) => s.operationsTab)
  const setTab = useNav((s) => s.setOperationsTab)
  const tabs = useMemo(() => operationsTabsShown(modules), [modules])
  const active = resolveOperationsTab(requested, modules)
  return (
    <nav aria-label={t('layout.activity.operations')}>
      <div className="tree-section">
        {tabs.map((id) => (
          <div
            key={id}
            data-testid={`ops-nav-${id}`}
            className={clsx('tree-row', active === id && 'active')}
            aria-current={active === id ? 'page' : undefined}
            onClick={() => setTab(id)}
          >
            {id === 'overview' && <LayoutDashboard size={14} />}
            <span className="label">{t(OPERATIONS_TAB_LABEL[id])}</span>
          </div>
        ))}
      </div>
    </nav>
  )
}
