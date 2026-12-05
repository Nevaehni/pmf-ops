import { useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  HardDrive,
  RotateCw,
  ScrollText,
  Unplug,
  Bot,
  EyeOff,
  Eye
} from 'lucide-react'
import { useApp } from '../../store/app'
import { AskAgentDialog, type AgentBrief } from './AskAgentDialog'
import { ContextMenu } from '../connections/ContextMenu'
import { IGNORE_EVERYWHERE, ignoreKey, parseIgnoreKey } from '../../../../shared/hostHealth'
import { useFleet } from '../../store/fleet'
import { openLogTail, openServiceJob, openSettings } from '../../store/nav'
import { alertLogTarget } from '../../../../shared/alertLogs'
import { checkServiceStep } from '../../../../shared/serviceStep'
import { bytes, clsx, duration } from '../../lib/format'
import type { PortListener } from '../../../../shared/ssh'
// Aliased: the summary type and the component below share a name, and the
// component is the one this module is about.
import type { FleetHealth as FleetSummary, HostRow, UnreachableRow } from './hostHealth'
import {
  coverageLine,
  diskLine,
  failureLine,
  splitListeners,
  summariseFleetHealth,
  unreachableLine
} from './hostHealth'
import type { Server } from '../../types'
import { useT } from '../../lib/i18n'
import { useUnitPolicy, watchUnit, unwatchUnit } from '../../lib/unitPolicy'
import type { Translate } from '../../../../shared/i18n'

// Fleet health.
//
// Reads what the metrics poll already collected, so this opens no connections
// of its own — same arrangement as the capacity totals beside it.
//
// Hosts needing attention get their own region rather than a place at the top
// of one long sorted list. Sorting by health means every row moves whenever
// any host changes state; a labelled region means a host crosses one visible
// boundary and the rows around it stay where they were.

