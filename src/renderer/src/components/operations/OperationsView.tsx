import { useMemo } from 'react'
import { CalendarClock, KeyRound, ListChecks, PackageCheck, Rocket, ServerCog, SquareTerminal, TriangleAlert, X } from 'lucide-react'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'
import { useApp } from '../../store/app'
import type { MessageKey } from '../../../../shared/i18n'
import { MODULES, moduleEnabled, type ModuleState, type OperateModuleId } from '../../../../shared/modules'
import { openMonitor, useNav } from '../../store/nav'
import type { JobComposerJump } from '../../store/nav'
import {
  moduleForOperationsTab,
  operationsTabsShown,
  resolveOperationsTab,
  type OperationsTab,
  type OperationsTaskTab
} from '../../lib/operationsTabs'
import { BroadcastPanel } from '../monitor/BroadcastPanel'
import { PatchPanel } from '../monitor/PatchPanel'
import { JobsPanel } from '../monitor/JobsPanel'
import { KeyRevokePanel } from './KeyRevokePanel'
import { CronEditPanel } from './CronEditPanel'
import { UnitInstallPanel } from './UnitInstallPanel'
import type { Server } from '../../types'
import { Switch } from '../common/Switch'
import './operations.css'

// Operations: the half of the fleet destination that CHANGES servers.
//
// Why it is a destination of its own is written on `ModuleSurface` in
// src/shared/modules.ts: Monitoring only reads, and everything here writes.
//
// What this page has to do on first sight is say what it is for. It opens on
// an Overview that lists every operation as a card: what it is for, an example
// of when you would use it, what it changes, and its switch. Turning one on
// gives it a tab; turning it off is on the same card, on the same page. The
// tabs are named by task ("Schedules", not "Jobs › Change a schedule"), so the
// thing a person came to do is visible in the strip.
//
// Execute controls stay at the FOOT of each panel (`.op-actionbar`), never in
// the top-right slot where Monitoring puts "Check now".

/** What each tab does to a server, as its tooltip. */
const TAB_TIP: Record<OperationsTaskTab, MessageKey> = {
  broadcast: 'operations.consequence.broadcast',
  patch: 'operations.consequence.patch',
  jobs: 'operations.consequence.runJob',
  schedule: 'operations.consequence.schedule',
  install: 'operations.consequence.install',
  keyRevoke: 'operations.consequence.keyRevoke'
}

const TAB_LABEL: Record<OperationsTab, MessageKey> = {
  overview: 'operations.tab.overview',
  broadcast: 'operations.tab.broadcast',
  patch: 'operations.tab.patch',
  jobs: 'operations.tab.jobs',
  schedule: 'operations.tab.schedule',
  install: 'operations.tab.install',
  keyRevoke: 'operations.tab.keyRevoke'
}

/** One card per operate module, in the order a person reaches for them. */
interface OpCard {
  id: OperateModuleId
  icon: React.ReactNode
  purposeKey: MessageKey
  exampleKey: MessageKey
  consequenceKey: MessageKey
  /** The tabs this module turns on, each as an Open button. */
  opens: { tab: OperationsTaskTab; labelKey: MessageKey; icon: React.ReactNode }[]
}

const CARDS: OpCard[] = [
  {
    id: 'broadcast',
    icon: <SquareTerminal size={16} />,
    purposeKey: 'operations.purpose.broadcast',
    exampleKey: 'operations.example.broadcast',
    consequenceKey: 'operations.consequence.broadcast',
    opens: [{ tab: 'broadcast', labelKey: 'operations.open.broadcast', icon: <SquareTerminal size={13} /> }]
  },
  {
    id: 'patch',
    icon: <PackageCheck size={16} />,
    purposeKey: 'operations.purpose.patch',
    exampleKey: 'operations.example.patch',
    consequenceKey: 'operations.consequence.patch',
    opens: [{ tab: 'patch', labelKey: 'operations.open.patch', icon: <PackageCheck size={13} /> }]
  },
  {
    id: 'jobs',
    icon: <ListChecks size={16} />,
    purposeKey: 'operations.purpose.jobs',
    exampleKey: 'operations.example.jobs',
    consequenceKey: 'operations.consequence.jobs',
    opens: [
      { tab: 'jobs', labelKey: 'operations.open.jobs', icon: <ListChecks size={13} /> },
      { tab: 'schedule', labelKey: 'operations.open.schedule', icon: <CalendarClock size={13} /> },
      { tab: 'install', labelKey: 'operations.open.install', icon: <ServerCog size={13} /> }
    ]
  },
  {
    id: 'keyRevoke',
    icon: <KeyRound size={16} />,
    purposeKey: 'operations.purpose.keyRevoke',
    exampleKey: 'operations.example.keyRevoke',
    consequenceKey: 'operations.consequence.keyRevoke',
    opens: [{ tab: 'keyRevoke', labelKey: 'operations.open.keyRevoke', icon: <KeyRound size={13} /> }]
  },
  {
    // No tab: its buttons render on the CI/CD page, beside the runs they act
    // on. The card is where it is switched on and off.
    id: 'cicdTrigger',
    icon: <Rocket size={16} />,
    purposeKey: 'operations.purpose.cicdTrigger',
    exampleKey: 'operations.example.cicdTrigger',
    consequenceKey: 'operations.consequence.cicdTrigger',
    opens: []
  }
]

