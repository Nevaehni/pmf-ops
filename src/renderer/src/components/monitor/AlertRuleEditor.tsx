import { useMemo, useState } from 'react'
import { Activity, FileText, FlaskConical, Play, Search, Terminal } from 'lucide-react'
import { Modal, Field } from '../common/Modal'
import { useApp, useWorkspaceFolders, useWorkspaceMonitorGroups, useWorkspaceServers } from '../../store/app'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import { toast } from '../../store/toast'
import {
  ALERT_METRICS,
  INTERVAL_CHOICES,
  INTERVAL_DEFAULT_SEC,
  METRIC_WORDS,
  NUMBER_OPS,
  COMMAND_TIMEOUT_DEFAULT_SEC,
  commandCheckSafety,
  describeAlertCheck,
  suggestName,
  validateSpec,
  type AlertCheckDraft,
  type AlertCheckSpec,
  type AlertCheckTarget,
  type AlertCheckTestResult,
  type AlertCheckType,
  type AlertCheckView,
  type AlertMetric,
  type CommandCondition,
  type NumberOp,
  type TargetInventory,
  type TextMatch
} from '../../../../shared/alertChecks'
import { alertChecksBridge, useAlertChecks } from '../../store/alertChecks'
import type { MessageKey } from '../../../../shared/i18n'
import './alertRules.css'

/** The form's own state: every field of every type, so switching type and back
 *  keeps what was typed. Collapsed into an `AlertCheckSpec` on save. */
interface Form {
  type: AlertCheckType
  metric: AlertMetric
  metricOp: 'above' | 'below'
  metricValue: string
  forChecks: string
  logSource: 'file' | 'unit'
  logTarget: string
  logMatch: TextMatch
  minMatches: string
  command: string
  condKind: CommandCondition['kind']
  condMatch: TextMatch
  condOp: NumberOp
  condValue: string
  timeoutSec: string
  targetKind: AlertCheckTarget['kind']
  serverIds: string[]
  groupId: string
  tag: string
  folderId: string
  intervalSec: number
  name: string
  confirmedElevated: boolean
}

/** A command, not prose: it is the same in every language. */
const COMMAND_EXAMPLE = 'systemctl is-active nginx'

const blankMatch: TextMatch = { mode: 'text', pattern: '', caseSensitive: false }

function formFrom(existing: AlertCheckView | undefined, preset: Partial<Form> | undefined): Form {
  const base: Form = {
    type: 'metric',
    metric: 'cpu',
    metricOp: 'above',
    metricValue: '90',
    forChecks: '2',
    logSource: 'file',
    logTarget: '',
    logMatch: { ...blankMatch },
    minMatches: '1',
    command: '',
    condKind: 'exit-nonzero',
    condMatch: { ...blankMatch },
    condOp: '>',
    condValue: '',
    timeoutSec: String(COMMAND_TIMEOUT_DEFAULT_SEC),
    targetKind: 'all',
    serverIds: [],
    groupId: '',
    tag: '',
    folderId: '',
    intervalSec: INTERVAL_DEFAULT_SEC,
    name: '',
    confirmedElevated: false,
    ...preset
  }
  if (!existing) return base
  const f: Form = { ...base, name: existing.name, intervalSec: existing.intervalSec, type: existing.spec.type }
  const s = existing.spec
  if (s.type === 'metric') Object.assign(f, { metric: s.metric, metricOp: s.op, metricValue: String(s.value), forChecks: String(s.forChecks) })
  if (s.type === 'log') Object.assign(f, { logSource: s.source, logTarget: s.target, logMatch: s.match, minMatches: String(s.minMatches) })
  if (s.type === 'command') {
    Object.assign(f, { command: s.command, condKind: s.condition.kind, timeoutSec: String(s.timeoutSec), confirmedElevated: true })
    if (s.condition.kind === 'output-matches' || s.condition.kind === 'output-missing') f.condMatch = s.condition.match
    if (s.condition.kind === 'number') Object.assign(f, { condOp: s.condition.op, condValue: String(s.condition.value) })
  }
  const t = existing.target
  f.targetKind = t.kind
  if (t.kind === 'servers') f.serverIds = t.serverIds
  if (t.kind === 'group') f.groupId = t.groupId
  if (t.kind === 'tag') f.tag = t.tag
  if (t.kind === 'folder') f.folderId = t.folderId
  return f
}

