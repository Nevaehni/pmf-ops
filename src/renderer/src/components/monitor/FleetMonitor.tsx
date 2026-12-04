import { useEffect, useMemo, useRef, useState } from 'react'
import { PanelAbout } from './PanelShell'
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Download,
  FolderPlus,
  Plus,
  Trash2,
  Wrench
} from 'lucide-react'
import { useApp, useWorkspaceMonitorGroups, useWorkspaceServers } from '../../store/app'
import { EmptyState } from '../common/EmptyState'
import { ServerMonitorCard } from './ServerMonitorCard'
import { fleetTotals, useFleet } from '../../store/fleet'
import { bridgeHas } from '../../lib/bridge'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { useUnitPolicy } from '../../lib/unitPolicy'
import type { MonitorGroup, Server } from '../../types'
import type { MessageKey } from '../../../../shared/i18n'
import { AlertsPanel, type AlertsView } from './AlertsPanel'
import { firingCount, useAlertChecks, watchAlertChecks } from '../../store/alertChecks'
import { MoveToGroup } from './MoveToGroup'
import './monitorGroups.css'
import { useAlerts } from '../../store/alerts'
import { FleetHealth } from './FleetHealth'
import { summariseFleetHealth } from '../../../../shared/hostHealth'
import { FleetKpis } from './FleetKpis'
import { HttpMonitorPanel } from './HttpMonitorPanel'
import { NetToolsPanel } from './NetToolsPanel'
import { FleetSearch } from './FleetSearch'
import { InventoryPanel } from './InventoryPanel'
import { AccessPanel } from './AccessPanel'
import { PosturePanel } from './PosturePanel'
import { DriftPanel } from './DriftPanel'
import { CapacityPanel } from './CapacityPanel'
import { LogTailPanel } from './LogTailPanel'
import { CronPanel } from './CronPanel'
import { ServicesPanel } from './ServicesPanel'
import { ChangeLogPanel } from './ChangeLogPanel'
import { AddyPanel } from '../addy/AddyPanel'
import {
  isOperateModule,
  isPromotedModule,
  moduleEnabled,
  modulesOnSurface,
  type ModuleDef,
  type ModuleId
} from '../../../../shared/modules'
import { openSettings, useNav } from '../../store/nav'
import { useArmedRules } from '../../hooks/useArmedRules'
import { useClickOutside } from '../../hooks/useClickOutside'
import { OperationsView } from '../operations/OperationsView'
import { splitTabStrip } from './tabStrip'
import { DockerPanel } from '../docker/DockerPanel'
import { KubernetesPanel } from '../kubernetes/KubernetesPanel'
import { ContainersHeader } from '../containers/ContainersHeader'
import { isContainerMode } from '../../lib/containers'
import { ProcessesPanel } from '../processes/ProcessesPanel'
import { CicdPanel } from '../cicd/CicdPanel'

/**
 * How many tabs may stand in the strip at once, Overview and Alerts included.
 *
 * Eight is not a taste judgement. At the app's minimum useful width the strip
 * wrapped onto a second row somewhere between eight and nine buttons, and a
 * wrapped row is where this went wrong before: enabling one module reflowed
 * every row and could exile Kubernetes onto a line of its own, so the position
 * of every tab depended on which OTHER modules were on. A ceiling makes each
 * tab's position depend only on the tabs before it.
 */
const MAX_STRIP_TABS = 8

// What is being dragged, and where it would land. Cards and groups share one
// drag state because a card can be dropped on a group header and a group can
// be dropped between groups — keeping two would let both highlight at once.
/**
 * What each tab is for, in one line under the strip. The panels' own (i)
 * explains how; this says why you would be here at all.
 */
const PURPOSE: Partial<Record<'overview' | 'alerts' | ModuleId, MessageKey>> = {
  overview: 'monitor.purpose.overview',
  alerts: 'monitor.purpose.alerts',
  fleetSearch: 'monitor.purpose.fleetSearch',
  inventory: 'monitor.purpose.inventory',
  access: 'monitor.purpose.access',
  capacity: 'monitor.purpose.capacity',
  changeLog: 'monitor.purpose.changeLog',
  drift: 'monitor.purpose.drift',
  posture: 'monitor.purpose.posture',
  httpChecks: 'monitor.purpose.httpChecks',
  netTools: 'monitor.purpose.netTools',
  logTail: 'monitor.purpose.logTail',
  cron: 'monitor.purpose.cron',
  services: 'monitor.purpose.services'
}

type Drag = { kind: 'card'; id: string } | { kind: 'group'; id: string } | null
type DropAt = { groupId: string; index: number } | null

