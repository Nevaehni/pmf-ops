import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Plus,
  Trash2,
  Save,
  FolderTree,
  ChevronRight,
  TriangleAlert,
  X,
  ShieldAlert,
  Info
} from 'lucide-react'
import { toast } from '../../store/toast'
import { useNav } from '../../store/nav'
import { AI_CAPABILITIES, RISKY_ACTIONS } from '../../../../shared/mcp'
import { clsx } from '../../lib/format'
import { Switch } from '../common/Switch'
import { summariseAccessGroup, summariseFilePolicies } from './accessGroupSummary'
import type { AccessGroupSummary } from './accessGroupSummary'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../lib/i18n'
import type {
  AccessGroup,
  AiCapability,
  FilePathRule,
  PermissionValue,
  PolicyAssignment,
  PolicyScope
} from '../../../../shared/mcp'
import { confirmAction } from '../../store/confirm'

const PERM_OPTIONS: PermissionValue[] = ['allow', 'ask', 'deny']
const PERM_BUTTON_KEYS: Record<PermissionValue, MessageKey> = {
  allow: 'ai.accessGroups.permButton.allow',
  ask: 'ai.accessGroups.permButton.ask',
  deny: 'ai.accessGroups.permButton.deny'
}
const PERM_WORD_KEYS: Record<PermissionValue, MessageKey> = {
  allow: 'ai.accessGroups.permWord.allow',
  ask: 'ai.accessGroups.permWord.ask',
  deny: 'ai.accessGroups.permWord.deny'
}

function PermSegment({
  value,
  onChange
}: {
  value: PermissionValue
  onChange: (v: PermissionValue) => void
}): React.JSX.Element {
  const t = useT()
  return (
    <div className="segment">
      {PERM_OPTIONS.map((p) => (
        <button
          key={p}
          className={clsx('seg-btn', value === p && `active perm-${p}`)}
          onClick={() => onChange(p)}
          type="button"
        >
          {t(PERM_BUTTON_KEYS[p])}
        </button>
      ))}
    </div>
  )
}

// Every capability in AI_CAPABILITIES is now gated by at least one tool —
// sshTunnel by list_tunnels/set_tunnel/create_tunnel/delete_tunnel,
// databaseAccess by query_database and the Data-view reads (list_tables,
// describe_table, browse_table), manageServers by
// add_server/update_server/remove_server, the workspace and folder tools and
// create_vault_entry,
// vpnControl by list_vpns/set_vpn —
// so the grid no longer carries a
// "displayed but does nothing" tier. If one is ever added back, it needs a
// visible marker here rather than a silent row: a permission the user believes
// they have set is worse than one that does not exist.

// A dozen rows of ALLOW/ASK/DENY is the wrong first thing to read. The card is
// what a person meets first, and the sentence on it is generated from this
// group's own capabilities — edit the grid and the card stops describing a
// preset and starts describing what the group now actually does.
// The question the page exists to answer, which the cards alone could not.
//
// Five cards of prose, each opening with a near-identical sentence, with the
// differences buried mid-paragraph as single clauses — "asks you first before
// writing files" against "can write files without asking". Answering "which of
// these should I pick?" meant reading a few hundred words and diffing them
// mentally, and the naming does not help: `Sudo Access` sounds like the most
// dangerous option while `Full Access` sits above it and grants MORE while
// asking for LESS.
//
// Derived from the live capabilities for the same reason the cards are: a user
// who edits a group until it can write must see that here too. A hand-written
// comparison would keep describing the presets after somebody changed them,
// which is worse than having no comparison at all.
//
// Rendered as `allow` / `ask` / `deny` verbatim rather than as ticks and
// crosses: `ask` is the value that matters most on this screen and it has no
// natural glyph, and a two-symbol scheme would have to round it to one of the
// other two.
const PERM_TONE: Record<PermissionValue, string> = {
  allow: 'danger',
  ask: 'warn',
  deny: ''
}