const num = (s: string): number => (s.trim() === '' ? NaN : Number(s))

function specOf(f: Form): AlertCheckSpec | null {
  if (f.type === 'metric') {
    const value = num(f.metricValue)
    if (!Number.isFinite(value)) return null
    return { type: 'metric', metric: f.metric, op: f.metricOp, value, forChecks: Math.max(1, Math.floor(num(f.forChecks) || 1)) }
  }
  if (f.type === 'log') {
    return {
      type: 'log',
      source: f.logSource,
      target: f.logTarget.trim(),
      match: f.logMatch,
      minMatches: Math.max(1, Math.floor(num(f.minMatches) || 1))
    }
  }
  let condition: CommandCondition
  if (f.condKind === 'output-matches' || f.condKind === 'output-missing') condition = { kind: f.condKind, match: f.condMatch }
  else if (f.condKind === 'number') {
    const value = num(f.condValue)
    if (!Number.isFinite(value)) return null
    condition = { kind: 'number', op: f.condOp, value }
  } else condition = { kind: 'exit-nonzero' }
  return {
    type: 'command',
    command: f.command.trim(),
    condition,
    timeoutSec: Math.max(1, Math.min(120, Math.floor(num(f.timeoutSec) || COMMAND_TIMEOUT_DEFAULT_SEC)))
  }
}

function targetOf(f: Form): AlertCheckTarget | null {
  switch (f.targetKind) {
    case 'all':
      return { kind: 'all' }
    case 'servers':
      return f.serverIds.length ? { kind: 'servers', serverIds: f.serverIds } : null
    case 'group':
      return f.groupId ? { kind: 'group', groupId: f.groupId } : null
    case 'tag':
      return f.tag.trim() ? { kind: 'tag', tag: f.tag.trim().toLowerCase() } : null
    case 'folder':
      return f.folderId ? { kind: 'folder', folderId: f.folderId } : null
  }
}

const TYPE_CARDS: { type: AlertCheckType; icon: React.ReactNode; title: MessageKey; desc: MessageKey }[] = [
  { type: 'metric', icon: <Activity size={16} />, title: 'monitor.alertRules.type.metric', desc: 'monitor.alertRules.type.metricDesc' },
  { type: 'log', icon: <FileText size={16} />, title: 'monitor.alertRules.type.log', desc: 'monitor.alertRules.type.logDesc' },
  { type: 'command', icon: <Terminal size={16} />, title: 'monitor.alertRules.type.command', desc: 'monitor.alertRules.type.commandDesc' }
]

const TARGET_KINDS: { kind: AlertCheckTarget['kind']; label: MessageKey }[] = [
  { kind: 'all', label: 'monitor.alertRules.target.all' },
  { kind: 'servers', label: 'monitor.alertRules.target.servers' },
  { kind: 'group', label: 'monitor.alertRules.target.group' },
  { kind: 'tag', label: 'monitor.alertRules.target.tag' },
  { kind: 'folder', label: 'monitor.alertRules.target.folder' }
]

const COND_LABEL: Record<CommandCondition['kind'], MessageKey> = {
  'exit-nonzero': 'monitor.alertRules.cond.exit',
  'output-matches': 'monitor.alertRules.cond.matches',
  'output-missing': 'monitor.alertRules.cond.missing',
  number: 'monitor.alertRules.cond.number'
}

export function intervalLabel(sec: number, t: ReturnType<typeof useT>): string {
  return sec < 3600 ? t('monitor.alertRules.interval.minutes', { count: sec / 60 }) : t('monitor.alertRules.interval.hours', { count: sec / 3600 })
}