function GroupSection({
  group,
  index,
  cards,
  drag,
  dropAt,
  groupDrop,
  setDrag,
  setDropAt,
  setGroupDrop,
  commit,
  bare = false
}: {
  group: MonitorGroup
  index: number
  /** Only the Ungrouped bucket exists: no header, the cards alone. A header
   *  reading "Ungrouped" over every server says nothing but "you have not done
   *  something", without saying what or why. */
  bare?: boolean
  cards: Server[]
  drag: Drag
  dropAt: DropAt
  groupDrop: number | null
  setDrag: (d: Drag) => void
  setDropAt: (d: DropAt) => void
  setGroupDrop: (i: number | null) => void
  commit: () => void
}): React.JSX.Element {
  const openServer = useApp((s) => s.openServer)
  const toggleMonitorGroup = useApp((s) => s.toggleMonitorGroup)
  const renameMonitorGroup = useApp((s) => s.renameMonitorGroup)
  const deleteMonitorGroup = useApp((s) => s.deleteMonitorGroup)
  const t = useT()
  const [renaming, setRenaming] = useState(false)

  const draggingCard = drag?.kind === 'card'
  const draggingGroup = drag?.kind === 'group'

  // A slot opens where the card would land. Rendered as a real grid item so
  // the surrounding cards move aside instead of the drop being a guess.
  const slotAt = (i: number): React.JSX.Element | null =>
    draggingCard && dropAt?.groupId === group.id && dropAt.index === i ? (
      <div
        key={`slot-${i}`}
        className="card-slot"
        // Hovering the slot must hold the position it is already showing.
        // Without this the event reaches the grid, which reads any uncovered
        // space as "drop at the end", and the gap jumps away from the cursor.
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          commit()
        }}
      />
    ) : null

  return (
    <section className={clsx('monitor-group', groupDrop === index && 'group-dragover')}>
      {!bare && (
      <div
        className={clsx('mg-head', draggingCard && dropAt?.groupId === group.id && 'dragover')}
        draggable={!group.system && !renaming}
        onDragStart={() => !group.system && setDrag({ kind: 'group', id: group.id })}
        onDragEnd={() => {
          setDrag(null)
          setDropAt(null)
          setGroupDrop(null)
        }}
        onDragOver={(e) => {
          if (draggingGroup && !group.system) {
            e.preventDefault()
            setGroupDrop(index)
            return
          }
          // Dropping a card on the header files it at the end of the group,
          // which is the only way to reach a collapsed one.
          if (draggingCard) {
            e.preventDefault()
            setDropAt({ groupId: group.id, index: cards.length })
          }
        }}
        onDrop={(e) => {
          e.preventDefault()
          commit()
        }}
        onClick={() => !renaming && toggleMonitorGroup(group.id)}
        onDoubleClick={() => !group.system && setRenaming(true)}
      >
        <ChevronRight size={15} className={clsx('chev', !group.collapsed && 'open')} />
        {renaming ? (
          <input
            className="mg-rename"
            autoFocus
            defaultValue={group.name}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              const v = e.target.value.trim()
              if (v) renameMonitorGroup(group.id, v)
              setRenaming(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') setRenaming(false)
            }}
          />
        ) : (
          <span className="mg-name">{group.system ? t('monitor.groups.ungrouped') : group.name}</span>
        )}
        <span className="count">{cards.length}</span>
        {group.system && cards.length > 0 && <span className="mg-note">{t('monitor.groups.ungroupedNote')}</span>}
        <span className="grow" />
        {!group.system && !renaming && (
          <button
            className="icon-btn xs"
            title={t('monitor.fleet.deleteGroup')}
            onClick={(e) => {
              e.stopPropagation()
              deleteMonitorGroup(group.id)
            }}
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>
      )}

      {(bare || !group.collapsed) && (
        <div
          className="monitor"
          onDragOver={(e) => {
            if (!draggingCard) return
            e.preventDefault()
            setDropAt({ groupId: group.id, index: cards.length })
          }}
          onDrop={(e) => {
            e.preventDefault()
            commit()
          }}
        >
          {cards.map((s, i) => (
            <div key={s.id} style={{ display: 'contents' }}>
              {slotAt(i)}
              <div
                className={clsx('card-drag', drag?.kind === 'card' && drag.id === s.id && 'dragging')}
                draggable
                onDragStart={() => setDrag({ kind: 'card', id: s.id })}
                onDragEnd={() => {
                  setDrag(null)
                  setDropAt(null)
                }}
                onDragOver={(e) => {
                  if (!draggingCard) return
                  e.preventDefault()
                  // Left half of a card means "before it", right half "after".
                  e.stopPropagation()
                  const r = e.currentTarget.getBoundingClientRect()
                  const after = e.clientX > r.left + r.width / 2
                  setDropAt({ groupId: group.id, index: after ? i + 1 : i })
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  commit()
                }}
              >
                <ServerMonitorCard server={s} onOpen={() => openServer(s.id, 'monitor')} />
                <MoveToGroup serverId={s.id} serverName={s.name} />
              </div>
            </div>
          ))}
          {slotAt(cards.length)}
          {cards.length === 0 && (
            <div className="mg-empty">{t('monitor.fleet.dragHere')}</div>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * `hidden` is the same contract this component already hands OperationsView,
 * one level up: another destination is showing, so render nothing, but do not
 * unmount.
 *
 * It exists because App.tsx used to mount this tree only while the monitor was
 * the active destination, so leaving for a terminal and coming back tore down
 * every panel in it. Reported as Docker and Kubernetes forgetting the host
 * that had just been read — the container list came back empty and Refresh was
 * the only way to see it again — and it was never only those two: a log tail
 * stops its remote command on unmount, a broadcast holds a live fan-out in
 * component state, and a half-built patch plan is component state as well.
 * Every one of those was being thrown away by a trip to another icon.
 */
export function FleetMonitor({ hidden = false }: { hidden?: boolean }): React.JSX.Element {
  const t = useT()
  const servers = useWorkspaceServers()
  const openServerTab = useApp((s) => s.openServer)
  const setModal = useApp((s) => s.setModal)
  // A disabled module is one more branch, not a new mechanism — the same way
  // the activity bar and viewbar already hide what does not apply.
  const modules = useApp((s) => s.settings.modules)
  const builtinAlertCount = useAlerts((s) => Object.keys(s.active).length)
  // Alert rules a person wrote count on the same badge: the tab says whether
  // anything is firing, not which mechanism noticed.
  const ruleChecks = useAlertChecks((s) => s.checks)
  const activeWs = useApp((s) => s.activeWorkspaceId)
  useEffect(() => watchAlertChecks(), [])
  const alertCount = builtinAlertCount + firingCount(ruleChecks, activeWs)
  // Which view of the Alerts tab is showing. The old Rules tab is the
  // Automations view now; `monitorTab: 'rules'` (a deep link, a saved session,
  // the command palette) still lands on it.
  const [alertsView, setAlertsView] = useState<AlertsView>('now')

  // Sub-navigation, added after looking at the composite rather than at each
  // panel on its own.
  //
  // Every module built today appended a panel to this page. With all of them on
  // that was five stacked forms ABOVE the health summary and the server cards —
  // so the thing the page is named for sat below four tools nobody was using at
  // that moment, and the first screen was a wall of inputs. Each panel was
  // reasonable; the page was not.
  //
  // Panels stay MOUNTED and are hidden rather than unmounted. A running
  // broadcast or an open log tail must survive looking at the overview — and
  // LogTailPanel stops its remote command on unmount, so switching tab would
  // otherwise kill a tail the user is in the middle of reading.
  //
  // `alerts` is a FIXED tab beside Overview rather than a module, and that is a
  // decision rather than an omission. Modules default OFF for every existing
  // install — `backfillModules` guarantees an upgrade is not consent — so an
  // alert inbox registered as one would be invisible to everybody who already
  // has the app, while the status-bar chip went on pointing at this page. A
  // pointer to a tab that is not there is worse than no pointer. Alerting is
  // also not optional weight: the store, the durable log and the sampler are
  // already paid for, and this tab is a table over rows that exist either way.
  const tab = useNav((s) => s.monitorTab)
  const setTab = useNav((s) => s.setMonitorTab)
  const rail = useNav((s) => s.fleetRail)
  const [moreOpen, setMoreOpen] = useState(false)
  const [offOpen, setOffOpen] = useState(false)
  // Dismissal for both popovers, on the app's existing hook — the same one the
  // workspace switcher, the context menu, the command palette and every modal
  // use. It listens on `mousedown` and on Escape.
  //
  // The ref goes on the HOST, which contains the trigger as well as the menu.
  // That is what makes clicking the trigger while it is open still close it:
  // the press is inside, so the outside handler stays quiet and the button's
  // own onClick does the toggle. A ref on the menu alone would have the
  // outside handler close it on the way down and the toggle reopen it on the
  // way up, and the button would look dead.
  const moreHost = useRef<HTMLDivElement>(null)
  const moreBtn = useRef<HTMLButtonElement>(null)
  const offHost = useRef<HTMLDivElement>(null)
  const offBtn = useRef<HTMLButtonElement>(null)
  useClickOutside(moreHost, () => setMoreOpen(false), moreOpen)
  useClickOutside(offHost, () => setOffOpen(false), offOpen)
  // Escape also hands focus back to the trigger, which the hook cannot do for
  // us: it closes on Escape from anywhere, and moving focus when the keystroke
  // came from somewhere else would be a worse bug than leaving it. Here the
  // key arrived inside the popover, so the trigger is where focus belongs.
  const dismissOnEscape =
    (close: () => void, trigger: React.RefObject<HTMLButtonElement | null>) =>
    (e: React.KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      close()
      trigger.current?.focus()
    }
  // Item 43. Held in nav for the same reason the tab is: the failed-unit list
  // that sets it is several components away from the panel that consumes it.
  const logTailJump = useNav((s) => s.logTailJump)
  // Item 43's sibling: a prefilled service step, set from the same failed-unit
  // list and consumed several components away.
  const jobComposerJump = useNav((s) => s.jobComposerJump)

  // Only the READ half. The modules that change servers moved to Operations —
  // see ModuleSurface in src/shared/modules.ts for why, and OperationsView for
  // what they moved into.
  //
  // TWO LISTS, and the difference between them is load-bearing. `enabledRead` is
  // every read module that is on; `tabs` is the subset the STRIP draws. A
  // promoted module (Docker, Kubernetes, CI/CD, local processes) is reached from
  // the activity bar instead, but it is still a `monitorTab` whose panel is
  // mounted in this very tree — see PROMOTED_MODULE_IDS for why it is not a
  // destination of its own. So the guard and the panel mounts below must work
  // off `enabledRead`; only the strip works off `tabs`.
  //
  // Collapsing these back into one list is the mistake to avoid: it would make
  // `activeTab` fall back to Overview the moment somebody pressed Docker on the
  // rail, because Docker is deliberately not in the strip any more.
  //
  // `rules` is the one module that can be in this list while switched OFF. The
  // module toggle hides panels; it does not stop the rule engine, which sweeps
  // in main and reads no module state. Hiding the tab while rules were still
  // firing removed the only list of what is armed and the only control that
  // disarms it — so when anything is armed, the tab stays whatever the switch
  // says. Switching the module off still hides it once nothing is armed, which
  // is the case the switch was for.
  const rulesArmed = useArmedRules()
  const enabledRead = useMemo<ModuleDef[]>(
    () =>
      modulesOnSurface('read').filter(
        (m) => moduleEnabled(modules, m.id) || (m.id === 'rules' && rulesArmed)
      ),
    [modules, rulesArmed]
  )
  const tabs = useMemo<ModuleDef[]>(
    // Rules are the Automations view of the Alerts tab, not a tab of their own:
    // "what happens when something fires" is looked for where things fire.
    () => enabledRead.filter((m) => !isPromotedModule(m.id) && m.id !== 'rules'),
    [enabledRead]
  )
  // The read modules a person has NOT switched on, so the strip can say they
  // exist. Nothing in Monitoring used to: ten of the thirteen read modules ship
  // off, and a user who never opened Settings never learned the product had
  // them.
  //
  // A promoted module that is off stays in HERE on purpose. Its rail icon is
  // hidden while it is off, so this popover is the only thing left that says
  // Docker or CI/CD exist at all — dropping them would make promotion cost a
  // user the ability to discover them.
  const offTabs = useMemo<ModuleDef[]>(
    () =>
      modulesOnSurface('read').filter(
        // Not `rules` while it is armed: it is on screen, so listing it under
        // "switched off and available" would be the strip disagreeing with
        // itself about a tab the reader can see.
        (m) => !moduleEnabled(modules, m.id) && !(m.id === 'rules' && rulesArmed)
      ),
    [modules, rulesArmed]
  )

  // A module switched off while its tab is open would otherwise leave the page
  // blank with no way back. `isOperateModule` is the new half of the same
  // guard: an `operate` id can still reach `monitorTab` through a persisted
  // store written before the split, and its panel is not mounted here any more.
  //
  // `enabledRead` rather than `tabs`, for the reason given above: a promoted tab
  // is legitimately active even though it never appears in the strip.
  const activeTab =
    tab === 'rules'
      ? 'alerts'
      : tab === 'overview' ||
    tab === 'alerts' ||
    (!isOperateModule(tab) && enabledRead.some((t) => t.id === tab))
      ? tab
      : 'overview'
  const automationsOn = moduleEnabled(modules, 'rules') || rulesArmed
  const shownAlertsView: AlertsView = tab === 'rules' ? 'automations' : alertsView
  const purposeKey = PURPOSE[activeTab]
  const show = (id: 'overview' | 'alerts' | ModuleId): React.CSSProperties | undefined =>
    activeTab === id ? undefined : { display: 'none' }

  // One row, hard ceiling, overflow behind `More`.
  //
  // Grouping was the other candidate and it loses. Thirteen read modules do not
  // fall into a small fixed set of groups anyone would agree on — Capacity is
  // as much "storage" as "trends", Change log is as much "audit" as "history" —
  // and a wrong grouping is worse than none, because it makes a person look in
  // the group we chose rather than in the strip. A ceiling makes no claim about
  // what the tabs mean. It only claims that eight is as many as a row holds,
  // which is a fact about the window rather than an opinion about the estate.
  //
  // The ceiling counts Overview and Alerts, because a row does not care which
  // buttons are fixed. That leaves six module slots. The rule that makes an
  // overflow survivable — the selected tab is always in the strip — is in
  // splitTabStrip, where it can be stated without mounting this component.
  //
  // Six is no longer a number the default install has to squeeze past. Eight read
  // modules used to ship on and the strip held six, so two arrived behind `More`
  // on a machine nobody had configured -- and the two were Docker and Kubernetes,
  // which is what made promotion worth doing rather than the ceiling worth
  // raising. With those two on the rail the default set is exactly six, so
  // `stripped.rest` is empty and the overflow control is not rendered at all.
  //
  // `activeTab` may be a promoted id that is not in `tabs`. splitTabStrip handles
  // that as its "selection that is not in the list" case: no promotion, no
  // eviction, and no tab highlighted in the strip -- which is right, because the
  // highlighted destination is on the rail.
  const stripped = useMemo(
    () => splitTabStrip(tabs, activeTab, MAX_STRIP_TABS - 2),
    [tabs, activeTab]
  )

  /**
   * The promoted module currently on screen, or null for Monitoring proper.
   *
   * Looked up from `enabledRead` rather than the registry, so a module switched
   * off cannot produce a header for a panel that is not mounted.
   */
  const promoted = useMemo(
    () =>
      activeTab !== 'overview' && activeTab !== 'alerts' && isPromotedModule(activeTab)
        ? (enabledRead.find((m) => m.id === activeTab) ?? null)
        : null,
    [activeTab, enabledRead]
  )
  const groups = useWorkspaceMonitorGroups()
  const hosts = useFleet((s) => s.hosts)
  // For the overview's KPI band: an unreachable host is a state the band has
  // to be able to show, and only the error map knows about it.
  const errors = useFleet((s) => s.errors)
  const unitPolicy = useUnitPolicy()
  // The estate's own history, for the band's trend. See EstatePoint.
  const estateTrend = useFleet((s) => s.estate)
  const workspaceId = useApp((s) => s.activeWorkspaceId)
  const syncMonitorLayout = useApp((s) => s.syncMonitorLayout)
  const moveMonitorCard = useApp((s) => s.moveMonitorCard)
  const moveMonitorGroup = useApp((s) => s.moveMonitorGroup)
  const addMonitorGroup = useApp((s) => s.addMonitorGroup)

  const [drag, setDrag] = useState<Drag>(null)
  const [dropAt, setDropAt] = useState<DropAt>(null)
  const [groupDrop, setGroupDrop] = useState<number | null>(null)

  // Files newly added servers onto the wall and drops ones that are gone.
  // Keyed on the server set and the workspace, and a no-op when the layout is
  // already right, so it cannot loop with its own state update.
  const serverIds = servers.map((s) => s.id).join(',')
  useEffect(() => {
    syncMonitorLayout()
  }, [serverIds, workspaceId, syncMonitorLayout])

  // Sweep the estate now that somebody is looking at it, so the health panel
  // is not showing whatever the last scheduled sweep found up to a couple of
  // minutes ago. Once per mount: the background interval owns the cadence from
  // here, and re-requesting on every server edit would be a full sweep per
  // keystroke in the rename box.
  useEffect(() => {
    if (!bridgeHas(window.pmfOps?.fleet as Record<string, unknown> | undefined, 'sampleNow')) {
      return
    }
    void window.pmfOps?.fleet?.sampleNow()
  }, [])

  const online = servers.filter((s) => s.status === 'online').length
  const totals = fleetTotals(
    servers.map((s) => s.id),
    hosts
  )
  /**
   * The same summary FleetHealth renders, for the KPI band above it.
   *
   * Computed once here and passed down rather than derived twice: two callers
   * of the same pure function cannot disagree, but they can drift out of sync
   * on WHICH servers they were given, and a band saying "3 failed" above a
   * list showing two is worse than either number alone.
   */
  const overviewHealth = useMemo(
    () => summariseFleetHealth(servers, hosts, errors, unitPolicy),
    [servers, hosts, errors, unitPolicy]
  )

  const commit = (): void => {
    if (drag?.kind === 'card' && dropAt) moveMonitorCard(drag.id, dropAt.groupId, dropAt.index)
    if (drag?.kind === 'group' && groupDrop !== null) moveMonitorGroup(drag.id, groupDrop)
    setDrag(null)
    setDropAt(null)
    setGroupDrop(null)
  }

  // TWO PROMOTED PANELS ARE NOT ABOUT SERVERS AT ALL, and this early return
  // used to swallow both.
  //
  // `addy` is this app's own account on a relay — it takes no `servers` prop
  // and there is no estate host anywhere on it. `processes` is this machine.
  // Neither needs a server to have anything to say, and both are reached from
  // the activity bar rather than the tab strip.
  //
  // So on a FRESH INSTALL, pressing Sync returned "Nothing to monitor — add a
  // server to start streaming live CPU, memory, disk and network metrics".
  // That is the wrong question answered with the wrong remedy, and it is the
  // state every new machine starts in: the one panel that would enrol the
  // machine, pair it with an existing one, or recover it from a phrase, was
  // unreachable until the user added an unrelated server. The rail button was
  // lit and the sidebar header said SYNC & DEVICES above it, so the app
  // disagreed with itself on screen.
  const needsAServer = activeTab !== 'addy' && activeTab !== 'processes'

  // Covers both rails, because both are empty for the same reason and neither
  // has anything useful to show first. The message names the rail so the
  // activity-bar icon the user just pressed is the one being answered.
  if (servers.length === 0 && needsAServer) {
    return (
      <div className="panel-body" style={hidden ? { display: 'none' } : undefined}>
        <EmptyState
          icon={rail === 'operations' ? <Wrench size={26} /> : <Activity size={26} />}
          title={
            rail === 'operations'
              ? t('monitor.fleet.nothingToOperate')
              : t('monitor.fleet.nothingToMonitor')
          }
          message={
            rail === 'operations'
              ? t('monitor.fleet.nothingToOperateBody')
              : t('monitor.fleet.nothingToMonitorBody')
          }
          /* An empty state that only says "this is empty" is a dead end, and
             this one sits behind an activity-bar icon somebody just pressed --
             the first thing many new installs look at. The Connections panel
             already offers both routes in; there is no reason this cannot. */
          action={
            <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
              <button className="btn" onClick={() => setModal('import-ssh')}>
                <Download size={15} /> {t('layout.sidebar.importSsh')}
              </button>
              <button className="btn primary" onClick={() => setModal('add-server')}>
                <Plus size={15} /> {t('monitor.fleet.addServer')}
              </button>
            </div>
          }
        />
      </div>
    )
  }

  const byId = new Map(servers.map((s) => [s.id, s]))

  return (
    <>
    <div className="content" style={hidden || rail === 'operations' ? { display: 'none' } : undefined}>
      {/* Sticky, and this is the single change with the most effect on the page.
          `.content` is the scroll container, so the title and the strip used to
          scroll away — one screen down, nothing on screen said which of the
          tabs you were in, on a page whose whole job is to be several different
          pages. A tab strip you cannot see is a tab strip you cannot use. */}
      <div className="monitor-sticky">
        {/**
         * A promoted module gets its OWN header, and none of Monitoring's.
         *
         * Docker, Kubernetes, CI/CD and local processes were carved out onto
         * the activity bar as destinations in their own right, but their panels
         * are still mounted in this tree — so they kept inheriting the chrome
         * around it: a page called "Monitoring", a subtitle counting servers,
         * a "New group" button that makes a monitor group, and a tab strip
         * whose tabs are somewhere else. Pressing Docker landed you on a page
         * that said it was something else and offered eight ways to leave.
         *
         * Worse than untidy for two of them. "5 of 5 servers online" is not a
         * fact about local processes, which run on THIS machine and say so, and
         * it is not a fact about CI/CD, which talks to Jenkins and GitLab and
         * may have no server in it at all.
         *
         * The panels stay mounted here — see PROMOTED_MODULE_IDS for why they
         * are not routes of their own — so this is a header swap, not a move.
         */}
        {/* Docker and Kubernetes are ONE page, Containers, whose header owns
            the switch between them — see lib/containers.ts. */}
        {promoted && isContainerMode(promoted.id) ? (
          <ContainersHeader mode={promoted.id} />
        ) : promoted ? (
          <div className="content-header">
            {/* THE BLURB WAS A PERMANENT WALL.
                Every module's `detail` is written to be read once, when
                somebody is deciding whether to switch the module on. Rendered
                here as a subtitle it became four fixed lines above the panel
                on every visit for the life of the install — reported as "the
                ci/cd navbar should be sticky instead of the wall of text of
                ci/cd on top", and it also left the sticky nav riding OVER the
                prose rather than replacing it.
                `PanelAbout` is this app's own answer to exactly this, and its
                comment says so: it exists because a blurb that stays open
                covers the first rows of the table. Reused rather than
                reinvented. */}
            <h1 className="ui-page-title">
              <PanelAbout title={t(promoted.labelKey)}>{t(promoted.detailKey)}</PanelAbout>
            </h1>
          </div>
        ) : (
          <>
        <div className="content-header">
          <div>
            <h1 className="ui-page-title">{t('layout.activity.monitor')}</h1>
            {/* "reading only" rather than "live metrics": it is the contract of
                the destination now, not a description of the overview tab. */}
            <div className="sub ui-note">
              {t('monitor.fleet.onlineSummary', { online, total: servers.length })}
            </div>
          </div>
          <span className="spacer" />
          <button
            className="btn ghost"
            title={t('monitor.groups.why')}
            onClick={() => {
              addMonitorGroup(t('monitor.fleet.newGroupName'))
              setTab('overview')
            }}
          >
            <FolderPlus size={14} /> {t('monitor.fleet.newGroup')}
          </button>
        </div>

        {/* Always rendered, where it used to appear only once a module was on.
            Overview and Alerts are both here whatever the module state is, and a
            bar that vanished would take the inbox with it. */}
        <div className="segment monitor-tabs monitor-strip">
          <button
            className={clsx('seg-btn', activeTab === 'overview' && 'active')}
            onClick={() => setTab('overview')}
          >
            {t('monitor.fleet.overview')}
          </button>
          <button
            className={clsx('seg-btn', activeTab === 'alerts' && 'active')}
            onClick={() => setTab('alerts')}
          >
            {t('monitor.fleet.alerts')}
            {/* The count, so the tab says whether it is worth opening. Only when
                there is one: a permanent "0" trains people to stop reading it. */}
            {alertCount > 0 && <span className="chip danger" style={{ marginLeft: 6 }}>{alertCount}</span>}
          </button>
          {stripped.head.map((m) => (
            <button
              key={m.id}
              className={clsx('seg-btn', activeTab === m.id && 'active')}
              onClick={() => setTab(m.id)}
            >
              {t(m.labelKey)}
            </button>
          ))}

          <span className="grow" />

          {stripped.rest.length > 0 && (
            <div
              className="mon-pop-host"
              ref={moreHost}
              onKeyDown={dismissOnEscape(() => setMoreOpen(false), moreBtn)}
            >
              <button
                ref={moreBtn}
                className={clsx('seg-btn', moreOpen && 'active')}
                aria-expanded={moreOpen}
                onClick={() => {
                  setMoreOpen((v) => !v)
                  setOffOpen(false)
                }}
              >
                {t('monitor.fleet.more')} <ChevronDown size={13} />
              </button>
              {moreOpen && (
                <div className="mon-pop">
                  {stripped.rest.map((m) => (
                    <button
                      key={m.id}
                      className="mon-pop-row"
                      onClick={() => {
                        setTab(m.id)
                        setMoreOpen(false)
                      }}
                    >
                      <span className="s-title">{t(m.labelKey)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* The ten capabilities nobody can see.
              Correctly switching every module off on upgrade has a cost, and
              the old line here only paid it when they were ALL off — so a fresh
              install, which has three of the thirteen read modules on,
              advertised nothing, and a person who never opened Settings never
              learned the product had drift comparison. This says so from the
              strip, with each module's own one-line `detail`, and it disappears
              entirely once everything is on. */}
          {offTabs.length > 0 && (
            <div
              className="mon-pop-host"
              ref={offHost}
              onKeyDown={dismissOnEscape(() => setOffOpen(false), offBtn)}
            >
              <button
                ref={offBtn}
                className={clsx('seg-btn', offOpen && 'active')}
                title={t('monitor.fleet.offModulesTitle', { count: offTabs.length })}
                aria-expanded={offOpen}
                onClick={() => {
                  setOffOpen((v) => !v)
                  setMoreOpen(false)
                }}
              >
                <Plus size={14} />
              </button>
              {offOpen && (
                <div className="mon-pop wide">
                  <div className="s-desc" style={{ marginBottom: 6 }}>
                    {t('monitor.fleet.offModulesNote')}
                  </div>
                  {offTabs.map((m) => (
                    <div key={m.id} className="mon-pop-row static">
                      <span className="s-title">{t(m.labelKey)}</span>
                      <span className="s-desc">{t(m.detailKey)}</span>
                    </div>
                  ))}
                  <button
                    className="btn sm primary"
                    style={{ marginTop: 8 }}
                    onClick={() => {
                      setOffOpen(false)
                      openSettings('modules')
                    }}
                  >
                    {t('monitor.fleet.chooseModules')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {purposeKey && <div className="monitor-purpose">{t(purposeKey)}</div>}
          </>
        )}
      </div>

      {/* Mounted always and hidden with the rest, for the reason written at
          `tab` above: the panel reads the durable log on mount, and a tab that
          unmounted would re-read it on every visit while the chip that sent you
          here already knew the answer. */}
      <div style={show('alerts')}>
        <AlertsPanel
          view={shownAlertsView}
          onViewChange={(v) => {
            setAlertsView(v)
            if (tab === 'rules') setTab('alerts')
          }}
          automations={automationsOn ? { moduleOff: !moduleEnabled(modules, 'rules') } : null}
        />
      </div>

      {moduleEnabled(modules, 'fleetSearch') && (
        <div style={show('fleetSearch')}>
          <FleetSearch servers={servers} onOpen={(id) => openServerTab(id, 'monitor')} />
        </div>
      )}
      {moduleEnabled(modules, 'inventory') && (
        <div style={show('inventory')}>
          <InventoryPanel servers={servers} onOpen={(id) => openServerTab(id, 'monitor')} />
        </div>
      )}
      {moduleEnabled(modules, 'access') && (
        <div style={show('access')}>
          <AccessPanel servers={servers} onOpen={(id) => openServerTab(id, 'monitor')} />
        </div>
      )}
      {moduleEnabled(modules, 'capacity') && (
        <div style={show('capacity')}>
          <CapacityPanel servers={servers} />
        </div>
      )}
      {moduleEnabled(modules, 'posture') && (
        <div style={show('posture')}>
          <PosturePanel servers={servers} onOpen={(id) => openServerTab(id, 'monitor')} />
        </div>
      )}
      {moduleEnabled(modules, 'drift') && (
        <div style={show('drift')}>
          <DriftPanel servers={servers} />
        </div>
      )}
      {/* Patch and Broadcast used to be mounted here, between Drift and
          LogTail. They are the two `operate` modules and they now live on the
          Operations rail — same components, mounted by OperationsView at the
          bottom of this file's own render so a live broadcast survives coming
          back here to read a log. */}
      {moduleEnabled(modules, 'httpChecks') && (
        <div style={show('httpChecks')}>
          <HttpMonitorPanel />
        </div>
      )}
      {moduleEnabled(modules, 'netTools') && (
        <div style={show('netTools')}>
          <NetToolsPanel />
        </div>
      )}
      {moduleEnabled(modules, 'logTail') && (
        <div style={show('logTail')}>
          <LogTailPanel servers={servers} jump={logTailJump ?? undefined} />
        </div>
      )}
      {moduleEnabled(modules, 'cron') && (
        <div style={show('cron')}>
          <CronPanel servers={servers} />
        </div>
      )}
      {moduleEnabled(modules, 'services') && (
        <div style={show('services')}>
          <ServicesPanel servers={servers} />
        </div>
      )}
      {moduleEnabled(modules, 'changeLog') && (
        <div style={show('changeLog')}>
          <ChangeLogPanel servers={servers} />
        </div>
      )}
      {/* Roadmap item 1. No `servers` prop, and that is the feature rather than
          an omission: this panel supervises processes on THIS machine and has
          nothing to say about the estate. See the remote refusal at the top of
          src/shared/processes.ts. */}
      {moduleEnabled(modules, 'processes') && (
        <div style={show('processes')}>
          <ProcessesPanel />
        </div>
      )}
      {moduleEnabled(modules, 'docker') && (
        <div style={show('docker')}>
          <DockerPanel
            servers={servers}
            active={!hidden && rail !== 'operations' && activeTab === 'docker'}
          />
        </div>
      )}
      {moduleEnabled(modules, 'kubernetes') && (
        <div style={show('kubernetes')}>
          <KubernetesPanel
            servers={servers}
            active={!hidden && rail !== 'operations' && activeTab === 'kubernetes'}
          />
        </div>
      )}
      {moduleEnabled(modules, 'cicd') && (
        <div style={show('cicd')}>
          {/* The write half is one screen with the read half, and one module
              apart from it. `cicdTrigger` is decided HERE, at the mount point,
              like every other module -- the panel renders what it is told it
              may, and does not read the registry itself. */}
          <CicdPanel
            canTrigger={moduleEnabled(modules, 'cicdTrigger')}
            active={!hidden && rail !== 'operations' && activeTab === 'cicd'}
          />
        </div>
      )}
      {/* No `servers` prop, for the same reason ProcessesPanel has none and a
          stronger one: this panel is about the user's OWN machines and the
          account they share, and there is no estate host anywhere on it. It is
          mounted here because a promoted module is still a `monitorTab` in this
          one tree — see PROMOTED_MODULE_IDS. */}
      {moduleEnabled(modules, 'addy') && (
        <div style={show('addy')}>
          <AddyPanel />
        </div>
      )}

      <div style={show('overview')}>
        {/**
         * Reading order, which is the whole of this change.
         *
         * The overview used to open with per-host failure blocks, then every
         * port open on THIS machine, and only then the estate's numbers — so
         * "is the fleet all right" sat below two screens of detail, and the
         * capacity figures a person reads first were in the middle of the
         * page. Now: the estate in one band, then what needs attention, then
         * the fleet itself, then this machine last.
         */}
        {totals.reporting > 0 && (
          <FleetKpis
            totals={totals}
            health={overviewHealth}
            serverCount={servers.length}
            trend={estateTrend}
          />
        )}

        <FleetHealth servers={servers} />

      <div
        className="monitor-groups"
        // A drag that ends outside any target must not leave the wall stuck in
        // a highlighted state.
        onDragEnd={() => {
          setDrag(null)
          setDropAt(null)
          setGroupDrop(null)
        }}
      >
        {/* Groups are optional, so until there is one the wall is just the
            cards, with one line saying what a group would buy you and how to
            make one. */}
        {!groups.some((g) => !g.system) && servers.length > 1 && (
          <div className="mg-hint">
            <FolderPlus size={14} className="faint" />
            <span className="grow">{t('monitor.groups.hint')}</span>
            <button className="btn sm" onClick={() => addMonitorGroup(t('monitor.fleet.newGroupName'))}>
              {t('monitor.fleet.newGroup')}
            </button>
          </div>
        )}
        {groups.map((g, i) => (
          <GroupSection
            bare={g.system === true && !groups.some((x) => !x.system)}
            key={g.id}
            group={g}
            index={i}
            cards={g.serverIds.map((id) => byId.get(id)).filter((s): s is Server => !!s)}
            drag={drag}
            dropAt={dropAt}
            groupDrop={groupDrop}
            setDrag={setDrag}
            setDropAt={setDropAt}
            setGroupDrop={setGroupDrop}
            commit={commit}
          />
        ))}
        </div>

        {/**
         * This machine is NOT here any more.
         *
         * It sat at the bottom of a screen about the estate, carrying the one
         * thing about the local box that could be collected off Linux — its
         * network and its listening sockets — and nothing else. Half a monitor
         * in the wrong place: an overview of the fleet is not where somebody
         * looks for their own laptop's ports, and the card could not grow into
         * a monitor because the metrics behind one did not exist off Linux.
         *
         * They do now, so this machine has the same Monitor tab a server has,
         * on the local terminal where the rest of this machine already lives.
         * See LocalTab's `view` and shared/localMetricsDarwin.ts.
         */}
      </div>
    </div>

    {/* The other rail, a sibling rather than a route.
        Monitoring and Operations are two destinations with two icons, and this
        component mounts both because the alternative is App.tsx unmounting one
        to show the other. LogTailPanel stops its remote command on unmount and
        BroadcastPanel holds a live fan-out in component state; a split that
        unmounted would mean crossing rails killed a tail or stranded a run.
        Hidden, never unmounted, is the same property the tab strip above has
        always had \u2014 the split just widened what it covers. */}
    <OperationsView
      servers={servers}
      modules={modules}
      hidden={hidden || rail !== 'operations'}
      jobJump={jobComposerJump ?? undefined}
    />
    </>
  )
}
