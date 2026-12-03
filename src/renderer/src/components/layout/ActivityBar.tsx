import { railShown, type RailItem } from '../../lib/rail'
import {
  Server,
  Database,
  Network,
  Activity,
  KeyRound,
  Bot,
  MessageSquare,
  Globe,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  Wrench,
  Container,
  GitBranch,
  SquareActivity,
  Satellite
} from 'lucide-react'
import { useApp } from '../../store/app'
import { clsx } from '../../lib/format'
import { openMonitor, openOperations, useNav } from '../../store/nav'
import { MODULES, PROMOTED_MODULE_IDS, moduleEnabled, type ModuleId } from '../../../../shared/modules'
import { useT } from '../../lib/i18n'
import { containersRailTarget, enabledContainerModes, isContainerMode } from '../../lib/containers'
import { useContainers } from '../../store/containers'
import type { MessageKey } from '../../../../shared/i18n'
import type { ActivityView } from '../../types'

/**
 * The app's top-level destinations.
 *
 * Exported because the command palette lists them too, and a palette built from
 * its own private copy is how six of these ended up unreachable from Ctrl+K
 * while the walkthrough claimed it reached every action in the app.
 */
export const ACTIVITY_ITEMS: {
  id: ActivityView
  icon: React.ReactNode
  labelKey: MessageKey
  /**
   * What the rail prints under the icon, when that is not the full label.
   *
   * The rail is a fixed-width column and the palette is a full-width list, so
   * the same string cannot serve both: "Tunnels & VPN" is the honest name of
   * the destination and does not fit under a 20px icon. The long one stays the
   * tooltip and the accessible name, which is what a person reads when they
   * are unsure; this is the one they read when they already know.
   */
  railKey?: MessageKey
}[] = [
  { id: 'connections', icon: <Server size={20} />, labelKey: 'layout.activity.connections', railKey: 'layout.activity.connectionsRail' },
  { id: 'databases', icon: <Database size={20} />, labelKey: 'layout.activity.databases', railKey: 'layout.activity.databasesRail' },
  { id: 'tunnels', icon: <Network size={20} />, labelKey: 'layout.activity.tunnels', railKey: 'layout.activity.tunnelsRail' },
  { id: 'http', icon: <Globe size={20} />, labelKey: 'layout.activity.http', railKey: 'layout.activity.httpRail' },
  { id: 'monitor', icon: <Activity size={20} />, labelKey: 'layout.activity.monitor', railKey: 'layout.activity.monitorRail' },
  { id: 'vault', icon: <KeyRound size={20} />, labelKey: 'layout.activity.vault' },
  { id: 'chat', icon: <MessageSquare size={20} />, labelKey: 'layout.activity.chat', railKey: 'layout.activity.chatRail' },
  { id: 'ai', icon: <Bot size={20} />, labelKey: 'layout.activity.ai' }
]

/**
 * The visible label under an icon.
 *
 * `aria-hidden`, and every button carries an `aria-label` with its full
 * sentence, so adding this text changed no accessible name. It matters most on
 * the bug-report button, whose tooltip explains its red dot: a screen reader
 * gets the recording sentence rather than a short label beside an unnamed
 * decoration.
 */
function RailLabel({ children }: { children: string }): React.JSX.Element {
  return (
    <span className="activity-label" aria-hidden>
      {children}
    </span>
  )
}

/**
 * The icon for each promoted module.
 *
 * Here rather than in the registry because src/shared/modules.ts is imported by
 * the main process, which has no React in it. Keyed by the id so a module
 * promoted without an icon is a compile error rather than a blank button, and
 * tests/promotedModules.test.ts pins this map against PROMOTED_MODULE_IDS.
 */
const PROMOTED_ICONS: Record<string, React.ReactNode> = {
  // Docker and Kubernetes share ONE button, Containers: one page with a mode
  // switch (see lib/containers.ts). The ship's wheel moved into that switch.
  containers: <Container size={20} />,
  cicd: <GitBranch size={20} />,
  // Deliberately not another waveform. `Activity` is Monitoring's icon and this
  // button's whole argument is that local processes are NOT that.
  processes: <SquareActivity size={20} />,
  // A dish, not a cloud and not two arrows in a circle. The relay is a thing
  // the user runs somewhere and points their machines at, which is what the
  // silhouette says; a cloud would say the opposite about where the data is,
  // and a refresh glyph is what every sync button in every app already wears.
  addy: <Satellite size={20} />
}

/**
 * What each promoted button says on hover.
 *
 * A tooltip per id rather than the registry `label`, because the rail is where
 * the subject distinction has to be legible: "Monitoring — reading the estate"
 * sits two buttons up, and `processes` is here precisely because it is not that.
 */