/** Ports, grouped by whether anything off-box can reach them. */
function PortTable({ rows }: { rows: PortListener[] }): React.JSX.Element {
  const t = useT()
  return (
    <table className="mini-table fh-ports-table">
      <thead>
        <tr>
          <th>{t('monitor.fleetHealth.port')}</th>
          <th>{t('monitor.fleetHealth.proto')}</th>
          <th>{t('monitor.fleetHealth.address')}</th>
          <th>{t('monitor.fleetHealth.process')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((l) => (
          <tr key={`${l.proto}-${l.address}-${l.port}`}>
            <td className="mono strong">{l.port}</td>
            <td className="mono">{l.proto}</td>
            <td className="mono">{l.address}</td>
            {/* An em dash rather than "not visible" on every row: the reason is
                said once below the table instead of seventy-five times. */}
            <td className="mono">{l.process ?? <span className="faint">-</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Only ever rendered for a host that has ports to show. */
function HostPorts({
  listeners,
  source
}: {
  listeners: PortListener[]
  source: HostRow['listenerSource']
}): React.JSX.Element {
  const t = useT()
  const groups = useMemo(() => splitListeners(listeners), [listeners])
  const unnamed = !listeners.some((l) => l.process)
  return (
    <div className="fh-ports">
      {groups.exposed.length > 0 && (
        <>
          <div className="fh-group">
            {t('monitor.fleetHealth.reachable')} <span className="faint">{groups.exposed.length}</span>
          </div>
          <PortTable rows={groups.exposed} />
        </>
      )}
      {groups.loopback.length > 0 && (
        <>
          <div className="fh-group">
            {t('monitor.fleetHealth.localOnly')} <span className="faint">{groups.loopback.length}</span>
          </div>
          <PortTable rows={groups.loopback} />
        </>
      )}
      {unnamed && source && (
        // Why the Process column is blank. The probe name belongs in a
        // sentence that explains it, not appended to a count as "(ss)".
        <div className="fh-note">
          {t('monitor.fleetHealth.needsRoot', { source })}
        </div>
      )}
    </div>
  )
}

function servicesMeta(t: Translate, row: HostRow): string {
  // null is not zero: a host without systemd has not told us that nothing
  // failed, it has told us nothing at all.
  return row.running === null
    ? t('monitor.fleetHealth.servicesNotVisible')
    : t('monitor.fleetHealth.running', { count: row.running })
}

function portsLabel(t: Translate, row: HostRow): string {
  if (row.listeners === null) return t('monitor.fleetHealth.portsNotVisible')
  if (row.listeners.length === 0) return t('monitor.fleetHealth.noPorts')
  return t('monitor.fleetHealth.listeningPorts', { count: row.listeners.length })
}

function HostRowView({
  row,
  attention
}: {
  row: HostRow
  attention: boolean
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState<AgentBrief | null>(null)
  const [ignoreMenu, setIgnoreMenu] = useState<{ x: number; y: number; unit: string } | null>(null)
  const [watchMenu, setWatchMenu] = useState<{ x: number; y: number; unit: string } | null>(null)
  const watchingOnly = useUnitPolicy().mode === 'watched'
  const setSettings = useApp((s) => s.setSettings)
  const failed = row.failed ?? []
  const ignore = (key: string): void => {
    const now = useApp.getState().settings.ignoredUnits ?? []
    if (!now.includes(key)) setSettings({ ignoredUnits: [...now, key] })
  }

  // A host with no ports to show gets a statement, not a control. A toggle
  // that opens onto a restatement of its own label is a dead affordance.
  const listeners = row.listeners
  const hasPorts = listeners !== null && listeners.length > 0
  const ports = hasPorts ? (
    <button className="btn sm ghost fh-ports-toggle" onClick={() => setOpen(!open)}>
      {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {portsLabel(t, row)}
    </button>
  ) : (
    <span className="fh-meta">{portsLabel(t, row)}</span>
  )

  return (
    <div className={clsx('list-row', 'fh-row', attention && 'attention')}>
      <div className="row fh-line">
        <span className={clsx('status-dot', row.status)} />
        <b className="fh-name">{row.name}</b>
        <span className="spacer" />
        {attention ? (
          <>
            {failed.length > 0 && (
              <span className="chip danger">
                <CircleAlert size={11} /> {t('monitor.fleetHealth.failedCount', { count: failed.length })}
              </span>
            )}
            {row.diskCritical && (
              <span className="chip warn">
                <HardDrive size={11} /> {t('monitor.fleetHealth.diskPct', { pct: row.diskPct?.toFixed(0) ?? '' })}
              </span>
            )}
          </>
        ) : (
          <>
            <span className="fh-meta">{servicesMeta(t, row)}</span>
            {ports}
          </>
        )}
      </div>

      {attention && failed.length > 0 && (
        <ul className="fh-units">
          {failed.map((u) => (
            <li key={u.name}>
              <b>{u.name}</b>
              {/* Its own element so it can take the remaining width and
                  ellipsise. As a bare text node it wrapped, and five failed
                  services became a screenful. */}
              <span className="fh-unit-desc">{u.description ?? ''}</span>
              {/* Item 43. LogTailPanel has taken a `jump` prop since it
                  shipped and its own comment names this list as the caller it
                  was for -- "the failed-unit list is the one that matters".
                  Nothing ever passed it, so the shortest path from "nginx
                  failed" to "why" was to read the unit name, change tab, pick
                  the server again and type the name back in. */}
              <button
                className="btn ghost sm"
                title={t('monitor.fleetHealth.tailTitle', { unit: u.name, server: row.name })}
                onClick={() => {
                  // Item 43 landed the jump; this gives it a filter. It used to
                  // tail the unit's WHOLE history at every priority, which for
                  // a busy unit is the reason nobody reads it. `alertLogTarget`
                  // is the one place that decides what a failed unit's log
                  // should be -- err and worse -- and it omits a time window
                  // here on purpose, because `systemctl list-units` reports no
                  // failure time and "the last fifteen minutes" would hide the
                  // reason for anything that failed this morning.
                  const t = alertLogTarget({ kind: 'unit-failed', since: null, units: [u.name] })
                  if (!t.ok) return
                  openLogTail(row.id, t.source.target, 'unit', {
                    priority: t.source.priority,
                    since: t.source.since
                  })
                }}
              >
                <ScrollText size={11} /> {t('monitor.fleetHealth.logs')}
              </button>
              {/* The other half of the same moment. `serviceStep` already had
                  restart, checked and with its protected units; it was reachable
                  only by going to Jobs and retyping the unit name you are
                  looking at.

                  The button is ABSENT, not disabled, where the check refuses:
                  sshd is refused at any strength of confirmation, and a button
                  that always says no teaches people that refusals are noise. */}
              {checkServiceStep('restart', u.name).ok && (
                <button
                  className="btn ghost sm"
                  title={t('monitor.fleetHealth.restartTitle', { unit: u.name, server: row.name })}
                  onClick={() => openServiceJob(row.id, 'restart', u.name)}
                >
                  <RotateCw size={11} /> {t('monitor.fleetHealth.restart')}
                </button>
              )}
              <button
                className="btn ghost sm"
                title={t('monitor.askAgent.buttonTitle')}
                onClick={() =>
                  setAsking({ serverId: row.id, summary: t('monitor.askAgent.failedUnit', { unit: u.name }), units: [u.name] })
                }
              >
                <Bot size={11} /> {t('monitor.askAgent.button')}
              </button>
              <button
                className="btn ghost sm"
                title={t('monitor.fleetHealth.ignoreTitle', { unit: u.name })}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setIgnoreMenu({ x: r.left, y: r.bottom + 2, unit: u.name })
                }}
              >
                <EyeOff size={11} /> {t('monitor.fleetHealth.ignore')}
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Failed, and nobody has said they care. Listed so nothing is hidden,
          in the muted voice of a fact rather than the red of a problem: on a
          server just added this is a stale logrotate run or an apache2 nobody
          uses, and it neither counts nor alerts until it is watched. */}
      {row.unwatched.length > 0 && (
        <div className="fh-unwatched">
          <span className="fh-meta">{t('monitor.fleetHealth.unwatched', { count: row.unwatched.length })}</span>
          {row.unwatched.map((u) => (
            <button
              key={u.name}
              className="btn ghost sm"
              title={t('monitor.fleetHealth.watchTitle', { unit: u.name })}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                setWatchMenu({ x: r.left, y: r.bottom + 2, unit: u.name })
              }}
            >
              <Eye size={11} /> {u.name}
            </button>
          ))}
        </div>
      )}

      {attention && row.diskCritical && (
        // The chip on the line above already carries the percentage; repeating
        // it here would spend a line saying nothing new.
        <div className="fh-pressure">
          {t('monitor.fleetHealth.diskPressure', {
            used: bytes(row.diskUsed),
            total: bytes(row.diskTotal)
          })}{' '}
          <button
            className="btn ghost sm"
            title={t('monitor.askAgent.buttonTitle')}
            onClick={() =>
              setAsking({ serverId: row.id, summary: t('monitor.askAgent.diskFull', { pct: row.diskPct?.toFixed(0) ?? '' }) })
            }
          >
            <Bot size={11} /> {t('monitor.askAgent.button')}
          </button>
        </div>
      )}

      {attention && (
        <div className="row fh-line">
          <span className="fh-meta">{servicesMeta(t, row)}</span>
          <span className="spacer" />
          {ports}
        </div>
      )}

      {/* The same condition the toggle was drawn from. `listeners &&` alone
          let an empty array through — `[]` is truthy — so a host whose last
          service had just stopped rendered the "needs root to name the
          process" note under a heading with no ports above it. */}
      {open && hasPorts && <HostPorts listeners={listeners} source={row.listenerSource} />}
      {asking && <AskAgentDialog brief={asking} onClose={() => setAsking(null)} />}
      {ignoreMenu && (
        <ContextMenu
          x={ignoreMenu.x}
          y={ignoreMenu.y}
          entries={[
            {
              label: t('monitor.fleetHealth.ignoreHere', { server: row.name }),
              onClick: () => ignore(ignoreKey(row.id, ignoreMenu.unit))
            },
            {
              label: t('monitor.fleetHealth.ignoreEverywhere'),
              onClick: () => ignore(ignoreKey(IGNORE_EVERYWHERE, ignoreMenu.unit))
            },
            // Only while watching is what makes a service count: in "every
            // failed service" mode there is nothing to stop watching.
            ...(watchingOnly
              ? [
                  {
                    label: t('monitor.fleetHealth.unwatch'),
                    onClick: () => {
                      unwatchUnit(ignoreKey(row.id, ignoreMenu.unit))
                      unwatchUnit(ignoreKey(IGNORE_EVERYWHERE, ignoreMenu.unit))
                    }
                  }
                ]
              : [])
          ]}
          onClose={() => setIgnoreMenu(null)}
        />
      )}
      {watchMenu && (
        <ContextMenu
          x={watchMenu.x}
          y={watchMenu.y}
          entries={[
            {
              label: t('monitor.fleetHealth.watchHere', { server: row.name }),
              onClick: () => watchUnit(ignoreKey(row.id, watchMenu.unit))
            },
            {
              label: t('monitor.fleetHealth.watchEverywhere'),
              onClick: () => watchUnit(ignoreKey(IGNORE_EVERYWHERE, watchMenu.unit))
            }
          ]}
          onClose={() => setWatchMenu(null)}
        />
      )}
    </div>
  )
}

/** The failed units someone chose to ignore, each with a way back. */
function IgnoredUnits({ servers }: { servers: Server[] }): React.JSX.Element | null {
  const t = useT()
  const ignored = useApp((s) => s.settings.ignoredUnits)
  const setSettings = useApp((s) => s.setSettings)
  const [show, setShow] = useState(false)
  if (!ignored || ignored.length === 0) return null
  return (
    <>
      <button className="btn sm ghost fh-rest-toggle" onClick={() => setShow(!show)}>
        {show ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{' '}
        {t('monitor.fleetHealth.ignoredCount', { count: ignored.length })}
      </button>
      {show && (
        <ul className="fh-units">
          {ignored.map((key) => {
            const k = parseIgnoreKey(key)
            if (!k) return null
            const where =
              k.serverId === IGNORE_EVERYWHERE
                ? t('monitor.fleetHealth.everyServer')
                : servers.find((s) => s.id === k.serverId)?.name ?? t('monitor.fleetHealth.removedServer')
            return (
              <li key={key}>
                <b>{k.unit}</b>
                <span className="fh-unit-desc">{where}</span>
                <button
                  className="btn ghost sm"
                  onClick={() => setSettings({ ignoredUnits: ignored.filter((x) => x !== key) })}
                >
                  <Eye size={11} /> {t('monitor.fleetHealth.unignore')}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

/**
 * A host the sampler could not ask. Deliberately not a HostRow with a red
 * border: an unreachable host is not a host with a problem on it, it is a host
 * we have no opinion about, and the two must not be read as the same claim.
 */
function UnreachableRowView({ row }: { row: UnreachableRow }): React.JSX.Element {
  const t = useT()
  const last = row.last
  return (
    <div className="list-row fh-row">
      <div className="row fh-line">
        <span className={clsx('status-dot', row.status)} />
        <b className="fh-name">{row.name}</b>
        <span className="spacer" />
        <span className="chip warn">
          <Unplug size={11} /> {t('monitor.fleetHealth.couldNotCheck')}
        </span>
      </div>

      {/* The sampler's own words. A paraphrase would cost the one detail that
          tells a refused connection apart from a wrong key. */}
      <div className="fh-note">
        {t('monitor.fleetHealth.lastTried', { error: row.error, duration: duration(row.at) })}
      </div>

      {last && (
        // What we knew before it went quiet, labelled as history so nobody
        // reads a stale port count as the state of the host right now.
        <div className="row fh-line">
          <span className="fh-meta">{t('monitor.fleetHealth.lastGood', { services: servicesMeta(t, last) })}</span>
          <span className="spacer" />
          <span className="fh-meta">{portsLabel(t, last)}</span>
        </div>
      )}
    </div>
  )
}

/**
 * The panel before anything has been sampled. An empty section used to render
 * as nothing at all, which reads identically to "this feature does not exist"
 * and to "nothing is wrong" — the two answers a monitor most needs to keep
 * apart. It also happens to be the only place background checking is offered.
 */
function NotYetChecked({
  health,
  sampling
}: {
  health: FleetSummary
  sampling: boolean
}): React.JSX.Element {
  const t = useT()
  return (
    <section className="fleet-health">
      <div className="fh-head">
        <h2 className="ui-section-title">{t('monitor.fleetHealth.title')}</h2>
        <span className="chip">
          <Clock size={11} /> {t('monitor.fleetHealth.notChecked')}
        </span>
        <span className="spacer" />
        {/* The same coverage line the filled panel carries, which here reads
            "0 of 10 servers reporting" — the fact the missing panel used to
            withhold. */}
        <span className="fh-meta">{coverageLine(health)}</span>
      </div>
      {sampling ? (
        <div className="fh-note ui-note">
          {t('monitor.fleetHealth.noneReportedOn')}
        </div>
      ) : (
        <>
          <div className="fh-note ui-note">
            {t('monitor.fleetHealth.noneReportedOff')}
          </div>
          {/* The only thing to do on this screen, and it was the quietest
              control on it. */}
          <button className="btn sm primary" onClick={() => openSettings('monitoring')}>
            {t('monitor.common.openMonitoringSettings')}
          </button>
        </>
      )}
    </section>
  )
}

export function FleetHealth({ servers }: { servers: Server[] }): React.JSX.Element | null {
  const t = useT()
  const hosts = useFleet((s) => s.hosts)
  const errors = useFleet((s) => s.errors)
  const sampling = useApp((s) => s.settings.fleetSamplingEnabled)
  const unitPolicy = useUnitPolicy()
  const [showRest, setShowRest] = useState(false)

  const health = useMemo(
    () => summariseFleetHealth(servers, hosts, errors, unitPolicy),
    [servers, hosts, errors, unitPolicy]
  )

  // No servers at all: the monitor already says so in its own empty state, and
  // a health panel about nothing would be a second answer to a question the
  // page has already answered.
  if (health.totalServers === 0) return null

  // Nothing has answered and nothing has failed to answer. This used to render
  // as no panel at all, which told a user with ten servers exactly as much as
  // having no such feature would have.
  if (
    health.attention.length === 0 &&
    health.rest.length === 0 &&
    health.unreachable.length === 0
  ) {
    return <NotYetChecked health={health} sampling={sampling} />
  }

  const failures = failureLine(health)
  const disks = diskLine(health)
  const unreachable = unreachableLine(health)

  return (
    <section className="fleet-health">
      <div className="fh-head">
        <h2 className="ui-section-title">{t('monitor.fleetHealth.title')}</h2>
        {failures && (
          <span className="chip danger">
            <CircleAlert size={11} /> {failures}
          </span>
        )}
        {disks && (
          <span className="chip warn">
            <HardDrive size={11} /> {disks}
          </span>
        )}
        {unreachable && (
          <span className="chip warn">
            <Unplug size={11} /> {unreachable}
          </span>
        )}
        {/* The all-clear is only true of the hosts that answered, so an
            unreachable host withholds it: "nothing needs attention" beside a
            host nobody could reach is a claim the panel cannot make. */}
        {!failures && !disks && !unreachable && (
          <span className="chip ok">
            <CircleCheck size={11} /> {t('monitor.fleetHealth.allClear')}
          </span>
        )}
        <span className="spacer" />
        <span className="fh-meta">{coverageLine(health)}</span>
      </div>

      {health.attention.length > 0 && (
        <div className="fh-list">
          {health.attention.map((row) => (
            <HostRowView key={row.id} row={row} attention />
          ))}
        </div>
      )}

      {health.unreachable.length > 0 && (
        // Not folded away with the healthy hosts. A host nobody could reach is
        // an open question, and an open question the user has not seen is
        // indistinguishable from a host that is fine.
        <div className="fh-list">
          {health.unreachable.map((row) => (
            <UnreachableRowView key={row.id} row={row} />
          ))}
        </div>
      )}

      {health.rest.length > 0 && (
        // The healthy hosts are reference material, so they are one click away
        // rather than thirteen rows of scanning between you and the failures.
        <>
          <button className="btn sm ghost fh-rest-toggle" onClick={() => setShowRest(!showRest)}>
            {showRest ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{' '}
            {t('monitor.fleetHealth.otherServers', { count: health.rest.length })}
          </button>
          {showRest && (
            <div className="fh-list">
              {health.rest.map((row) => (
                <HostRowView key={row.id} row={row} attention={false} />
              ))}
            </div>
          )}
        </>
      )}
      <IgnoredUnits servers={servers} />
    </section>
  )
}
