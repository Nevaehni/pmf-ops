import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, TriangleAlert, X } from 'lucide-react'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'
import { useApp } from '../../store/app'
import { useClickOutside } from '../../hooks/useClickOutside'
import type { MessageKey } from '../../../../shared/i18n'
import {
  moduleEnabled,
  modulesOnSurface,
  type ModuleDef,
  type ModuleState,
  type OperateModuleId
} from '../../../../shared/modules'
import { openSettings, useNav } from '../../store/nav'
import type { JobComposerJump } from '../../store/nav'
import { BroadcastPanel } from '../monitor/BroadcastPanel'
import { PatchPanel } from '../monitor/PatchPanel'
import { JobsPanel } from '../monitor/JobsPanel'
import { KeyRevokePanel } from './KeyRevokePanel'
import { CronEditPanel } from './CronEditPanel'
import { UnitInstallPanel } from './UnitInstallPanel'
// import { CicdTriggerPanel } from '../cicd/CicdTriggerPanel' — phase 2, with
// the module entry and the card below.
import type { Server } from '../../types'

// Operations — the half of the fleet destination that CHANGES servers.
//
// The split this component exists for is written up on `ModuleSurface` in
// src/shared/modules.ts. The short version: Monitoring had fifteen module tabs
// and put a teal primary button in the same top-right slot on every one of
// them. On thirteen it meant "read that again". On two it meant "install 70
// packages and reboot" and "run this shell command on every selected host".
// Nothing was mislabelled — the labels were fine — but a slot a person clicks
// without reading thirteen times a day is a slot they will click without
// reading the fourteenth time too. The fix is not a redder button. It is that
// the two live somewhere else, with a different icon, a different header and a
// different shape, so arriving here is itself the signal.
//
// Three things this page does differently from Monitoring, all deliberate:
//
//  1. A standing banner rather than a title. Monitoring's `.content-header` is
//     an `h1` and a stat line. This is a statement about what the whole rail
//     does, and it does not scroll away.
//  2. Tabs that carry their consequence. There are three of them, so there is
//     room to say what each one will do to a host. Monitoring's strip cannot
//     afford that at fourteen tabs; this one can afford it at three, and the
//     asymmetry is the point rather than an inconsistency.
//  3. Execute controls at the FOOT of the card (`.op-actionbar`), never
//     top-right. See the comments at those two sites in BroadcastPanel and
//     PatchPanel.
//
// It renders the SAME panel components Monitoring used to mount. Duplicating
// them would have meant two BroadcastPanels drifting apart, and the panels were
// never the problem — where they were mounted was.

/** What each operate tab will do, said in the tab itself. */
const CONSEQUENCE: Record<OperateModuleId, MessageKey> = {
  broadcast: 'operations.consequence.broadcast',
  patch: 'operations.consequence.patch',
  jobs: 'operations.consequence.jobs',
  keyRevoke: 'operations.consequence.keyRevoke',
  // Listed because TypeScript enforces this map against `OperateModuleId`, and
  // stated in the same consequence-first voice as its neighbours -- but this one
  // has no tab HERE. Its controls render inside the CI/CD panel on the
  // Monitoring rail, beside the runs they act on, because a build is started
  // from the pipeline you are looking at rather than from a separate screen that
  // makes you find it again. The module is still its own grant; only the
  // location is shared.
  cicdTrigger: 'operations.consequence.cicdTrigger'
}

/** Short names for the tabs; the module's full name leads the tooltip. */
const TAB_LABEL: Record<Exclude<OperateModuleId, 'cicdTrigger'>, MessageKey> = {
  broadcast: 'operations.tab.broadcast',
  patch: 'operations.tab.patch',
  jobs: 'operations.tab.jobs',
  keyRevoke: 'operations.tab.keyRevoke'
}

/**
 * The sub-tabs of Jobs, and the reason there is such a thing at all.
 *
 * Three writes used to sit on the Monitoring rail, bolted onto panels whose
 * whole job is reading: revoking a key from the key table, editing a crontab
 * from the schedule list, installing a `systemd --user` unit from the service
 * list. All three had to leave a destination whose contract is that nothing in
 * it writes. Where they LANDED was decided per case rather than by rule:
 *
 *  - Revoking a key became a module of its own. Nothing on this rail has a
 *    sentence it fits under, and filing it under Broadcast because it fans out
 *    would classify it by mechanism where every tab here is named by
 *    consequence.
 *  - The other two landed here, because Jobs' subject already covers them.
 *    "Make this server run something" is the same sentence three times over:
 *    once now (a job), every day at three (a crontab), and continuously with a
 *    restart policy (a unit). `serviceStep.ts` is already a Jobs file and it
 *    starts, stops and enables units; installing one is the missing first verb,
 *    not a new subject.
 *
 * Sub-tabs rather than three more top-level tabs, because the property this
 * rail is built on is that the dangerous side of the app stays small enough to
 * hold in your head. Six top-level tabs where there were three would have
 * spent that to save one click. Each sub-tab still states its own consequence:
 * the parent tab's line is an umbrella, and an umbrella is not a warning.
 */