const PROMOTED_RAIL: Record<string, MessageKey> = {
  containers: 'layout.activity.promoted.containersRail',
  cicd: 'layout.activity.promoted.cicdRail',
  // The registry calls it "Local processes", which is the right name in a list
  // of twenty modules and one word too many under an icon. The distinction it
  // is drawing against Monitoring lives in the tooltip.
  processes: 'layout.activity.promoted.processesRail',
  // "Sync" rather than "Devices", which is the other half of the registry
  // label: in this app a "connection" and a "server" are already estate
  // machines, and a rail button called Devices beside them would read as a
  // third word for the same thing. Nothing else here says Sync.
  addy: 'layout.activity.promoted.addyRail'
}

const PROMOTED_TITLES: Record<string, MessageKey> = {
  containers: 'layout.activity.promoted.containersTitle',
  cicd: 'layout.activity.promoted.cicdTitle',
  processes: 'layout.activity.promoted.processesTitle',
  addy: 'layout.activity.promoted.addyTitle'
}

const items = ACTIVITY_ITEMS

export function ActivityBar(): React.JSX.Element {
  const t = useT()
  const activity = useApp((s) => s.activity)
  const setActivity = useApp((s) => s.setActivity)
  const toggleSidebar = useApp((s) => s.toggleSidebar)
  const sidebarCollapsed = useApp((s) => s.sidebarCollapsed)
  // Two rail buttons, one `activity`. See the comment on the Operations button.
  const rail = useNav((s) => s.fleetRail)
  const monitorTab = useNav((s) => s.monitorTab)
  const operationsTab = useNav((s) => s.operationsTab)
  const modules = useApp((s) => s.settings.modules)
  const hiddenRail = useApp((s) => s.settings.hiddenRail)

  // Promoted modules that are actually switched on.
  //
  // Gated on `moduleEnabled` rather than always shown, unlike the two fleet
  // buttons above. Those two always have somewhere to go -- an empty estate
  // still has an Overview -- where a rail button for a module that is off would
  // open a tab FleetMonitor does not render, which is the "pointer that opens
  // the wrong place" the nav store was written against.
  //
  // It also makes the module switches mean something visible: answering the
  // container question during setup makes an icon APPEAR, which is the only
  // feedback in the app that says a first-run answer did anything.
  const promoted = MODULES.filter(
    (m) => PROMOTED_MODULE_IDS.includes(m.id) && moduleEnabled(modules, m.id) && !isContainerMode(m.id)
  )
  // Docker and Kubernetes: one button whenever either is on. It opens the mode
  // on screen, else the one last used, else the first one switched on.
  const rememberedMode = useContainers((s) => s.mode)
  const containersTarget = containersRailTarget(monitorTab, rememberedMode, enabledContainerModes(modules))
  const onContainers = isContainerMode(monitorTab)

  // Monitoring is only "here" when the visible tab is one of its own. Without
  // this, standing on Docker lit both the Docker button and Monitoring, so the
  // rail claimed two destinations at once.
  const onPromotedTab = PROMOTED_MODULE_IDS.includes(monitorTab as ModuleId)

  return (
    <div className="activitybar">
      {/* A control, not a destination: the same ghost style as the rail, no
          border, no label, and only on pages that have a sidebar to hide.
          Settings and AI & MCP have none, so a button there did nothing. On
          Chat it hides the list of chats, which is that page's sidebar. */}
      {activity !== 'settings' && activity !== 'ai' && (
        <button
          className="activity-toggle"
          title={t(sidebarCollapsed ? 'layout.activity.showSidebar' : 'layout.activity.hideSidebar')}
          aria-label={t(sidebarCollapsed ? 'layout.activity.showSidebar' : 'layout.activity.hideSidebar')}
          aria-pressed={!sidebarCollapsed}
          onClick={toggleSidebar}
        >
          {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
        </button>
      )}
      {/* The destinations scroll; the sidebar toggle above and Report a bug and
          Settings below do not.

          This is not styling for its own sake, it is a reachability fix that
          promotion made necessary. The rail is a fixed column inside
          `.app-body { overflow: hidden }`, and the window may be 640px tall --
          576px of it left for this column after the title and status bars. Eleven
          buttons needed 520px and fit. The four promoted modules take it to
          fifteen buttons and about 696px, so 120px fell off the BOTTOM, and the
          two things at the bottom are the bug report and Settings -- the latter
          being the only route to the page that turns a module off again. A rail
          that grew a Docker icon by hiding the way to switch it back off would be
          a bad trade.
          Only this middle section scrolls, so the two fixed controls keep their
          positions whatever is enabled and whatever the window is doing. */}
      <div className="activity-scroll">
      {items.filter((it) => it.id === 'monitor' || railShown(hiddenRail, it.id as RailItem)).map((it) =>
        it.id === 'monitor' ? (
          // Monitoring and Operations are two destinations that share one
          // `activity` value, distinguished by `fleetRail`. They are separate
          // places to the user — separate icons, separate tab strips, separate
          // registers — and one mounted tree underneath, because
          // LogTailPanel stops its remote command on unmount and BroadcastPanel
          // holds a live run. Giving Operations its own ActivityView would mean
          // App.tsx mounting a second subtree and unmounting the first every
          // time somebody crossed between them, which is the behaviour
          // FleetMonitor's tab strip has always gone out of its way to avoid.
          //
          // Clicking a rail restores the tab it was last on rather than
          // resetting to the first one: crossing to Operations to start a
          // broadcast and coming back should land where you left, not on
          // Overview.
          <div key="fleet" style={{ display: 'contents' }}>
            {/* `onClick` restores the last MONITORING tab. `monitorTab` also
                holds the promoted tabs, so pressing Monitoring while standing on
                Docker would otherwise be a no-op that leaves Docker on screen
                with Monitoring lit. */}
            {railShown(hiddenRail, 'monitor') && (
            <button
              className={clsx(
                'activity-btn',
                activity === 'monitor' && rail === 'monitor' && !onPromotedTab && 'active'
              )}
              title={t('layout.activity.monitorTitle')}
              aria-label={t('layout.activity.monitorTitle')}
              onClick={() => openMonitor(onPromotedTab ? 'overview' : monitorTab)}
            >
              <Activity size={20} />
              <RailLabel>{t('layout.activity.monitorRail')}</RailLabel>
            </button>
            )}
            {railShown(hiddenRail, 'operations') && (
            <button
              className={clsx(
                'activity-btn',
                activity === 'monitor' && rail === 'operations' && 'active'
              )}
              title={t('layout.activity.operationsTitle')}
              aria-label={t('layout.activity.operationsTitle')}
              onClick={() => openOperations(operationsTab)}
            >
              {/* A spanner rather than another waveform. The two rails differ by
                  what they DO to a server, so the icons have to differ by more
                  than hue — an operator glancing at a 44px column reads the
                  silhouette and nothing else. */}
              <Wrench size={20} />
              <RailLabel>{t('layout.activity.operations')}</RailLabel>
            </button>
            )}
            {/* The promoted modules, immediately after the two fleet buttons.
                Here rather than at the top of the rail because they ARE fleet
                work -- a container runs on one of these servers -- and the four
                destinations above them (connections, databases, tunnels, HTTP)
                are the ones whose order people already have in their hands.
                Adding to the middle of a rail somebody has learned is the one
                change that makes every position below it wrong. */}
            {containersTarget && (
              <button
                className={clsx(
                  'activity-btn',
                  activity === 'monitor' && rail === 'monitor' && onContainers && 'active'
                )}
                title={t(PROMOTED_TITLES.containers)}
                aria-label={t(PROMOTED_TITLES.containers)}
                onClick={() => openMonitor(containersTarget)}
              >
                {PROMOTED_ICONS.containers}
                <RailLabel>{t(PROMOTED_RAIL.containers)}</RailLabel>
              </button>
            )}
            {promoted.map((m) => (
              <button
                key={m.id}
                className={clsx(
                  'activity-btn',
                  activity === 'monitor' && rail === 'monitor' && monitorTab === m.id && 'active'
                )}
                title={PROMOTED_TITLES[m.id] ? t(PROMOTED_TITLES[m.id]) : t(m.labelKey)}
                aria-label={PROMOTED_TITLES[m.id] ? t(PROMOTED_TITLES[m.id]) : t(m.labelKey)}
                onClick={() => openMonitor(m.id)}
              >
                {PROMOTED_ICONS[m.id]}
                <RailLabel>{PROMOTED_RAIL[m.id] ? t(PROMOTED_RAIL[m.id]) : t(m.labelKey)}</RailLabel>
              </button>
            ))}
          </div>
        ) : (
          <button
            key={it.id}
            className={clsx('activity-btn', activity === it.id && 'active')}
            title={t(it.labelKey)}
            aria-label={t(it.labelKey)}
            onClick={() => setActivity(it.id)}
          >
            {it.icon}
            <RailLabel>{t(it.railKey ?? it.labelKey)}</RailLabel>
          </button>
        )
      )}
      </div>
      {/* Directly above the gear, because that is where a person looks for help
          — and because this rail is the only chrome that is on screen on every
          view, whatever is open. The status bar was the other candidate and it
          is the wrong shape for this: every chip there reports a state, three of
          them appear only when something is wrong, and they compete for one row
          of horizontal space that already holds the workspace, the session
          count, the approval countdown, the alert count, the backup warning, the
          update indicator and the local metric. A permanent action chip in that
          row either pushes a warning off a narrow window or teaches that a chip
          may or may not be a status — and this control has to be found by
          someone who has never gone looking for it.

          It does not take an `active` class: it opens a browser, so there is no
          view here for the rail to be showing. */}
      <button
        className={clsx('activity-btn', activity === 'settings' && 'active')}
        // No dot. One used to sit here for an out-of-date backup, and even with
        // its meaning in the tooltip, a red dot on a button that opens fourteen
        // sections read as "something somewhere is wrong". The title bar's bell
        // says what, says why, and goes to the page that fixes it.
        title={t('common.settings')}
        aria-label={t('common.settings')}
        onClick={() => setActivity('settings')}
      >
        <Settings size={20} />
        <RailLabel>{t('layout.activity.settingsRail')}</RailLabel>
      </button>
    </div>
  )
}