function TierMatrix({ groups }: { groups: AccessGroup[] }): React.JSX.Element | null {
  // Two is the minimum at which a comparison says anything.
  const t = useT()
  if (groups.length < 2) return null
  return (
    <details className="disclosure ag-compare">
      <summary className="disclosure-head" title={t('ai.accessGroups.compareDesc')}>
        <ChevronRight size={14} className="chev" />
        {t('ai.accessGroups.compareAll', { count: groups.length })}
      </summary>
      <div className="inv-scroll">
        <table className="table inv-table">
          <thead>
            <tr>
              <th>{t('ai.sessionAccess.colCapability')}</th>
              {groups.map((g) => (
                <th key={g.id}>{g.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {AI_CAPABILITIES.map((c) => (
              <tr key={c.id}>
                {/* The detail, not just the label: "Server metrics" understated
                    its grant once already, and a comparison that repeats the
                    label teaches nothing the grid does not. */}
                <td title={c.detail}>{c.label}</td>
                {groups.map((g) => {
                  // An absent capability evaluates as DENY everywhere else in
                  // the app, so it is shown as deny here rather than blank —
                  // an empty cell reads as "not applicable", which is a
                  // different claim and not the one the policy makes.
                  const raw = g.capabilities[c.id] ?? 'deny'
                  const v = t(PERM_WORD_KEYS[raw])
                  return (
                    <td key={g.id}>
                      <span className={clsx('chip', PERM_TONE[raw])}>{v}</span>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

/**
 * One group in the list: its name and how many capabilities it allows, asks
 * about and refuses. The generated sentences that used to fill a card are the
 * tooltip: the counts answer "how open is this one", the editor the rest.
 */
function GroupListItem({
  group,
  summary,
  selected,
  dirty,
  onSelect
}: {
  group: AccessGroup
  summary: AccessGroupSummary
  selected: boolean
  dirty: boolean
  onSelect: () => void
}): React.JSX.Element {
  const t = useT()
  return (
    <button
      type="button"
      className={clsx('ag-item', selected && 'selected')}
      aria-pressed={selected}
      onClick={onSelect}
      title={summary.clauses.join('\n\n')}
    >
      <span className="ag-item-head">
        <span className="ag-item-name">
          {group.name}
          {dirty && ' *'}
        </span>
        {summary.elevated.length > 0 && (
          <TriangleAlert size={12} className="ag-item-warn" aria-label={t('ai.accessGroups.noPrompt')} />
        )}
      </span>
      <span className="ag-item-counts">
        <span className="ag-n allow">{t('ai.accessGroups.countAllow', { count: summary.counts.allow })}</span>
        <span className="ag-n ask">{t('ai.accessGroups.countAsk', { count: summary.counts.ask })}</span>
        <span className="ag-n deny">{t('ai.accessGroups.countDeny', { count: summary.counts.deny })}</span>
      </span>
    </button>
  )
}

const PERM_SELECT_KEYS: Record<PermissionValue, MessageKey> = PERM_WORD_KEYS

function GroupEditor({ group, summary, dirty, onChange, onSave, onDelete }: {
  group: AccessGroup
  summary: AccessGroupSummary
  dirty: boolean
  onChange: (g: AccessGroup) => void
  onSave: () => void
  onDelete: () => void
}): React.JSX.Element {
  // Passing the capabilities in is what lets this header say which rules grant
  // MORE than the grid above does. evaluateFilePath returns the most specific
  // matching rule before it ever looks at the blanket capability, so that
  // number is not a footnote: it is the set of rules that outrank the grid.
  const files = summariseFilePolicies(group.filePolicies, group.capabilities)
  const t = useT()
  const setCap = (cap: AiCapability, value: PermissionValue): void => {
    onChange({ ...group, capabilities: { ...group.capabilities, [cap]: value } })
  }

  const setRule = (id: string, patch: Partial<FilePathRule>): void => {
    onChange({ ...group, filePolicies: group.filePolicies.map((r) => (r.id === id ? { ...r, ...patch } : r)) })
  }

  const addRule = (): void => {
    onChange({
      ...group,
      // Not Date.now(): two rules added inside the same millisecond shared an
      // id, and both setRule and removeRule match on it, so editing one
      // pattern rewrote the other, and deleting one deleted both.
      filePolicies: [
        ...group.filePolicies,
        { id: `fp-${crypto.randomUUID()}`, pattern: '/path/**', write: 'ask' }
      ]
    })
  }

  const removeRule = (id: string): void => {
    onChange({ ...group, filePolicies: group.filePolicies.filter((r) => r.id !== id) })
  }

  return (
    <div className="ag-editor">
      <div className="ag-editor-head">
        {group.builtIn ? (
          <h3 className="ag-editor-name">{group.name}</h3>
        ) : (
          <input
            className="input ag-editor-name"
            value={group.name}
            aria-label={t('ai.accessGroups.name')}
            onChange={(e) => onChange({ ...group, name: e.target.value })}
          />
        )}
        {group.builtIn && <span className="chip">{t('ai.accessGroups.builtIn')}</span>}
        <span className="grow" />
        {!group.builtIn && (
          <button className="btn sm danger" onClick={onDelete}>
            <Trash2 size={13} /> {t('ai.accessGroups.deleteGroup')}
          </button>
        )}
        <button className="btn sm primary" disabled={!dirty} onClick={onSave}>
          <Save size={13} /> {t('ai.accessGroups.saveGroup')}
        </button>
      </div>

      {summary.elevated.length > 0 && (
        // An elevated capability at ALLOW is the one setting on this screen
        // that can be reached by accident and never announces itself again:
        // there is no prompt to notice, only a command that silently succeeds.
        <div className="ag-alert" title={t('ai.accessGroups.elevatedDesc')}>
          <TriangleAlert size={13} /> {t('ai.accessGroups.elevatedTitle')}
        </div>
      )}

      <div className="setting-row">
        <div className="s-info">
          <div className="s-title" title={RISKY_ACTIONS.join('\n')}>
            {t('ai.accessGroups.confirmRisky')} <Info size={12} className="ag-info" />
          </div>
          <div className="s-desc" title={t('ai.accessGroups.confirmRiskyTip')}>
            {t('ai.accessGroups.confirmRiskyDesc')}
          </div>
        </div>
        <Switch
          checked={group.confirmRisky !== false}
          onChange={(confirmRisky) => onChange({ ...group, confirmRisky })}
          label={t('ai.accessGroups.confirmRisky')}
        />
      </div>

      <h4 className="ag-sub">{t('ai.accessGroups.capabilitiesHeading')}</h4>
      <div className="ag-caps">
        {AI_CAPABILITIES.map(({ id, label, detail }) => (
          // The detail is the tooltip, not dropped: "Server metrics" once read
          // as CPU and memory while the tool behind it also returned the
          // host's failed units and listening ports. Hover is where to check.
          <div className="ag-cap" key={id}>
            <span className="ag-cap-label" title={detail}>
              {label}
            </span>
            {/* Absent means denied to the policy engine, so show DENY rather
                than an empty segment on a group that predates a capability. */}
            <PermSegment value={group.capabilities[id] ?? 'deny'} onChange={(v) => setCap(id, v)} />
          </div>
        ))}
      </div>

      <details className="disclosure ag-paths">
        <summary className="disclosure-head" title={t('ai.accessGroups.fileRulesDesc')}>
          <ChevronRight size={14} className="chev" />
          <FolderTree size={13} />
          {t('ai.accessGroups.fileRulesHeading', { count: group.filePolicies.length })}
          <span className="s-desc ag-paths-summary" title={files.sentence}>
            {files.sentence}
          </span>
        </summary>
        <div className="disclosure-body" style={{ gap: 'var(--sp-2)' }}>
          {group.filePolicies.map((rule) => (
            <div className="ag-path" key={rule.id}>
              <input
                className="input mono"
                value={rule.pattern}
                aria-label={t('ai.accessGroups.pathPattern')}
                onChange={(e) => setRule(rule.id, { pattern: e.target.value })}
              />
              <select
                className="input"
                aria-label={t('ai.accessGroups.readPermissionFor', { pattern: rule.pattern })}
                value={rule.read ?? ''}
                onChange={(e) => setRule(rule.id, { read: (e.target.value || undefined) as PermissionValue | undefined })}
              >
                <option value="">{t('ai.accessGroups.readInherit')}</option>
                {PERM_OPTIONS.map((p) => (
                  <option key={p} value={p}>
                    {t('ai.accessGroups.readAs', { perm: t(PERM_SELECT_KEYS[p]) })}
                  </option>
                ))}
              </select>
              <select
                className="input"
                aria-label={t('ai.accessGroups.writePermissionFor', { pattern: rule.pattern })}
                value={rule.write ?? ''}
                onChange={(e) => setRule(rule.id, { write: (e.target.value || undefined) as PermissionValue | undefined })}
              >
                <option value="">{t('ai.accessGroups.writeInherit')}</option>
                {PERM_OPTIONS.map((p) => (
                  <option key={p} value={p}>
                    {t('ai.accessGroups.writeAs', { perm: t(PERM_SELECT_KEYS[p]) })}
                  </option>
                ))}
              </select>
              <button className="icon-btn" onClick={() => removeRule(rule.id)} aria-label={t('ai.accessGroups.removeRule')}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={addRule}>
            <Plus size={13} /> {t('ai.accessGroups.addPathRule')}
          </button>
        </div>
      </details>
    </div>
  )
}

interface WorkspaceOpt {
  id: string
  name: string
}
interface ServerOpt {
  id: string
  workspaceId: string
  name: string
}

function ServerAssignment({ groups }: { groups: AccessGroup[] }): React.JSX.Element {
  const [workspaces, setWorkspaces] = useState<WorkspaceOpt[]>([])
  const [servers, setServers] = useState<ServerOpt[]>([])
  const [assignments, setAssignments] = useState<PolicyAssignment[]>([])
  const [protectedScopes, setProtectedScopes] = useState<PolicyScope[]>([])
  const [activeWorkspaceId, setActiveWorkspaceId] = useState('')
  const t = useT()

  const load = (): void => {
    void window.pmfOps?.aiPolicy.listWorkspaces().then((w) => {
      setWorkspaces(w ?? [])
      setActiveWorkspaceId((prev) => prev || w?.[0]?.id || '')
    })
    void window.pmfOps?.aiPolicy.listServers().then((s) => setServers(s ?? []))
    void window.pmfOps?.aiPolicy.listAssignments().then((a) => setAssignments(a ?? []))
    void window.pmfOps?.aiPolicy.listProtected?.().then((p) => setProtectedScopes(p ?? []))
  }
  useEffect(load, [])

  const workspaceAssignment = assignments.find(
    (a) => a.scope.level === 'workspace' && a.scope.workspaceId === activeWorkspaceId
  )
  const serversHere = useMemo(
    () => servers.filter((s) => s.workspaceId === activeWorkspaceId),
    [servers, activeWorkspaceId]
  )

  // An assignment that silently fails to save is the worst kind of permission
  // bug: the control shows what the user picked and the policy engine still
  // sees the old value. Say so, and offer the retry rather than describing it.
  const apply = async (change: () => Promise<unknown> | undefined, retry: () => void): Promise<void> => {
    try {
      await change()
    } catch (err) {
      toast(t('ai.accessGroups.changeNotSaved', { error: err instanceof Error ? err.message : String(err) }), 'error', {
        label: t('ai.security.tryAgain'),
        run: retry
      })
    }
    load()
  }

  const setWorkspaceGroup = async (groupId: string | null): Promise<void> => {
    const scope = { level: 'workspace', workspaceId: activeWorkspaceId } as const
    await apply(
      () => window.pmfOps?.aiPolicy.setAssignment(scope, groupId),
      () => void setWorkspaceGroup(groupId)
    )
  }
  // The way back out. `setWorkspaceGroup(null)` is NOT this: null means somebody
  // chose No AI Access, which is the strictest assignment there is. Removing the
  // assignment is the only thing that returns a workspace to "the session's group
  // applies as written", and until this existed the picker could reach every
  // state except that one — the state a fresh install is in.
  const clearWorkspaceAssignment = async (): Promise<void> => {
    if (!workspaceAssignment) return load()
    await apply(
      () => window.pmfOps?.aiPolicy.removeAssignment(workspaceAssignment.id),
      () => void clearWorkspaceAssignment()
    )
  }
  const setServerOverride = async (serverId: string, groupId: string | null): Promise<void> => {
    await apply(
      () => window.pmfOps?.aiPolicy.setAssignment({ level: 'server', serverId }, groupId),
      () => void setServerOverride(serverId, groupId)
    )
  }
  const isProtected = (scope: PolicyScope): boolean =>
    protectedScopes.some((p) =>
      p.level === 'workspace'
        ? scope.level === 'workspace' && scope.workspaceId === p.workspaceId
        : scope.level === 'server' && scope.serverId === p.serverId
    )
  const setProtected = async (scope: PolicyScope, on: boolean): Promise<void> => {
    await apply(
      () => window.pmfOps?.aiPolicy.setProtected(scope, on),
      () => void setProtected(scope, on)
    )
  }
  const protectedBadge = (
    <span className="chip warn">
      <ShieldAlert size={10} /> {t('ai.approval.protected')}
    </span>
  )
  const workspaceScope: PolicyScope = { level: 'workspace', workspaceId: activeWorkspaceId }

  const clearServerOverride = async (serverId: string): Promise<void> => {
    const existing = assignments.find((a) => a.scope.level === 'server' && a.scope.serverId === serverId)
    if (!existing) return load()
    await apply(
      () => window.pmfOps?.aiPolicy.removeAssignment(existing.id),
      () => void clearServerOverride(serverId)
    )
  }

  const groupOptions = groups.map((g) => (
    <option key={g.id} value={g.id}>
      {g.name}
    </option>
  ))
  const workspaceName = workspaces.find((w) => w.id === activeWorkspaceId)?.name ?? t('ai.accessGroups.workspaceFallback')

  return (
    <div id="ai-assignments" className="ag-assign">
      <div className="ag-section-head">
        <h3>{t('ai.accessGroups.assignmentTitle')}</h3>
        <select
          className="input"
          aria-label={t('ai.accessGroups.workspace')}
          value={activeWorkspaceId}
          onChange={(e) => setActiveWorkspaceId(e.target.value)}
        >
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </div>
      <div className="sub" title={t('ai.accessGroups.assignmentTip')}>
        {t('ai.accessGroups.assignmentIntro')}
      </div>

      <table className="table ag-assign-table">
        <thead>
          <tr>
            <th>{t('ai.accessGroups.colTarget')}</th>
            <th title={t('ai.accessGroups.workspaceDefaultDesc')}>{t('ai.accessGroups.colLimit')}</th>
            <th title={t('ai.accessGroups.protectedDesc')}>{t('ai.accessGroups.protectedFromAgents')}</th>
          </tr>
        </thead>
        <tbody>
          <tr className="ag-assign-ws">
            <td>
              <span className="ag-assign-name">{workspaceName}</span>
              <span className="s-desc"> {t('ai.accessGroups.workspaceWord')}</span>
            </td>
            <td>
              <select
                className="input"
                aria-label={t('ai.accessGroups.workspaceDefault')}
                value={workspaceAssignment ? (workspaceAssignment.groupId ?? '') : '__none'}
                onChange={(e) => {
                  if (e.target.value === '__none') return clearWorkspaceAssignment()
                  return setWorkspaceGroup(e.target.value || null)
                }}
              >
                <option value="__none">{t('ai.accessGroups.noRestriction')}</option>
                <option value="">{t('ai.connect.noAccess')}</option>
                {groupOptions}
              </select>
            </td>
            <td>
              <Switch
                checked={isProtected(workspaceScope)}
                disabled={!activeWorkspaceId}
                onChange={(on) => void setProtected(workspaceScope, on)}
                label={t('ai.accessGroups.protectedLabel', { name: workspaceName })}
              />
            </td>
          </tr>
          {serversHere.map((s) => {
            const override = assignments.find((a) => a.scope.level === 'server' && a.scope.serverId === s.id)
            const scope: PolicyScope = { level: 'server', serverId: s.id }
            const viaWorkspace = isProtected(workspaceScope) && !isProtected(scope)
            return (
              <tr key={s.id}>
                <td className="ag-assign-server">
                  {s.name} {(isProtected(scope) || viaWorkspace) && protectedBadge}
                </td>
                <td>
                  <select
                    className="input"
                    aria-label={t('ai.accessGroups.serverLimitFor', { name: s.name })}
                    value={override ? override.groupId ?? '' : '__inherit'}
                    onChange={(e) => {
                      if (e.target.value === '__inherit') return clearServerOverride(s.id)
                      return setServerOverride(s.id, e.target.value || null)
                    }}
                  >
                    <option value="__inherit">{t('ai.accessGroups.workspaceDefaultOption')}</option>
                    <option value="">{t('ai.connect.noAccess')}</option>
                    {groupOptions}
                  </select>
                </td>
                <td title={viaWorkspace ? t('ai.accessGroups.protectedViaWorkspace') : undefined}>
                  <Switch
                    checked={isProtected(scope)}
                    onChange={(on) => void setProtected(scope, on)}
                    label={t('ai.accessGroups.protectedLabel', { name: s.name })}
                  />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {serversHere.length === 0 && <div className="s-desc">{t('ai.accessGroups.noServers')}</div>}
    </div>
  )
}

// The assignment table lives at the bottom of this same page, so "go and check
// what this changed" is a scroll, not a search.
function showAssignments(): void {
  document.getElementById('ai-assignments')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

export function AiAccessGroups(): React.JSX.Element {
  const [groups, setGroups] = useState<AccessGroup[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<AccessGroup | null>(null)
  // The group the user clicked while the current one had unsaved edits. Held
  // here rather than applied, so the choice is theirs.
  const [pendingId, setPendingId] = useState<string | null>(null)
  // null = not naming a new group. '' = the naming row is open and empty.
  const [newName, setNewName] = useState<string | null>(null)
  const focusGroupId = useNav((s) => s.aiGroupId)
  const clearAiGroup = useNav((s) => s.clearAiGroup)
  const t = useT()

  const load = (): void => {
    void window.pmfOps?.aiPolicy.listGroups().then((g) => {
      setGroups(g ?? [])
      setSelectedId((prev) => prev ?? g?.[0]?.id ?? null)
    })
  }
  useEffect(load, [])

  // Somebody sent the user here to look at one particular group — open it,
  // rather than dropping them on whichever group happened to be selected.
  //
  // Through selectGroup, not setSelectedId: a deep link is no more entitled to
  // throw away unsaved edits than a card click is. If there are any, the same
  // Save / Discard / Keep editing row appears and the link waits behind it.
  // Held in a ref so this does not have to list selectGroup as a dependency
  // and re-run on every render.
  useEffect(() => {
    if (!focusGroupId) return
    selectGroupRef.current(focusGroupId)
    clearAiGroup()
  }, [focusGroupId, clearAiGroup])

  useEffect(() => {
    setDraft(groups.find((g) => g.id === selectedId) ?? null)
  }, [selectedId, groups])

  const stored = useMemo(() => groups.find((g) => g.id === selectedId) ?? null, [groups, selectedId])
  // The card for the group being edited renders from `draft`, so every keystroke
  // in the grid below updates the sentence above — which reads as "applied".
  // Nothing is, until Save. Comparing against what is stored is the only way to
  // know whether clicking another card would throw work away.
  const dirty = !!draft && !!stored && JSON.stringify(draft) !== JSON.stringify(stored)

  const selectGroup = (id: string): void => {
    if (id === selectedId) return
    if (dirty) return setPendingId(id)
    setSelectedId(id)
  }

  const selectGroupRef = useRef(selectGroup)
  useEffect(() => {
    selectGroupRef.current = selectGroup
  })

  // Was window.prompt(), which Electron does not implement: the button threw
  // and nothing happened at all. Naming it in place also puts the new group's
  // settings on screen the moment it exists.
  const createGroup = async (): Promise<void> => {
    const name = (newName ?? '').trim()
    if (!name) return
    try {
      const g = await window.pmfOps?.aiPolicy.createGroup(name)
      if (!g) throw new Error(t('ai.accessGroups.noGroupBack'))
      setNewName(null)
      load()
      // The group exists either way — the IPC has already returned — so this is
      // only about whether to jump to it now. Jumping unconditionally was the
      // third way to lose unsaved edits, after the card click and the deep link.
      if (dirty) {
        setPendingId(g.id)
        toast(t('ai.accessGroups.createdNotOpen', { name: g.name }), 'ok')
      } else {
        setSelectedId(g.id)
        // Deliberately not "created, you're done": a new group is not empty, it
        // arrives with defaults, and the summary showing them is right below.
        toast(t('ai.accessGroups.created', { name: g.name }), 'ok')
      }
    } catch (err) {
      toast(t('ai.accessGroups.notCreated', { name, error: err instanceof Error ? err.message : String(err) }), 'error', {
        label: t('ai.security.tryAgain'),
        run: () => void createGroup()
      })
    }
  }

  const saveGroup = async (): Promise<boolean> => {
    if (!draft) return false
    try {
      await window.pmfOps?.aiPolicy.saveGroup(draft)
      toast(t('ai.accessGroups.saved', { name: draft.name }), 'ok')
      load()
      return true
    } catch (err) {
      // Reload so the editor shows what is actually stored — leaving unsaved
      // edits on screen next to a failure reads as if they took effect.
      load()
      toast(t('ai.accessGroups.notSaved', { name: draft.name, error: err instanceof Error ? err.message : String(err) }), 'error', {
        label: t('ai.security.tryAgain'),
        run: () => void saveGroup()
      })
      return false
    }
  }

  // Takes id and name rather than reading `draft`, because the retry runs after
  // a reload that may already have dropped the group from the list — see the
  // divergence the catch below describes.
  const deleteGroupById = async (id: string, name: string): Promise<void> => {
    try {
      const result = await window.pmfOps?.aiPolicy.deleteGroup(id)
      // No bridge means nothing was deleted. `result && !result.ok` read that
      // as success and toasted "Deleted X" over a call that never happened.
      if (!result) throw new Error(t('ai.accessGroups.unavailable'))
      if (!result.ok) {
        toast(result.error ?? t('ai.accessGroups.couldNotDelete', { name }), 'error')
        return
      }
      setSelectedId(null)
      setPendingId(null)
      load()
      // Deleting a group is not neutral: everything assigned to it drops to No AI
      // Access, which the user finds out about later as agents being refused.
      toast(t('ai.accessGroups.deleted', { name }), 'ok', {
        label: t('ai.accessGroups.reviewAssignments'),
        run: showAssignments
      })
    } catch (err) {
      // The only mutation on this screen that had no catch. policyStore.deleteGroup
      // removes the group from its cached state BEFORE write() throws, so an
      // EACCES or ENOSPC leaves main's memory and the file on disk disagreeing:
      // reloading now shows the group gone, and restarting brings it back. Say
      // that, rather than letting the user discover it a week later.
      load()
      toast(
        t('ai.accessGroups.notDeleted', { name, error: err instanceof Error ? err.message : String(err) }),
        'error',
        { label: t('ai.security.tryAgain'), run: () => void deleteGroupById(id, name) }
      )
    }
  }

  const deleteGroup = async (): Promise<void> => {
    if (!draft) return
    const ok = await confirmAction({
      title: t('common.confirmDelete.title', { name: draft.name }),
      message: t('ai.accessGroups.confirmDelete'),
      confirmLabel: t('common.delete')
    })
    if (ok) await deleteGroupById(draft.id, draft.name)
  }

  const pendingName = groups.find((g) => g.id === pendingId)?.name ?? t('ai.accessGroups.anotherGroup')
  const switchTo = (id: string): void => {
    setPendingId(null)
    setSelectedId(id)
  }

  return (
    <div className="settings-section">
      <div className="ag-section-head">
        <h2>{t('nav.ai.groups')}</h2>
        <button className="btn sm" onClick={() => setNewName('')}>
          <Plus size={13} /> {t('ai.accessGroups.newGroup')}
        </button>
      </div>
      <div className="sub" title={t('ai.accessGroups.introTip')}>
        {t('ai.accessGroups.intro')}
      </div>

      {newName !== null && (
        <div className="ag-new">
          <input
            className="input"
            autoFocus
            placeholder={t('ai.accessGroups.namePlaceholder')}
            aria-label={t('ai.accessGroups.nameNew')}
            title={t('ai.accessGroups.nameNewDesc')}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createGroup()
              if (e.key === 'Escape') setNewName(null)
            }}
          />
          <button className="btn sm primary" disabled={!newName.trim()} onClick={() => void createGroup()}>
            {t('ai.accessGroups.create')}
          </button>
          <button className="icon-btn" aria-label={t('common.cancel')} onClick={() => setNewName(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {pendingId && draft && (
        // Switching used to reset the draft from `groups` with no check at all,
        // and the list has been showing the edits the whole time, which reads
        // as "saved". Losing them silently on the next click is the one
        // outcome this screen cannot afford.
        <div className="ag-alert ag-pending">
          <TriangleAlert size={13} />
          <span className="grow" title={t('ai.accessGroups.unsavedDesc', { name: pendingName })}>
            {t('ai.accessGroups.unsaved', { name: draft.name })}
          </span>
          <button
            className="btn sm primary"
            onClick={() => {
              const to = pendingId
              void saveGroup().then((ok) => ok && switchTo(to))
            }}
          >
            <Save size={13} /> {t('ai.accessGroups.saveAndSwitch')}
          </button>
          <button className="btn sm danger" onClick={() => switchTo(pendingId)}>
            {t('ai.accessGroups.discard')}
          </button>
          <button className="btn sm" onClick={() => setPendingId(null)}>
            {t('ai.accessGroups.keepEditing')}
          </button>
        </div>
      )}

      <div className="ag-layout">
        <div className="ag-list" role="list">
          {groups.map((g) => (
            <GroupListItem
              key={g.id}
              group={g}
              // The group being edited reads from the draft, so its counts
              // answer "what did that change do" before anything is saved.
              summary={summariseAccessGroup(draft?.id === g.id ? draft : g)}
              selected={selectedId === g.id}
              dirty={dirty && draft?.id === g.id}
              onSelect={() => selectGroup(g.id)}
            />
          ))}
        </div>
        {draft ? (
          <GroupEditor
            group={draft}
            summary={summariseAccessGroup(draft)}
            dirty={dirty}
            onChange={setDraft}
            onSave={saveGroup}
            onDelete={deleteGroup}
          />
        ) : (
          <div className="ag-editor s-desc">{t('ai.accessGroups.pickToEdit')}</div>
        )}
      </div>

      <TierMatrix groups={groups} />

      <ServerAssignment groups={groups} />
    </div>
  )
}