const labelKeyOf = (id: OperateModuleId): MessageKey => MODULES.find((m) => m.id === id)!.labelKey

function setModule(id: OperateModuleId | 'cicd', on: boolean): void {
  const app = useApp.getState()
  app.setSettings({ modules: { ...app.settings.modules, [id]: on } })
}

export function OperationsView({
  servers,
  modules,
  hidden,
  jobJump
}: {
  servers: Server[]
  modules: ModuleState | undefined
  /** A prefilled service step, set by openServiceJob and consumed by JobsPanel. */
  jobJump?: JobComposerJump
  /**
   * Hidden rather than unmounted, and this prop is the whole reason the rail
   * lives inside FleetMonitor. BroadcastPanel holds a live run in component
   * state and its Stop button is the only way to cancel one; unmounting this
   * subtree to go and look at a log tail would strand a fan-out mid-flight.
   */
  hidden: boolean
}): React.JSX.Element {
  const t = useT()
  const requested = useNav((s) => s.operationsTab)
  const setTab = useNav((s) => s.setOperationsTab)

  const tabs = useMemo(() => operationsTabsShown(modules), [modules])
  const activeTab = resolveOperationsTab(requested, modules)
  // A pointer from elsewhere (the key table, the schedule list, the palette)
  // can ask for a tab whose module is off. It lands on the Overview, and this
  // says which one it asked for, with the switch beside it, rather than leaving
  // the reader to wonder why they are not where the button said.
  const askedModule = activeTab !== requested ? moduleForOperationsTab(requested) : null

  const show = (tab: OperationsTab): React.CSSProperties | undefined =>
    activeTab === tab ? undefined : { display: 'none' }

  return (
    <div className="content ops-content" style={hidden ? { display: 'none' } : undefined}>
      {/* Sticky, as Monitoring's header is: one screen into a patch plan,
          nothing else on screen says which rail you are on, and this is the
          rail where that matters. */}
      <div className="ops-sticky">
        <div className="content-header">
          <div className="ops-head">
            <h1 className="ui-page-title">
              {t('layout.activity.operations')}
              <span className="chip warn ops-chip" title={t('operations.banner.sub')}>
                <TriangleAlert size={11} /> {t('operations.chip')}
              </span>
            </h1>
            <div className="sub">{t('operations.sub')}</div>
          </div>
        </div>

        <div className="segment monitor-tabs monitor-strip" role="tablist" aria-label={t('layout.activity.operations')}>
          {tabs.map((id) => (
            <button
              key={id}
              role="tab"
              aria-selected={activeTab === id}
              data-testid={`ops-tab-${id}`}
              className={clsx('seg-btn', activeTab === id && 'active')}
              title={id === 'overview' ? undefined : t(TAB_TIP[id])}
              onClick={() => setTab(id)}
            >
              {t(TAB_LABEL[id])}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'overview' && (
        <section className="ops-overview" aria-labelledby="ops-overview-title">
          {askedModule && (
            <div className="panel-note is-unknown ops-asked" data-testid="ops-tab-off">
              <span className="grow">
                <Trans
                  i18nKey="operations.tabOff"
                  values={{ name: t(labelKeyOf(askedModule)) }}
                  components={{ b: <b /> }}
                />
              </span>
              <button className="btn sm" onClick={() => setModule(askedModule, true)}>
                {t('operations.turnOn')}
              </button>
              <button className="icon-btn" aria-label={t('common.close')} onClick={() => setTab('overview')}>
                <X size={14} />
              </button>
            </div>
          )}
          <div className="ops-overview-head">
            <h2 className="ui-section-title" id="ops-overview-title">
              {t('operations.overview.title')}
            </h2>
            <p className="ops-overview-sub">{t('operations.overview.sub')}</p>
          </div>
          <div className="ops-grid">
            {CARDS.map((c) => (
              <OperationCard
                key={c.id}
                card={c}
                on={moduleEnabled(modules, c.id)}
                cicdOn={moduleEnabled(modules, 'cicd')}
                highlighted={askedModule === c.id}
                onOpen={setTab}
              />
            ))}
          </div>
        </section>
      )}

      {/* Mounted whenever the module is on, hidden when another tab is showing.
          Never conditional on `activeTab` — see the `hidden` prop above. */}
      {moduleEnabled(modules, 'broadcast') && (
        <div className="ops-card" style={show('broadcast')}>
          <BroadcastPanel servers={servers} />
        </div>
      )}
      {moduleEnabled(modules, 'patch') && (
        <div className="ops-card" style={show('patch')}>
          <PatchPanel servers={servers} />
        </div>
      )}
      {/* Three tabs, one module. All three are mounted whenever it is on, for
          the same reason as the rest: JobsPanel holds a run in component
          state, and switching to Schedules must not throw it away. */}
      {moduleEnabled(modules, 'jobs') && (
        <>
          <div className="ops-card" style={show('jobs')}>
            <JobsPanel servers={servers} jump={jobJump} />
          </div>
          <div className="ops-card" style={show('schedule')}>
            <CronEditPanel servers={servers} />
          </div>
          <div className="ops-card" style={show('install')}>
            <UnitInstallPanel servers={servers} />
          </div>
        </>
      )}
      {moduleEnabled(modules, 'keyRevoke') && (
        <div className="ops-card" style={show('keyRevoke')}>
          <KeyRevokePanel servers={servers} />
        </div>
      )}
    </div>
  )
}

function OperationCard({
  card,
  on,
  cicdOn,
  highlighted,
  onOpen
}: {
  card: OpCard
  on: boolean
  cicdOn: boolean
  highlighted: boolean
  onOpen: (tab: OperationsTab) => void
}): React.JSX.Element {
  const t = useT()
  const title = t(labelKeyOf(card.id))
  return (
    <article
      className={clsx('ops-op', on && 'is-on', highlighted && 'is-asked')}
      data-testid={`ops-op-${card.id}`}
      aria-label={title}
    >
      <header className="ops-op-head">
        <span className="ops-op-icon">{card.icon}</span>
        <h3 className="ops-op-title">{title}</h3>
        {/* The state and its switch, in one place, both ways. */}
        <span className={clsx('chip', on && 'ok')} data-testid={`ops-op-state-${card.id}`}>
          {on ? t('operations.status.on') : t('operations.status.off')}
        </span>
        <Switch
          checked={on}
          label={t(on ? 'operations.switchOff' : 'operations.switchOn', { name: title })}
          onChange={(next) => setModule(card.id, next)}
        />
      </header>
      <p className="ops-op-purpose">{t(card.purposeKey)}</p>
      <p className="ops-op-example">{t(card.exampleKey)}</p>
      <p className="ops-op-consequence">
        <TriangleAlert size={12} /> {t(card.consequenceKey)}
      </p>
      <footer className="ops-op-actions">
        {on &&
          card.opens.map((o) => (
            <button key={o.tab} className="btn sm" onClick={() => onOpen(o.tab)}>
              {o.icon} {t(o.labelKey)}
            </button>
          ))}
        {on && card.id === 'cicdTrigger' &&
          (cicdOn ? (
            <button className="btn sm" onClick={() => openMonitor('cicd')}>
              <Rocket size={13} /> {t('operations.open.cicd')}
            </button>
          ) : (
            <>
              <span className="ops-op-hint">{t('operations.cicd.needsCicd')}</span>
              <button className="btn sm" onClick={() => setModule('cicd', true)}>
                {t('operations.cicd.turnOnCicd')}
              </button>
            </>
          ))}
        {!on && (
          <button className="btn sm" data-testid={`ops-on-${card.id}`} onClick={() => setModule(card.id, true)}>
            {t('operations.turnOn')}
          </button>
        )}
      </footer>
    </article>
  )
}