/** A plain-text-or-regex pattern input, shared by log and command rules. */
function MatchInput({
  value,
  onChange,
  placeholder
}: {
  value: TextMatch
  onChange: (m: TextMatch) => void
  placeholder: string
}): React.JSX.Element {
  const t = useT()
  return (
    <div className="ar-match">
      <div className="segment ar-seg" role="radiogroup" aria-label={t('monitor.alertRules.match.modeAria')}>
        {(['text', 'regex'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={value.mode === m}
            className={clsx('seg-btn', value.mode === m && 'active')}
            onClick={() => onChange({ ...value, mode: m })}
          >
            {t(m === 'text' ? 'monitor.alertRules.match.text' : 'monitor.alertRules.match.regex')}
          </button>
        ))}
      </div>
      <input
        className="input mono grow"
        aria-label={t('monitor.alertRules.match.patternAria')}
        value={value.pattern}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(e) => onChange({ ...value, pattern: e.target.value })}
      />
      <label className="ar-check">
        <input type="checkbox" checked={value.caseSensitive} onChange={(e) => onChange({ ...value, caseSensitive: e.target.checked })} />
        {t('monitor.alertRules.match.case')}
      </label>
    </div>
  )
}

export function TestResults({ result }: { result: AlertCheckTestResult }): React.JSX.Element {
  const t = useT()
  if (!result.ok) return <div className="ar-test-error">{result.error}</div>
  return (
    <div className="ar-test">
      <div className="ar-test-summary">{result.summary}</div>
      <table className="mini-table ar-test-table">
        <tbody>
          {result.hosts.map((h) => (
            <tr key={h.serverId}>
              <td className="strong">{h.serverName}</td>
              <td>
                <span className={clsx('ar-pill', h.state)}>{t(`monitor.alertRules.status.${h.state === 'firing' ? 'wouldFire' : h.state}` as MessageKey)}</span>
              </td>
              <td className="faint">
                {h.detail}
                {h.sample && h.sample.length > 0 && (
                  <pre className="ar-sample">{h.sample.join('\n')}</pre>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Create or edit an alert rule.
 *
 * One dialog for every kind, in the order a person thinks it: what to watch
 * for, on which servers, how often. The sentence at the bottom is the rule as
 * PMF Ops will run it, so a wrong choice reads wrong before it is saved, and
 * "Test now" runs it once, against the real servers, without saving anything.
 */
export function AlertRuleEditor({
  existing,
  preset,
  onClose
}: {
  existing?: AlertCheckView
  preset?: Partial<Form>
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const workspaceId = useApp((s) => s.activeWorkspaceId)
  const servers = useWorkspaceServers()
  const groups = useWorkspaceMonitorGroups().filter((g) => !g.system)
  const folders = useWorkspaceFolders('server')
  const [f, setF] = useState<Form>(() => formFrom(existing, preset))
  const [test, setTest] = useState<AlertCheckTestResult | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [serverFilter, setServerFilter] = useState('')
  const set = (patch: Partial<Form>): void => {
    setF((prev) => ({ ...prev, ...patch }))
    setTest(null)
    setError(null)
  }

  const tags = useMemo(() => [...new Set(servers.flatMap((s) => s.tags ?? []))].sort(), [servers])
  const inv: TargetInventory = useMemo(
    () => ({
      servers: servers.map((s) => ({ id: s.id, name: s.name, workspaceId: s.workspaceId, tags: s.tags, folderId: s.folderId })),
      groups: groups.map((g) => ({ id: g.id, workspaceId: g.workspaceId, name: g.name, serverIds: g.serverIds })),
      folders: folders.map((x) => ({ id: x.id, workspaceId: x.workspaceId, name: x.name, parentId: x.parentId }))
    }),
    [servers, groups, folders]
  )

  const spec = specOf(f)
  const target = targetOf(f)
  const specCheck = spec ? validateSpec(spec) : { ok: false as const, error: t('monitor.alertRules.error.number') }
  const safety = f.type === 'command' && f.command.trim() ? commandCheckSafety(f.command) : null
  const needsConfirm = safety?.needsConfirm === true && !f.confirmedElevated
  const draft: AlertCheckDraft | null =
    spec && target && workspaceId
      ? {
          workspaceId,
          name: f.name.trim() || undefined,
          target,
          spec,
          intervalSec: f.intervalSec,
          confirmedElevated: f.confirmedElevated
        }
      : null
  // Only a rule that could be saved reads back as a sentence: half a rule
  // (no path yet, an empty pattern) would read as nonsense.
  const sentence = draft && specCheck.ok ? describeAlertCheck(draft, inv) : null
  const blocking = !target
    ? t('monitor.alertRules.error.target')
    : !specCheck.ok
      ? (specCheck as { error: string }).error
      : needsConfirm
        ? t('monitor.alertRules.error.confirm')
        : null

  const runTest = async (): Promise<void> => {
    if (!draft) return
    const b = alertChecksBridge()
    if (!b?.testDraft) return
    setTesting(true)
    try {
      setTest(await b.testDraft(draft))
    } finally {
      setTesting(false)
    }
  }

  const save = async (): Promise<void> => {
    const b = alertChecksBridge()
    if (!draft || !b?.create || !b.update) return
    setSaving(true)
    try {
      const r = existing
        ? await b.update(existing.id, {
            name: f.name,
            target: draft.target,
            spec: draft.spec,
            intervalSec: draft.intervalSec,
            confirmedElevated: draft.confirmedElevated
          })
        : await b.create(draft)
      if (!r.ok) {
        setError(r.error)
        return
      }
      void useAlertChecks.getState().refresh()
      toast(existing ? t('monitor.alertRules.saved') : t('monitor.alertRules.created', { name: r.check.name }), 'ok')
      onClose()
    } finally {
      setSaving(false)
    }
  }

  const shownServers = servers.filter((s) => s.name.toLowerCase().includes(serverFilter.trim().toLowerCase()))

  return (
    <Modal
      title={existing ? t('monitor.alertRules.editTitle') : t('monitor.alertRules.newTitle')}
      subtitle={t('monitor.alertRules.dialogSub')}
      onClose={onClose}
      size="lg"
      confirm={{
        label: existing ? t('common.save') : t('monitor.alertRules.create'),
        onClick: () => void save(),
        disabled: !!blocking || saving
      }}
      footerNote={error ? <span className="ar-error">{error}</span> : blocking ? <span className="faint">{blocking}</span> : undefined}
      footer={
        <button className="btn" type="button" disabled={!draft || !specCheck.ok || testing} onClick={() => void runTest()}>
          <Play size={13} /> {testing ? t('monitor.alertRules.testing') : t('monitor.alertRules.testNow')}
        </button>
      }
    >
      <div className="ar-editor">
        {/* ---------------------------------------------------- 1. what */}
        <section className="ar-step">
          <div className="ar-step-head">
            <span className="ar-step-n">1</span> {t('monitor.alertRules.step.what')}
          </div>
          <div className="ar-types" role="radiogroup" aria-label={t('monitor.alertRules.step.what')}>
            {TYPE_CARDS.map((c) => (
              <button
                key={c.type}
                type="button"
                role="radio"
                aria-checked={f.type === c.type}
                className={clsx('ar-type', f.type === c.type && 'active')}
                onClick={() => set({ type: c.type })}
              >
                <span className="ar-type-title">
                  {c.icon} {t(c.title)}
                </span>
                <span className="ar-type-desc">{t(c.desc)}</span>
              </button>
            ))}
          </div>

          {f.type === 'metric' && (
            <div className="ar-row">
              <select className="input" aria-label={t('monitor.alertRules.metric.aria')} value={f.metric} onChange={(e) => set({ metric: e.target.value as AlertMetric })}>
                {ALERT_METRICS.map((m) => (
                  <option key={m} value={m}>
                    {METRIC_WORDS[m].label[0].toUpperCase() + METRIC_WORDS[m].label.slice(1)}
                  </option>
                ))}
              </select>
              <select className="input" aria-label={t('monitor.alertRules.metric.opAria')} value={f.metricOp} onChange={(e) => set({ metricOp: e.target.value as 'above' | 'below' })}>
                <option value="above">{t('monitor.alertRules.metric.above')}</option>
                <option value="below">{t('monitor.alertRules.metric.below')}</option>
              </select>
              <input
                className="input ar-num"
                type="number"
                aria-label={t('monitor.alertRules.metric.valueAria')}
                value={f.metricValue}
                onChange={(e) => set({ metricValue: e.target.value })}
              />
              <span className="faint">{METRIC_WORDS[f.metric].unit}</span>
              <span className="ar-gap" />
              <span>{t('monitor.alertRules.metric.for')}</span>
              <input className="input ar-num" type="number" min={1} max={20} aria-label={t('monitor.alertRules.metric.forAria')} value={f.forChecks} onChange={(e) => set({ forChecks: e.target.value })} />
              <span>{t('monitor.alertRules.metric.checksInARow')}</span>
            </div>
          )}

          {f.type === 'log' && (
            <div className="ar-fields">
              <div className="ar-row">
                <div className="segment ar-seg" role="radiogroup" aria-label={t('monitor.alertRules.log.sourceAria')}>
                  {(['file', 'unit'] as const).map((s) => (
                    <button key={s} type="button" role="radio" aria-checked={f.logSource === s} className={clsx('seg-btn', f.logSource === s && 'active')} onClick={() => set({ logSource: s })}>
                      {t(s === 'file' ? 'monitor.alertRules.log.file' : 'monitor.alertRules.log.unit')}
                    </button>
                  ))}
                </div>
                <input
                  className="input mono grow"
                  aria-label={t('monitor.alertRules.log.targetAria')}
                  placeholder={f.logSource === 'file' ? '/var/log/nginx/error.log' : 'nginx.service'}
                  value={f.logTarget}
                  spellCheck={false}
                  onChange={(e) => set({ logTarget: e.target.value })}
                />
              </div>
              <MatchInput
                value={f.logMatch}
                onChange={(m) => set({ logMatch: m })}
                placeholder={f.logMatch.mode === 'regex' ? '" 5\\d\\d ' : 'upstream timed out'}
              />
              <div className="ar-row">
                <span>{t('monitor.alertRules.log.atLeast')}</span>
                <input className="input ar-num" type="number" min={1} aria-label={t('monitor.alertRules.log.minAria')} value={f.minMatches} onChange={(e) => set({ minMatches: e.target.value })} />
                <span>{t('monitor.alertRules.log.perCheck')}</span>
              </div>
              <div className="ar-hint">{t('monitor.alertRules.log.hint')}</div>
            </div>
          )}

          {f.type === 'command' && (
            <div className="ar-fields">
              <div className="ar-row">
                <span className="ar-prompt">$</span>
                <input
                  className="input mono grow"
                  aria-label={t('monitor.alertRules.command.aria')}
                  placeholder={COMMAND_EXAMPLE}
                  value={f.command}
                  spellCheck={false}
                  onChange={(e) => set({ command: e.target.value, confirmedElevated: false })}
                />
              </div>
              {safety && safety.risk !== 'ordinary' && (
                <div className={clsx('ar-risk', safety.allowed ? 'warn' : 'danger')}>
                  {safety.allowed ? (
                    <label className="ar-check">
                      <input type="checkbox" checked={f.confirmedElevated} onChange={(e) => set({ confirmedElevated: e.target.checked })} />
                      {t('monitor.alertRules.command.confirmElevated', { why: safety.reasons.join(', '), every: intervalLabel(f.intervalSec, t) })}
                    </label>
                  ) : (
                    safety.error
                  )}
                </div>
              )}
              <div className="ar-row">
                <span>{t('monitor.alertRules.command.alertWhen')}</span>
                <select className="input" aria-label={t('monitor.alertRules.command.condAria')} value={f.condKind} onChange={(e) => set({ condKind: e.target.value as CommandCondition['kind'] })}>
                  {(Object.keys(COND_LABEL) as CommandCondition['kind'][]).map((k) => (
                    <option key={k} value={k}>
                      {t(COND_LABEL[k])}
                    </option>
                  ))}
                </select>
                {f.condKind === 'number' && (
                  <>
                    <select className="input" aria-label={t('monitor.alertRules.command.opAria')} value={f.condOp} onChange={(e) => set({ condOp: e.target.value as NumberOp })}>
                      {NUMBER_OPS.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                    <input className="input ar-num" type="number" aria-label={t('monitor.alertRules.command.valueAria')} value={f.condValue} onChange={(e) => set({ condValue: e.target.value })} />
                  </>
                )}
              </div>
              {(f.condKind === 'output-matches' || f.condKind === 'output-missing') && (
                <MatchInput value={f.condMatch} onChange={(m) => set({ condMatch: m })} placeholder={f.condMatch.mode === 'regex' ? 'active|running' : 'active'} />
              )}
              <div className="ar-hint">{t('monitor.alertRules.command.hint')}</div>
            </div>
          )}
        </section>

        {/* ---------------------------------------------------- 2. where */}
        <section className="ar-step">
          <div className="ar-step-head">
            <span className="ar-step-n">2</span> {t('monitor.alertRules.step.where')}
          </div>
          <div className="segment ar-seg" role="radiogroup" aria-label={t('monitor.alertRules.step.where')}>
            {TARGET_KINDS.map((k) => (
              <button key={k.kind} type="button" role="radio" aria-checked={f.targetKind === k.kind} className={clsx('seg-btn', f.targetKind === k.kind && 'active')} onClick={() => set({ targetKind: k.kind })}>
                {t(k.label)}
              </button>
            ))}
          </div>
          {f.targetKind === 'all' && <div className="ar-hint">{t('monitor.alertRules.target.allHint', { count: servers.length })}</div>}
          {f.targetKind === 'servers' && (
            <div className="ar-servers">
              {servers.length > 8 && (
                <div className="ar-row">
                  <Search size={13} className="faint" />
                  <input className="input grow" placeholder={t('monitor.alertRules.target.filter')} value={serverFilter} onChange={(e) => setServerFilter(e.target.value)} />
                </div>
              )}
              <div className="ar-server-grid">
                {shownServers.map((s) => {
                  const on = f.serverIds.includes(s.id)
                  return (
                    <label key={s.id} className={clsx('ar-server', on && 'on')}>
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => set({ serverIds: on ? f.serverIds.filter((x) => x !== s.id) : [...f.serverIds, s.id] })}
                      />
                      <span className={clsx('status-dot', s.status)} />
                      {s.name}
                    </label>
                  )
                })}
              </div>
            </div>
          )}
          {f.targetKind === 'group' &&
            (groups.length === 0 ? (
              <div className="ar-hint">{t('monitor.alertRules.target.noGroups')}</div>
            ) : (
              <select className="input" aria-label={t('monitor.alertRules.target.group')} value={f.groupId} onChange={(e) => set({ groupId: e.target.value })}>
                <option value="">{t('monitor.alertRules.target.pickGroup')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {t('monitor.alertRules.target.groupOption', { name: g.name, count: g.serverIds.length })}
                  </option>
                ))}
              </select>
            ))}
          {f.targetKind === 'tag' && (
            <div className="ar-row">
              <input className="input" list="ar-tags" placeholder={t('monitor.alertRules.target.tagPlaceholder')} value={f.tag} onChange={(e) => set({ tag: e.target.value })} />
              <datalist id="ar-tags">
                {tags.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
              {tags.length === 0 && <span className="ar-hint">{t('monitor.alertRules.target.noTags')}</span>}
            </div>
          )}
          {f.targetKind === 'folder' &&
            (folders.length === 0 ? (
              <div className="ar-hint">{t('monitor.alertRules.target.noFolders')}</div>
            ) : (
              <select className="input" aria-label={t('monitor.alertRules.target.folder')} value={f.folderId} onChange={(e) => set({ folderId: e.target.value })}>
                <option value="">{t('monitor.alertRules.target.pickFolder')}</option>
                {folders.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            ))}
        </section>

        {/* ---------------------------------------------------- 3. how often */}
        <section className="ar-step">
          <div className="ar-step-head">
            <span className="ar-step-n">3</span> {t('monitor.alertRules.step.when')}
          </div>
          <div className="ar-row">
            <div className="segment ar-seg" role="radiogroup" aria-label={t('monitor.alertRules.step.when')}>
              {INTERVAL_CHOICES.map((sec) => (
                <button key={sec} type="button" role="radio" aria-checked={f.intervalSec === sec} className={clsx('seg-btn', f.intervalSec === sec && 'active')} onClick={() => set({ intervalSec: sec })}>
                  {intervalLabel(sec, t)}
                </button>
              ))}
            </div>
            <span className="ar-gap" />
            <Field label={t('monitor.alertRules.name')}>
              <input className="input" placeholder={spec && specCheck.ok ? suggestName(spec) : ''} value={f.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
          </div>
          {f.type === 'metric' && <div className="ar-hint">{t('monitor.alertRules.metric.hint')}</div>}
        </section>

        <div className="ar-preview" aria-live="polite">
          <FlaskConical size={14} className="faint" />
          <span>{sentence ?? t('monitor.alertRules.previewEmpty')}</span>
        </div>
        {test && <TestResults result={test} />}
      </div>
    </Modal>
  )
}