type JobsSubTab = 'compose' | 'schedule' | 'install'

const JOBS_SUBTABS: { id: JobsSubTab; labelKey: MessageKey; consequenceKey: MessageKey }[] = [
  {
    id: 'compose',
    labelKey: 'operations.jobs.compose.label',
    consequenceKey: 'operations.jobs.compose.consequence'
  },
  {
    id: 'schedule',
    labelKey: 'operations.jobs.schedule.label',
    consequenceKey: 'operations.jobs.schedule.consequence'
  },
  {
    id: 'install',
    labelKey: 'operations.jobs.install.label',
    consequenceKey: 'operations.jobs.install.consequence'
  }
]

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
  const tab = useNav((s) => s.operationsTab)
  const setTab = useNav((s) => s.setOperationsTab)
  const jump = useNav((s) => s.operationsJump)
  // Local rather than in nav, unlike `operationsTab` beside it. `OperationsTab`
  // is a union of MODULE ids so a nav pointer cannot name a tab its rail lacks;
  // a sub-tab is not a module and putting one in that union would break exactly
  // that property. Nothing is lost: this component never unmounts (see
  // `hidden`), so the sub-tab a person left survives crossing rails, and a
  // pointer from elsewhere gets here by naming a jump kind below.
  const [jobsSub, setJobsSub] = useState<JobsSubTab>('compose')
  const [honoured, setHonoured] = useState(0)

  // A jump into a sub-tab. The panels honour the jump's payload themselves —
  // this only makes the one being filled in the one on screen, which is the
  // half a panel cannot do for itself.
  useEffect(() => {
    if (!jump || jump.nonce === honoured) return
    if (jump.kind === 'cron-edit') setJobsSub('schedule')
    else if (jump.kind === 'unit-install') setJobsSub('install')
    else return
    setHonoured(jump.nonce)
  }, [jump, honoured])

  const enabled = useMemo<ModuleDef[]>(
    () => modulesOnSurface('operate').filter((m) => moduleEnabled(modules, m.id)),
    [modules]
  )
  const off = useMemo<ModuleDef[]>(
    () => modulesOnSurface('operate').filter((m) => !moduleEnabled(modules, m.id)),
    [modules]
  )
  // Start a build has no tab here: its controls render in the CI/CD panel on
  // the Monitoring rail, beside the runs they act on (see CONSEQUENCE). It is
  // still listed among the modules that are off, because turning it on is
  // done from here as well.
  const tabs = enabled.filter((m) => m.id !== 'cicdTrigger')

  // A module switched off while its tab is open would otherwise leave the rail
  // blank with no way back, the same guard FleetMonitor applies to its own.
  const activeTab = tabs.some((m) => m.id === tab) ? tab : (tabs[0]?.id ?? null)

  // The tab somebody ASKED for, when it is not the one they got: a pointer from
  // a Monitoring panel can name a module that is switched off, and landing on
  // another tab without a word would be the "pointer that opens the wrong
  // place". Only for a request made while the app is open: the tab remembered
  // from the default is not a request, and naming it greeted every visit with
  // a note about a module nobody asked for.
  const [asked, setAsked] = useState<ModuleDef | null>(null)
  const lastTab = useRef(tab)
  useEffect(() => {
    if (lastTab.current === tab) return
    lastTab.current = tab
    setAsked(off.find((m) => m.id === tab) ?? null)
  }, [tab, off])

  const turnOn = (id: OperateModuleId): void => {
    const app = useApp.getState()
    app.setSettings({ modules: { ...app.settings.modules, [id]: true } })
    if (id !== 'cicdTrigger') setTab(id)
    setAsked(null)
  }

  const [offOpen, setOffOpen] = useState(false)
  const offHost = useRef<HTMLDivElement>(null)
  const offBtn = useRef<HTMLButtonElement>(null)
  useClickOutside(offHost, () => setOffOpen(false), offOpen)

  const show = (id: OperateModuleId): React.CSSProperties | undefined =>
    activeTab === id ? undefined : { display: 'none' }

  const offRow = (m: ModuleDef): React.JSX.Element => (
    <div key={m.id} className="mon-pop-row static ops-off-row">
      <span className="grow">
        <span className="s-title">{t(m.labelKey)}</span>
        <span className="s-desc">{t(CONSEQUENCE[m.id as OperateModuleId])}</span>
      </span>
      <button className="btn sm" title={t(m.detailKey)} onClick={() => turnOn(m.id as OperateModuleId)}>
        {t('operations.turnOn')}
      </button>
    </div>
  )

  return (
    <div className="content ops-content" style={hidden ? { display: 'none' } : undefined}>
      {/* Sticky for the same reason Monitoring's strip is: one screen into a
          patch plan or a fan-out result table, nothing else on screen says
          which rail you are on, and this rail is the one where that matters.
          The same header and strip as Monitoring, so the two halves read as one
          app; the warning chip is what says this half changes servers. */}
      <div className="ops-sticky">
        <div className="content-header">
          <div>
            <h1 className="ui-page-title">
              {t('layout.activity.operations')}
              <span className="chip warn ops-chip" title={t('operations.banner.sub')}>
                <TriangleAlert size={11} /> {t('operations.chip')}
              </span>
            </h1>
          </div>
        </div>

        {tabs.length > 0 && (
          <div className="segment monitor-tabs monitor-strip">
            {tabs.map((m) => {
              const id = m.id as OperateModuleId
              return (
                <button
                  key={m.id}
                  className={clsx('seg-btn', activeTab === m.id && 'active')}
                  title={`${t(m.labelKey)}: ${t(CONSEQUENCE[id])}`}
                  onClick={() => setTab(id)}
                >
                  {id === 'cicdTrigger' ? t(m.labelKey) : t(TAB_LABEL[id])}
                </button>
              )
            })}
            <span className="grow" />
            {off.length > 0 && (
              <div
                className="mon-pop-host"
                ref={offHost}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  setOffOpen(false)
                  offBtn.current?.focus()
                }}
              >
                <button
                  ref={offBtn}
                  className={clsx('seg-btn', offOpen && 'active')}
                  title={t('operations.offModulesTitle', { count: off.length })}
                  aria-expanded={offOpen}
                  onClick={() => setOffOpen((v) => !v)}
                >
                  <Plus size={14} />
                </button>
                {offOpen && (
                  <div className="mon-pop wide">
                    {off.map(offRow)}
                    <button
                      className="btn sm ghost"
                      style={{ marginTop: 'var(--sp-2)' }}
                      onClick={() => {
                        setOffOpen(false)
                        openSettings('modules')
                      }}
                    >
                      {t('operations.chooseModules')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {asked && (
        <div className="panel-note is-unknown ops-asked" data-testid="ops-tab-off">
          <span className="grow">
            <Trans i18nKey="operations.tabOff" values={{ name: t(asked.labelKey) }} components={{ b: <b /> }} />
          </span>
          <button className="btn sm" title={t(asked.detailKey)} onClick={() => turnOn(asked.id as OperateModuleId)}>
            {t('operations.turnOn')}
          </button>
          <button className="icon-btn" aria-label={t('common.close')} onClick={() => setAsked(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {tabs.length === 0 && (
        // Not an apology for an empty page, a list of what the rail can do.
        // EVERY operate module ships off (`backfillModules`: an upgrade is not
        // consent), so for most installs this IS the Operations page, and it
        // has to be able to explain itself and offer the switch in place.
        <div className="ops-empty">
          <h3 className="ops-empty-title">{t('operations.empty.title')}</h3>
          <div className="s-desc">{t('operations.empty.sub')}</div>
          <div className="ops-empty-list">{off.map(offRow)}</div>
        </div>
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
      {/* Jobs composes multi-step work and runs it across servers in waves, so
          it belongs on this side of the line rather than in a destination whose
          contract is that nothing in it writes. `openServiceJob` routes here
          directly for the same reason.

          Three panels behind one tab — see JOBS_SUBTABS. All three are mounted
          whenever the module is on and hidden when another sub-tab is showing,
          the same rule the tabs above follow and for the same reason: JobsPanel
          holds a run in component state, and a sub-tab strip that unmounted
          would throw one away every time somebody glanced at a crontab. */}
      {moduleEnabled(modules, 'jobs') && (
        <div className="ops-card" style={show('jobs')}>
          <div className="segment ops-subrail" role="tablist">
            {JOBS_SUBTABS.map((s) => (
              <button
                key={s.id}
                role="tab"
                aria-selected={jobsSub === s.id}
                className={clsx('seg-btn', jobsSub === s.id && 'active')}
                data-testid={`jobs-sub-${s.id}`}
                title={t(s.consequenceKey)}
                onClick={() => setJobsSub(s.id)}
              >
                {t(s.labelKey)}
              </button>
            ))}
          </div>
          <div style={jobsSub === 'compose' ? undefined : { display: 'none' }}>
            <JobsPanel servers={servers} jump={jobJump} />
          </div>
          <div style={jobsSub === 'schedule' ? undefined : { display: 'none' }}>
            <CronEditPanel servers={servers} />
          </div>
          <div style={jobsSub === 'install' ? undefined : { display: 'none' }}>
            <UnitInstallPanel servers={servers} />
          </div>
        </div>
      )}
      {/* Revoking a key is its own module rather than a sub-tab, for the reason
          written at CONSEQUENCE: it is the only write on this rail whose
          consequence is that somebody LOSES access, and it runs through neither
          the job engine nor the broadcast runner. */}
      {moduleEnabled(modules, 'keyRevoke') && (
        <div className="ops-card" style={show('keyRevoke')}>
          <KeyRevokePanel servers={servers} />
        </div>
      )}
      {/* The CI/CD trigger card is phase 2. `CicdTriggerPanel` is built and
          tested; it is not mounted because `cicdTrigger` is not a registered
          module yet, and `moduleEnabled` would not typecheck against an id the
          registry does not have. Restoring it is this block and the MODULES
          entry it names. */}

    </div>
  )
}
