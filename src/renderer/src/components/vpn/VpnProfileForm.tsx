import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Plus,
  ScrollText,
  Trash2
} from 'lucide-react'
import { Modal } from '../common/Modal'
import { useApp } from '../../store/app'
import { toast } from '../../store/toast'
import { clsx } from '../../lib/format'
import { bridgeHas } from '../../lib/bridge'
import { withVaultUnlock } from '../../lib/withVaultUnlock'
import { isCidr, isWireGuardKey, parseVpnEndpoint, tailscaleHostname } from '../../../../shared/vpn'
import { userSuppliesEngine } from '../../../../shared/vpnEngines'
import type {
  FrpProxy,
  FrpSpec,
  OpenVpnAuthMode,
  OpenVpnSpec,
  TailscaleSpec,
  VpnListener,
  VpnProfile,
  VpnResult,
  VpnSpec,
  VpnValidationIssue,
  WireGuardPeer,
  WireGuardSpec
} from '../../types'
import { BindWarning } from './VpnStatusCard'
import { OvpnConfigEditor, type OvpnEditState } from './OvpnConfigEditor'
import { flushSave } from '../../store/persist'
import { vaultEntryIdsOf } from '../../store/vpnEditRequest'
import { FrpProxyEditor } from './FrpProxyEditor'
import { Switch } from '../common/Switch'
import { useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'
import type { MessageKey } from '../../../../shared/i18n'
import '../../styles/vpnForms.css'

/** A keypair that exists only in this form.
 *
 *  Generating or pasting a key used to write it to the vault on the spot, which
 *  meant opening the dialog, pressing Generate, and pressing Cancel left an
 *  entry behind that no profile referenced. Cancel has to mean cancel, so the
 *  pair is held here and written by `save()` or not at all. */
interface PendingKey {
  privateKey: string
  publicKey: string
}

const listStr = (a: string[] | undefined): string => (a ?? []).join(', ')
const parseList = (s: string): string[] =>
  s
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

/** Onto the clipboard, with a receipt. A key the user cannot tell they copied
 *  gets copied again, and the second attempt is the one that grabs the wrong
 *  field. */
function copyValue(receipt: string, value: string): void {
  if (!value) return
  window.pmfOps?.clipboard.write(value)
  toast(receipt, 'ok')
}

const KIND_SUBTITLE: Record<VpnProfile['spec']['kind'], MessageKey> = {
  wireguard: 'vpn.profileForm.kindWireguard',
  openvpn: 'vpn.profileForm.kindOpenvpn',
  frp: 'vpn.profileForm.kindFrp',
  tailscale: 'vpn.profileForm.kindTailscale',
  ngrok: 'vpn.profileForm.kindNgrok'
}

/** Which part of the form the caller wants the user standing in front of.
 *
 *  An error that says "open the profile" and then drops the user at the top of
 *  a long form has moved the search, not ended it. The failure already knows
 *  what is wrong, so it can say where. */
export type VpnFormFocus = 'binaryPath' | 'proxies'

interface VpnProfileFormProps {
  profile: VpnProfile
  onClose: () => void
  focus?: VpnFormFocus
}

/** States in which an engine is running on the settings it was started with. */
const RUNNING_STATES = new Set(['starting', 'authenticating', 'connected', 'degraded', 'reconnecting'])

/** JSON with sorted keys, so two specs built by different spreads compare equal
 *  when they say the same thing. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : val
  )
}

/**
 * How a saved change reaches a running engine.
 *
 * Nothing in main watches the profile: a running tunnel keeps the settings it
 * was started with until it is restarted (`vpnReload` in manager.ts, which is
 * a stop and a start for every engine but frp). frp alone can swap its proxy
 * set over the admin API without dropping the connection — and only the proxy
 * set: the server, transport, token and program are fixed when frpc spawns.
 */
function applyMode(before: VpnSpec, after: VpnSpec): 'reload' | 'restart' {
  if (before.kind !== 'frp' || after.kind !== 'frp') return 'restart'
  const fixed = (s: FrpSpec): unknown => {
    const { proxies: _p, visitors: _v, confirmations: _c, publicHost: _h, strippedDirectives: _s, ...rest } = s
    return rest
  }
  return canonical(fixed(before)) === canonical(fixed(after)) ? 'reload' : 'restart'
}

/** Restart (or, for an frp proxy change, reload) a running profile so a saved
 *  edit takes effect. Main starts from the profile on disk, so the store is
 *  flushed first. */
async function applyToRunning(
  id: string,
  name: string,
  kind: VpnSpec['kind'],
  mode: 'reload' | 'restart',
  t: ReturnType<typeof useT>
): Promise<void> {
  let r: VpnResult | undefined
  try {
    await flushSave()
    r = await withVaultUnlock(t('vpn.profileForm.applyUnlockReason', { name }), async () => {
      // `vpnReload` is already a stop and a start for every engine without a
      // reload of its own. frp has one, and it only swaps proxies, so a change
      // to anything else on an frp profile has to be a real restart.
      if (kind === 'frp' && mode === 'restart') {
        const stopped = await window.pmfOps?.vpn.stop(id)
        if (stopped && !stopped.ok) return stopped
        return window.pmfOps?.vpn.start(id)
      }
      return window.pmfOps?.vpn.reload(id)
    })
  } catch (e) {
    r = { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  if (r?.ok) {
    toast(t(mode === 'reload' ? 'vpn.profileForm.appliedLive' : 'vpn.profileForm.appliedRestart', { name }), 'ok')
    return
  }
  // The status stream reports an engine that went to `error` on its own; a
  // second toast with the same news would read as a second failure.
  if (useApp.getState().vpnStatuses[id]?.state === 'error') return
  toast(r?.error ?? t('vpn.profileForm.applyFailed', { name }), 'error')
}

export function VpnProfileForm({ profile, onClose, focus }: VpnProfileFormProps): React.JSX.Element {
  const t = useT()
  const upsertVpnProfile = useApp((s) => s.upsertVpnProfile)
  // "Edit New frp client" is what the title said for a profile being created.
  // The caller mints the profile before opening the form, so the honest test is
  // whether the store has seen this id yet.
  const isNew = useApp((s) => !s.vpns.some((v) => v.id === profile.id))
  const liveState = useApp((s) => s.vpnStatuses[profile.id]?.state)
  const running = !isNew && liveState !== undefined && RUNNING_STATES.has(liveState)
  const [draft, setDraft] = useState<VpnProfile>(profile)
  const [issues, setIssues] = useState<VpnValidationIssue[]>([])

  // validate() is pure and cheap in main — no process, no network — so it can
  // run while the user types. Debounced only enough to collapse a burst.
  useEffect(() => {
    if (!bridgeHas(window.pmfOps?.vpn as Record<string, unknown> | undefined, 'validate')) return
    let live = true
    const timer = setTimeout(() => {
      void window.pmfOps?.vpn.validate(draft.spec).then((v) => {
        if (live && v) setIssues(v.issues)
      })
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [draft.spec])

  // A keypair the user generated or pasted, held here until Save.
  //
  // It deliberately does not live on the spec. The spec is plain JSON that gets
  // persisted, and a private key has no business in it — that is the whole
  // reason the profile carries a `privateKeyRef` instead. Holding it in form
  // state means Cancel discards it the way Cancel discards every other edit.
  const [pendingKey, setPendingKey] = useState<PendingKey | null>(null)
  // An frp server token typed into the form, held until Save for the same
  // reason. The form used to say "add one to this profile's vault entry" and
  // offer no way to do it.
  const [pendingToken, setPendingToken] = useState('')
  const [saving, setSaving] = useState(false)

  // An edit of the stored .ovpn, open only once the user asks for it. Its
  // certificates and keys are held by main until Save or Cancel.
  const [ovpnEdit, setOvpnEdit] = useState<OvpnEditState | null>(null)
  const [ovpnError, setOvpnError] = useState<string | null>(null)
  const ovpnEditRef = useRef<OvpnEditState | null>(null)
  ovpnEditRef.current = ovpnEdit
  // Closing the form any way at all lets main forget the held blocks now
  // rather than at the session's timeout.
  useEffect(
    () => () => {
      const open = ovpnEditRef.current
      if (open) void window.pmfOps?.vpn.editCancel?.(open.editId)
    },
    []
  )

  /**
   * This machine's own name for a Tailscale node, held until Save.
   *
   * Like `pendingKey` and for the same reason: it does not live on the spec.
   * The spec syncs, and a tailnet hostname names ONE device — so a per-device
   * name in there would reach every paired machine and they would all register
   * under it. It is stored beside the node key in `vpn-state/`, which is a
   * separate write on a channel of its own, so Cancel has to discard it the way
   * Cancel discards every other edit.
   *
   * `''` is "no override", which is what makes the profile's name the default.
   */
  const [deviceName, setDeviceName] = useState('')
  // What main last told us, so Save writes only when the user actually changed
  // it — an unconditional write would rewrite the file on every Save and turn
  // "never set one" into a setting.
  const storedDeviceName = useRef<string>('')
  // A load that lands after the user has started typing must not overwrite
  // them. The window is milliseconds and the cost of losing the edit is that
  // the name silently reverts on Save.
  const deviceNameTouched = useRef(false)

  useEffect(() => {
    if (draft.spec.kind !== 'tailscale') return
    if (!bridgeHas(window.pmfOps?.vpn as Record<string, unknown> | undefined, 'deviceHostname')) {
      return
    }
    let live = true
    void window.pmfOps?.vpn.deviceHostname(profile.id).then((name) => {
      if (!live) return
      storedDeviceName.current = name ?? ''
      if (!deviceNameTouched.current) setDeviceName(name ?? '')
    })
    return () => {
      live = false
    }
  }, [profile.id, draft.spec.kind])

  // The validator runs in main against the spec, so it cannot know a key or a
  // token is sitting in this component waiting to be written. Left alone it
  // reports `private-key-missing`, which is an error, which disables Save — and
  // Save is precisely the thing that would store the key. Dropping those
  // issues while something is pending is what makes deferring the write
  // possible at all.
  const visible = useMemo(
    () =>
      issues.filter(
        (i) =>
          !(pendingKey && i.code === 'private-key-missing') &&
          !(pendingToken.trim() && i.code === 'auth-token-missing')
      ),
    [issues, pendingKey, pendingToken]
  )

  const byPath = useMemo(() => {
    const m: Record<string, VpnValidationIssue[]> = {}
    for (const i of visible) (m[i.path] ??= []).push(i)
    return m
  }, [visible])

  const blocking = visible.filter((i) => i.severity === 'error')
  const nameMissing = !draft.name.trim()
  const stripped = draft.spec.strippedDirectives ?? []

  const save = async (): Promise<void> => {
    if (blocking.length > 0 || nameMissing || saving) return
    const name = draft.name.trim()
    let spec = draft.spec

    // The one write this form performs, and only from here. `stageImportedSecrets`
    // by way of `wireguardKeygen` — the same road an imported key travels, so
    // there is still exactly one way a WireGuard private key enters the vault.
    //
    // Narrowed on `kind` rather than cast. Only the WireGuard field can set a
    // pending key, so a cast would be correct today and quietly wrong the day
    // another engine grows a generated secret — and it would be wrong by
    // reading a `privateKeyRef` off a spec that has no such field.
    if (pendingKey && spec.kind === 'wireguard') {
      const wg: WireGuardSpec = spec
      setSaving(true)
      try {
        const replaces = wg.privateKeyRef?.vaultEntryId
        const stored = await withVaultUnlock(t('vpn.profileForm.keyUnlockReason', { name }), () =>
          Promise.resolve(
            window.pmfOps?.vpn.wireguardKeygen({
              profileName: name,
              workspaceId: draft.workspaceId,
              privateKey: pendingKey.privateKey,
              // Released only once the replacement is written, so a profile is
              // never left pointing at an entry that no longer exists.
              ...(replaces ? { replaces } : {})
            })
          )
        )
        if (!stored?.ok || !stored.privateKeyRef) {
          // The form stays open with the key still held, so the user can fix
          // whatever went wrong and press Save again rather than losing it.
          toast(stored?.error ?? t('vpn.profileForm.keyNotSaved'), 'error')
          return
        }
        spec = { ...wg, privateKeyRef: stored.privateKeyRef }
      } finally {
        setSaving(false)
      }
    }

    // The frp server token, through the channel the guided setup uses. The old
    // entry is released only when nothing else on this profile points at it:
    // an imported frpc.toml keeps proxy secrets in the same entry as its token,
    // and replacing the token must not take those with it.
    if (spec.kind === 'frp' && spec.auth.method === 'token' && pendingToken.trim()) {
      const frp: FrpSpec = spec
      setSaving(true)
      try {
        const old = frp.auth.tokenRef?.vaultEntryId
        const othersUse = old
          ? vaultEntryIdsOf({ ...frp, auth: { ...frp.auth, tokenRef: undefined } }).includes(old)
          : true
        const stored = await withVaultUnlock(t('vpn.profileForm.tokenUnlockReason', { name }), () =>
          Promise.resolve(
            window.pmfOps?.vpn.frpToken({
              profileName: name,
              workspaceId: draft.workspaceId,
              token: pendingToken.trim(),
              ...(old && !othersUse ? { replaces: old } : {})
            })
          )
        )
        if (!stored?.ok || !stored.tokenRef) {
          toast(stored?.error ?? t('vpn.profileForm.tokenNotSaved'), 'error')
          return
        }
        spec = { ...frp, auth: { ...frp.auth, tokenRef: stored.tokenRef } }
      } finally {
        setSaving(false)
      }
    }

    // The configuration itself, when it was edited. Committed before the
    // profile is saved, because the commit is what produces the new spec: main
    // puts the certificates and keys back, runs the same sanitiser an import
    // gets, and stores the result as a new vault entry. The old entry is
    // deleted only once the profile points away from it (see edit.ts).
    let replacedEntry: string | undefined
    if (spec.kind === 'openvpn' && ovpnEdit && ovpnEdit.text !== ovpnEdit.original) {
      const current: OpenVpnSpec = spec
      setSaving(true)
      setOvpnError(null)
      try {
        const r = await withVaultUnlock(t('vpn.configEditor.unlockReason', { name }), () =>
          Promise.resolve(
            window.pmfOps?.vpn.editCommit(ovpnEdit.editId, name, draft.workspaceId, ovpnEdit.text)
          )
        )
        if (!r) return
        if (!r.ok) {
          setOvpnError(r.error)
          return
        }
        const next = r.spec as OpenVpnSpec
        const saved = profile.spec.kind === 'openvpn' ? profile.spec : undefined
        spec = {
          ...next,
          // The form's own settings are the user's, not the file's: an auth
          // mode recorded on the profile that differs from the saved one wins
          // over what the file implies, and the default route is never taken
          // because a file asked.
          authMode: saved && current.authMode !== saved.authMode ? current.authMode : next.authMode,
          redirectGateway: current.redirectGateway,
          ...(current.binaryPath ? { binaryPath: current.binaryPath } : {}),
          ...(current.sourcePath ? { sourcePath: current.sourcePath } : {})
        }
        replacedEntry = r.replacedVaultEntryId
        setOvpnEdit(null)
        if (r.stripped.length > 0) {
          toast(t('vpn.configEditor.strippedNotice', { count: r.stripped.length }), 'info')
        }
      } catch (e) {
        setOvpnError(e instanceof Error ? e.message : String(e))
        return
      } finally {
        setSaving(false)
      }
    }

    // The per-device name, which is a separate write to a separate store —
    // `vpn-state/`, not the profile. Before `upsertVpnProfile`, because a
    // refusal here has to leave the form open with the field still holding
    // what the user typed; closing first would discard it silently.
    let deviceNameChanged = false
    if (spec.kind === 'tailscale' && deviceName.trim() !== storedDeviceName.current) {
      const res = await window.pmfOps?.vpn.setDeviceHostname(
        draft.id,
        deviceName.trim() || undefined
      )
      if (res && !res.ok) {
        toast(res.error ?? t('vpn.profileForm.deviceNameNotSaved'), 'error')
        return
      }
      storedDeviceName.current = deviceName.trim()
      deviceNameChanged = true
    }

    upsertVpnProfile({ ...draft, name, spec })
    if (replacedEntry && spec.kind === 'openvpn' && spec.configRef.vaultEntryId !== replacedEntry) {
      const gone = replacedEntry
      void Promise.resolve()
        .then(flushSave)
        .then(() => window.pmfOps?.vpn.deleteSecrets(gone))
        .catch(() => undefined)
    }

    // A running engine keeps the settings it started with: nothing in main
    // reapplies a saved profile. Saying "saved" and leaving it there was the
    // form promising a change the tunnel was not going to make.
    const status = useApp.getState().vpnStatuses[draft.id]
    const stillRunning = !isNew && status !== undefined && RUNNING_STATES.has(status.state)
    const changed = deviceNameChanged || canonical(spec) !== canonical(profile.spec)
    if (stillRunning && changed) {
      const mode = applyMode(profile.spec, spec)
      const id = draft.id
      toast(
        t(mode === 'reload' ? 'vpn.profileForm.savedApplyLive' : 'vpn.profileForm.savedNeedsRestart', { name }),
        'info',
        {
          label: t(mode === 'reload' ? 'vpn.profileForm.applyNow' : 'vpn.profileForm.reconnectNow'),
          run: () => void applyToRunning(id, name, spec.kind, mode, t)
        },
        { key: `vpn-apply-${id}` }
      )
    } else {
      toast(t('vpn.profileForm.saved', { name }), 'ok')
    }
    onClose()
  }

  const setSpec = <T extends VpnProfile['spec']>(spec: T): void => setDraft((d) => ({ ...d, spec }))

  return (
    <Modal
      title={
        isNew
          ? t('vpn.profileForm.titleNew', { kind: t(KIND_SUBTITLE[draft.spec.kind]) })
          : draft.name
            ? t('vpn.profileForm.titleEdit', { name: draft.name })
            : t('vpn.profileForm.titleEditUnnamed')
      }
      subtitle={t(KIND_SUBTITLE[draft.spec.kind])}
      size="lg"
      onClose={onClose}
      footerNote={<SaveSummary blocking={blocking} nameMissing={nameMissing} running={running} />}
      // The commit through the Modal's own slot: composing Cancel here as well
      // put two Cancel buttons in the footer, one each side of Save.
      confirm={{
        label: saving ? t('common.saving') : t('common.save'),
        disabled: blocking.length > 0 || nameMissing || saving,
        onClick: () => void save()
      }}
    >
      <div className="vpnf">
        {running && (
          <div className="vpnf-note" role="note">
            <Info size={14} />
            <span>
              {t(
                draft.spec.kind === 'frp'
                  ? 'vpn.profileForm.runningNoteFrp'
                  : 'vpn.profileForm.runningNote'
              )}
            </span>
          </div>
        )}

        <Section title={t('vpn.profileForm.sectionGeneral')}>
          <div className="vpnf-grid">
            <FormField
              label={t('vpn.profileForm.name')}
              required
              error={nameMissing ? t('vpn.profileForm.nameMissing') : null}
              errorPath="name"
            >
              <input
                className="input"
                value={draft.name}
                aria-invalid={nameMissing || undefined}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              />
            </FormField>
            <Toggle
              checked={draft.autoStart}
              onChange={(v) => setDraft((d) => ({ ...d, autoStart: v }))}
              label={t('vpn.profileForm.autoStart')}
              hint={t('vpn.profileForm.autoStartHint')}
            />
          </div>
        </Section>

        {draft.spec.kind === 'wireguard' && (
          <WireGuardFields
            spec={draft.spec}
            issue={byPath}
            onChange={setSpec}
            pending={pendingKey}
            onPending={setPendingKey}
          />
        )}
        {draft.spec.kind === 'openvpn' && (
          <OpenVpnFields
            spec={draft.spec}
            issue={byPath}
            onChange={setSpec}
            focus={focus}
            editingConfig={!!ovpnEdit}
            editor={
              <OvpnConfigEditor
                profile={profile}
                edit={ovpnEdit}
                onEdit={(e) => {
                  setOvpnEdit(e)
                  setOvpnError(null)
                }}
                error={ovpnError}
              />
            }
          />
        )}
        {draft.spec.kind === 'frp' && (
          <FrpFields
            spec={draft.spec}
            issue={byPath}
            onChange={setSpec}
            focus={focus}
            pendingToken={pendingToken}
            onPendingToken={setPendingToken}
          />
        )}
        {draft.spec.kind === 'tailscale' && (
          <TailscaleFields
            spec={draft.spec}
            issue={byPath}
            onChange={setSpec}
            deviceName={deviceName}
            onDeviceName={(v) => {
              deviceNameTouched.current = true
              setDeviceName(v)
            }}
          />
        )}

        {stripped.length > 0 && (
          // Kept reachable from the profile, not only from the import modal:
          // "why does this profile not set my DNS" is a question asked months
          // after the modal that answered it was closed.
          <details className="disclosure">
            <summary className="disclosure-head">
              <ChevronRight size={13} className="chev" />
              <ScrollText size={13} />
              {t('vpn.profileForm.strippedSummary', { count: stripped.length })}
            </summary>
            <div className="disclosure-body">
              {stripped.map((d, i) => (
                <div key={`${d.directive}-${i}`} className="vpnf-stripped">
                  <code className={clsx('mono', d.severity === 'rejected' ? 'vpnf-danger' : 'vpnf-warn-text')}>
                    {d.directive}
                  </code>
                  <span className="field-hint">{d.reason}</span>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </Modal>
  )
}

// --------------------------------------------------------------- the footer

/** Where the field for a validation path is on screen: the message itself if a
 *  field rendered it, else the card that owns the path (`peers[1]`,
 *  `proxies[0]`), whichever is the most specific. */
function locate(path: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>('[data-vpnf-issue]')) {
    if (el.dataset.vpnfIssue === path) return el
  }
  let best: HTMLElement | null = null
  let bestLen = -1
  for (const el of document.querySelectorAll<HTMLElement>('[data-vpnf-scope]')) {
    const scope = el.dataset.vpnfScope ?? ''
    if ((path === scope || path.startsWith(`${scope}.`) || path.startsWith(`${scope}[`)) && scope.length > bestLen) {
      best = el
      bestLen = scope.length
    }
  }
  return best
}

function jumpTo(path: string): void {
  const el = locate(path)
  if (!el) return
  // A collapsed section hides its fields; open it before scrolling to one.
  const closed = el.closest('details')
  if (closed && !closed.open) closed.open = true
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  const field = el.closest('.field, [data-vpnf-scope]')
  field?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')?.focus({
    preventScroll: true
  })
}

/**
 * Why Save is disabled, next to Save.
 *
 * Every blocking problem is counted here, and the first few are named and
 * take you to their field. A disabled Save must never be the only signal, and
 * an error the user cannot find is one they cannot fix: several the validator
 * reports (`dns[0]`, `proxies[0].plugin.name`) live in sections that may be
 * collapsed or scrolled away.
 */
function SaveSummary({
  blocking,
  nameMissing,
  running
}: {
  blocking: VpnValidationIssue[]
  nameMissing: boolean
  running: boolean
}): React.JSX.Element | null {
  const t = useT()
  const items: { key: string; path: string; message: string }[] = []
  if (nameMissing) items.push({ key: 'name', path: 'name', message: t('vpn.profileForm.nameMissing') })
  for (const i of blocking) items.push({ key: `${i.path}:${i.code}`, path: i.path, message: i.message })

  if (items.length === 0) {
    if (!running) return null
    return <span className="vpnf-summary-ok">{t('vpn.profileForm.footerRunning')}</span>
  }
  const shownItems = items.slice(0, 3)
  const more = items.length - shownItems.length
  return (
    <span className="vpnf-summary" aria-live="polite">
      <span className="vpnf-summary-head">
        <AlertTriangle size={12} />
        {t('vpn.profileForm.cannotSave', { count: items.length })}
      </span>
      {shownItems.map((i) => (
        <button key={i.key} type="button" className="vpnf-summary-item" onClick={() => jumpTo(i.path)}>
          {i.message}
        </button>
      ))}
      {more > 0 && <span className="vpnf-summary-more">{t('vpn.profileForm.moreProblems', { count: more })}</span>}
    </span>
  )
}

// ---------------------------------------------------------------- shared bits

/** The host platform, or null until the round trip lands.
 *
 *  Several fields read differently depending on what PMF Ops ships here, and
 *  a wrong answer during the first frame is worse than a vague one, so callers
 *  are expected to treat null as "not yet known" rather than as a platform. */
function usePlatform(): NodeJS.Platform | null {
  const [platform, setPlatform] = useState<NodeJS.Platform | null>(null)
  useEffect(() => {
    let live = true
    void window.pmfOps?.platform().then((p) => {
      if (live) setPlatform(p)
    })
    return () => {
      live = false
    }
  }, [])
  return platform
}

/** Why system mode cannot be chosen here, or null when it can.
 *
 *  Kept in one place so the wording matches what the driver actually throws —
 *  a form that offers a mode the engine refuses is worse than one that never
 *  offered it. */
function useSystemModeBlocked(): string | null {
  const t = useT()
  const platform = usePlatform()
  if (platform !== 'darwin') return null
  return t('vpn.profileForm.systemModeBlocked')
}

/** A titled group of fields. */
function Section({
  title,
  description,
  actions,
  children,
  sectionRef
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
  sectionRef?: React.Ref<HTMLElement>
}): React.JSX.Element {
  return (
    <section className="vpnf-section" ref={sectionRef}>
      <div className="vpnf-section-head">
        <div className="vpnf-section-heading">
          <h3 className="vpnf-section-title">{title}</h3>
          {description && <p className="vpnf-section-desc">{description}</p>}
        </div>
        {actions && <div className="vpnf-section-actions">{actions}</div>}
      </div>
      {children}
    </section>
  )
}

/** Settings most people never touch, collapsed until they are wanted — or
 *  until something in them needs attention. */
function Advanced({
  defaultOpen,
  summary,
  children
}: {
  defaultOpen: boolean
  summary?: string
  children: ReactNode
}): React.JSX.Element {
  const t = useT()
  // Opened, never closed, by the form: `open` is fixed at mount so React does
  // not fold the section shut under the user the moment the field they are
  // clearing stops counting as "set", and a later problem inside it opens it.
  const ref = useRef<HTMLDetailsElement>(null)
  const [initial] = useState(defaultOpen)
  useEffect(() => {
    if (defaultOpen && ref.current) ref.current.open = true
  }, [defaultOpen])
  return (
    <details ref={ref} className="disclosure vpnf-advanced" open={initial || undefined}>
      <summary className="disclosure-head">
        <ChevronRight size={13} className="chev" />
        <span>{t('vpn.profileForm.sectionAdvanced')}</span>
        {summary && <span className="vpnf-advanced-summary">{summary}</span>}
      </summary>
      <div className="disclosure-body">
        <div className="vpnf-grid">{children}</div>
      </div>
    </details>
  )
}

type IssueMap = Record<string, VpnValidationIssue[]>

/** Issues at `at` itself, or nested beneath it — `dns[0]`, `auth.tokenRef`,
 *  `peers[0].allowedIps[2]`. An error sorts before a warning.
 *
 *  Matching is by **prefix**: exact matching meant a single bad DNS entry
 *  produced a blocking error that no field displayed — and `at="auth"`
 *  matched nothing at all, because the validator's paths are `auth.tokenRef`
 *  and `auth.method`. */
function matchIssues(at: string | string[], map: IssueMap): VpnValidationIssue[] {
  const roots = Array.isArray(at) ? at : [at]
  const out: VpnValidationIssue[] = []
  for (const [path, list] of Object.entries(map)) {
    if (roots.some((r) => path === r || path.startsWith(`${r}[`) || path.startsWith(`${r}.`))) out.push(...list)
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1))
}

/** What main said about a field, under the field. */
function IssueLines({ list }: { list: VpnValidationIssue[] }): React.JSX.Element | null {
  if (list.length === 0) return null
  return (
    <>
      {list.map((i) => (
        <span
          key={i.path + i.code}
          data-vpnf-issue={i.path}
          className={i.severity === 'error' ? 'field-error' : 'vpnf-warn'}
        >
          {i.message}
        </span>
      ))}
    </>
  )
}

/**
 * Label, control, then either what is wrong with it or one short line of help.
 *
 * Every field in the form goes through this so the order is always the same,
 * and so an error from main lands against the control it is about rather than
 * in a list somewhere else. A field whose validation path is `at` claims every
 * issue at or beneath that path.
 */
function FormField({
  label,
  at,
  issue,
  error,
  errorPath,
  hint,
  required,
  wide,
  as = 'label',
  actions,
  extra,
  children
}: {
  label: ReactNode
  at?: string | string[]
  issue?: IssueMap
  /** A problem this form found itself, rather than main. */
  error?: string | null
  errorPath?: string
  hint?: ReactNode
  required?: boolean
  wide?: boolean
  /** `div` for a field whose control is a group rather than one input. */
  as?: 'label' | 'div'
  actions?: ReactNode
  /** Local warnings, shown after main's. */
  extra?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const t = useT()
  const list = at && issue ? matchIssues(at, issue) : []
  const hasError = !!error || list.some((i) => i.severity === 'error')
  const Tag = as
  return (
    <Tag className={clsx('field vpnf-field', wide && 'vpnf-wide')}>
      <span className="vpnf-label-row">
        <span className="field-label">
          {label}
          {required && <span className="field-req">{t('ui.field.required')}</span>}
        </span>
        {actions && <span className="vpnf-label-actions">{actions}</span>}
      </span>
      <span className={clsx('field-control', hasError && 'invalid')}>{children}</span>
      {error && (
        <span className="field-error" data-vpnf-issue={errorPath}>
          {error}
        </span>
      )}
      <IssueLines list={list} />
      {extra}
      {!hasError && hint && <span className="field-hint">{hint}</span>}
    </Tag>
  )
}

/** A switch with its label and a short line under it. The whole row is the
 *  label, so clicking the words toggles it too. */
function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
  tone,
  wide,
  children
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint?: ReactNode
  disabled?: boolean
  /** `warn` when ON is the choice with a consequence. */
  tone?: 'warn'
  wide?: boolean
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div className={clsx('vpnf-toggle-wrap', wide && 'vpnf-wide')}>
      <label className={clsx('vpnf-toggle', disabled && 'disabled')}>
        <Switch checked={checked} onChange={onChange} disabled={disabled} />
        <span className="vpnf-toggle-text">
          <span className={clsx('vpnf-toggle-label', tone === 'warn' && checked && 'vpnf-warn-text')}>
            {label}
          </span>
          {hint && <span className="field-hint">{hint}</span>}
        </span>
      </label>
      {children}
    </div>
  )
}

/** A checkbox that turns a blocking validation error into an accepted choice.
 *
 *  Deliberately a real `<input type="checkbox">` rather than the app's `.switch`
 *  span: this gates a decision with a security consequence, and it reads as an
 *  acknowledgement rather than as a setting. */
function Confirm({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
}): React.JSX.Element {
  return (
    <label className={clsx('vpnf-confirm', !checked && 'pending')}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

/** A value the form shows but does not edit. */
function ReadOnly({
  label,
  hint,
  wide,
  mono,
  children,
  at,
  issue
}: {
  label: string
  hint?: ReactNode
  wide?: boolean
  mono?: boolean
  children: ReactNode
  at?: string | string[]
  issue?: IssueMap
}): React.JSX.Element {
  return (
    <FormField as="div" label={label} hint={hint} wide={wide} at={at} issue={issue}>
      <span className={clsx('vpnf-value', mono && 'mono')}>{children}</span>
    </FormField>
  )
}

/** A local shape check next to the field, so a mistyped key is caught here
 *  rather than as a silent no-handshake ten seconds after Start. */
function Hint({ ok, when, text }: { ok: boolean; when: boolean; text: string }): React.JSX.Element | null {
  if (!when || ok) return null
  return <span className="vpnf-warn">{text}</span>
}

/** A number input's value as the spec wants it: empty is "not set". */
const numOrUndef = (v: string): number | undefined => (v.trim() === '' ? undefined : Number(v))

// ------------------------------------------------------------------ wireguard

interface WgProps {
  spec: WireGuardSpec
  issue: IssueMap
  onChange: (spec: WireGuardSpec) => void
  pending: PendingKey | null
  onPending: (p: PendingKey | null) => void
}

function WireGuardFields({ spec, issue, onChange, pending, onPending }: WgProps): React.JSX.Element {
  const t = useT()
  const systemModeBlocked = useSystemModeBlocked()
  const set = (patch: Partial<WireGuardSpec>): void => onChange({ ...spec, ...patch })
  const setPeer = (i: number, patch: Partial<WireGuardPeer>): void =>
    set({ peers: spec.peers.map((p, n) => (n === i ? { ...p, ...patch } : p)) })
  const userspace = spec.mode === 'userspace'
  // The local shape checks say what main's validator says, a beat sooner.
  // Once main has spoken about a field, one sentence is enough.
  const errored = (at: string): boolean => matchIssues(at, issue).some((i) => i.severity === 'error')

  const addPeer = (): void =>
    set({
      peers: [
        ...spec.peers,
        // 0.0.0.0/0 is refused outright in system mode (the validator's
        // `default-route-system-mode`), so seeding it there made every new
        // peer an error before the user had typed anything. Empty asks the
        // question instead of answering it wrongly.
        { publicKey: '', endpoint: '', allowedIps: userspace ? ['0.0.0.0/0'] : [] }
      ]
    })

  return (
    <>
      <Section title={t('vpn.profileForm.sectionInterface')}>
        <div className="vpnf-grid">
          <FormField
            as="div"
            wide
            label={t('vpn.profileForm.mode')}
            at="mode"
            issue={issue}
            hint={userspace ? t('vpn.profileForm.modeUserspaceShort') : t('vpn.profileForm.modeSystemShort')}
            extra={
              systemModeBlocked !== null && (
                // Next to the control, not in a tooltip: a disabled thing that
                // does not say why is just a dead end.
                <span className="vpnf-warn">{systemModeBlocked}</span>
              )
            }
          >
            <div className="segment vpnf-segment" role="radiogroup" aria-label={t('vpn.profileForm.mode')}>
              {(['userspace', 'system'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={spec.mode === m}
                  className={clsx('seg-btn', spec.mode === m && 'active')}
                  // System mode is refused outright on macOS. Leaving the button
                  // live meant it could be picked and saved, and only failed at
                  // Start — the choice looked supported right up to the moment
                  // it was not.
                  disabled={m === 'system' && systemModeBlocked !== null}
                  onClick={() => set({ mode: m })}
                >
                  {m === 'userspace' ? t('vpn.profileForm.modeUserspace') : t('vpn.profileForm.modeSystem')}
                </button>
              ))}
            </div>
          </FormField>

          <InterfaceKeyField spec={spec} issue={issue} pending={pending} onPending={onPending} />

          <FormField
            label={t('vpn.profileForm.addresses')}
            required
            at="addresses"
            issue={issue}
            hint={t('vpn.profileForm.addressesHint')}
            extra={
              <Hint
                when={spec.addresses.length > 0 && !errored('addresses')}
                ok={spec.addresses.every(isCidr)}
                text={t('vpn.profileForm.addressHint')}
              />
            }
          >
            <input
              className="input mono"
              placeholder="10.0.0.2/32, fd00::2/128"
              value={listStr(spec.addresses)}
              onChange={(e) => set({ addresses: parseList(e.target.value) })}
            />
          </FormField>

          <FormField
            label={t('vpn.profileForm.dns')}
            at="dns"
            issue={issue}
            hint={userspace ? t('vpn.profileForm.dnsHintUserspace') : t('vpn.profileForm.dnsHintSystem')}
          >
            <input
              className="input mono"
              placeholder="1.1.1.1"
              value={listStr(spec.dns)}
              onChange={(e) => set({ dns: parseList(e.target.value) })}
            />
          </FormField>
        </div>
      </Section>

      <Section
        title={t('vpn.profileForm.peers')}
        description={userspace ? t('vpn.profileForm.peersDescUserspace') : t('vpn.profileForm.peersDescSystem')}
        actions={
          <button type="button" className="btn sm" onClick={addPeer}>
            <Plus size={13} /> {t('vpn.profileForm.addPeer')}
          </button>
        }
      >
        {spec.peers.length === 0 && (
          <span className="field-hint" data-vpnf-scope="peers">
            {t('vpn.profileForm.noPeers')}
          </span>
        )}
        <IssueLines list={issue['peers'] ?? []} />
        {spec.peers.map((p, i) => (
          <div key={i} className="vpnf-card" data-vpnf-scope={`peers[${i}]`}>
            <div className="vpnf-card-head">
              <span className="vpnf-card-title">{t('vpn.profileForm.peerTitle', { n: i + 1 })}</span>
              <button
                type="button"
                className="icon-btn sm"
                title={t('vpn.profileForm.removePeer')}
                aria-label={t('vpn.profileForm.removePeer')}
                onClick={() => set({ peers: spec.peers.filter((_, n) => n !== i) })}
              >
                <Trash2 size={14} />
              </button>
            </div>
            <div className="vpnf-grid">
              <FormField
                wide
                required
                label={t('vpn.profileForm.peerPublicKey')}
                at={`peers[${i}].publicKey`}
                issue={issue}
                hint={
                  p.presharedKeyRef
                    ? t('vpn.profileForm.peerPublicKeyHintPsk')
                    : t('vpn.profileForm.peerPublicKeyHint')
                }
                extra={
                  <Hint
                    when={!!p.publicKey && !errored(`peers[${i}].publicKey`)}
                    ok={isWireGuardKey(p.publicKey)}
                    text={t('vpn.profileForm.keyShapeHint')}
                  />
                }
              >
                <input
                  className="input mono"
                  spellCheck={false}
                  placeholder={t('vpn.profileForm.peerKeyPlaceholder')}
                  value={p.publicKey}
                  onChange={(e) => setPeer(i, { publicKey: e.target.value.trim() })}
                />
              </FormField>
              <FormField
                required
                label={t('vpn.profileForm.peerEndpoint')}
                at={`peers[${i}].endpoint`}
                issue={issue}
                extra={
                  <Hint
                    when={!!p.endpoint && !errored(`peers[${i}].endpoint`)}
                    ok={parseVpnEndpoint(p.endpoint) !== null}
                    text={t('vpn.profileForm.endpointHint')}
                  />
                }
              >
                <input
                  className="input mono"
                  placeholder="vpn.example.com:51820"
                  value={p.endpoint}
                  onChange={(e) => setPeer(i, { endpoint: e.target.value.trim() })}
                />
              </FormField>
              <FormField
                label={t('vpn.profileForm.peerKeepalive')}
                at={`peers[${i}].persistentKeepalive`}
                issue={issue}
                hint={t('vpn.profileForm.peerKeepaliveHint')}
              >
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={65535}
                  placeholder="25"
                  value={p.persistentKeepalive ?? ''}
                  onChange={(e) => setPeer(i, { persistentKeepalive: numOrUndef(e.target.value) })}
                />
              </FormField>
              <FormField
                wide
                required
                label={t('vpn.profileForm.peerAllowedIps')}
                at={`peers[${i}].allowedIps`}
                issue={issue}
                hint={
                  userspace
                    ? t('vpn.profileForm.allowedIpsHintUserspace')
                    : t('vpn.profileForm.allowedIpsHintSystem')
                }
              >
                <input
                  className="input mono"
                  placeholder={t('vpn.profileForm.allowedIpsPlaceholder')}
                  value={listStr(p.allowedIps)}
                  onChange={(e) => setPeer(i, { allowedIps: parseList(e.target.value) })}
                />
              </FormField>
            </div>
          </div>
        ))}
      </Section>

      {userspace && (
        <ListenerFields listeners={spec.listeners} issue={issue} onChange={(listeners) => set({ listeners })} />
      )}

      <Advanced
        defaultOpen={spec.mtu !== undefined || matchIssues('mtu', issue).length > 0}
        summary={t('vpn.profileForm.advancedMtuSummary', { mtu: spec.mtu ?? 1420 })}
      >
        <FormField label={t('vpn.profileForm.mtu')} at="mtu" issue={issue} hint={t('vpn.profileForm.mtuHint')}>
          <input
            className="input"
            type="number"
            min={576}
            max={9000}
            placeholder="1420"
            value={spec.mtu ?? ''}
            onChange={(e) => set({ mtu: numOrUndef(e.target.value) })}
          />
        </FormField>
      </Advanced>
    </>
  )
}

// ------------------------------------------------------------ interface key

/** How long to leave a key alone before asking what its public half is. Longer
 *  than the validation debounce next door because this one spawns a process. */
const PUBKEY_DEBOUNCE_MS = 300

interface KeyFieldProps {
  spec: WireGuardSpec
  issue: IssueMap
  /** The pair the form is holding, if any. Written by Save, not by this field.
   *
   *  There is no `onChange` here, and its absence is the point: this field
   *  does not touch the spec. It reports a pair upwards and the form decides,
   *  on Save, whether a `privateKeyRef` comes into existence. */
  pending: PendingKey | null
  onPending: (p: PendingKey | null) => void
}

/**
 * The interface key: generate one, or paste one, and see the public half.
 *
 * The private key is a secret and the profile is plain JSON, so it never lives
 * on the spec — only a `privateKeyRef` into the vault does, exactly as an
 * imported profile's does.
 *
 * This field writes nothing. It mints, it derives, it hands the pair up to the
 * form, and the form writes it on Save through the same `stageImportedSecrets`
 * road an import travels. Cancel discards the key along with every other
 * unsaved edit, which is what Cancel is for.
 *
 * The public key is the whole point: it is what the server's `[Peer]` section
 * needs, or what the provider asks you to paste into their web form. So it is
 * shown in monospace with a copy button, and it updates live while a key is
 * being pasted.
 *
 * What is NOT here is the public key of a key already in the vault. The
 * renderer cannot read vault secrets, and adding a route so that it could —
 * just to display a value the user can also obtain by pasting the key back in —
 * would be a much worse trade than the sentence saying so.
 */
function InterfaceKeyField({ spec, issue, pending, onPending }: KeyFieldProps): React.JSX.Element {
  const t = useT()
  const [privateKey, setPrivateKey] = useState(pending?.privateKey ?? '')
  const [reveal, setReveal] = useState(false)
  const [publicKey, setPublicKey] = useState(pending?.publicKey ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const bridge = window.pmfOps?.vpn as Record<string, unknown> | undefined
  const canMint = bridgeHas(bridge, 'wireguardMint')
  const canDerive = bridgeHas(bridge, 'wireguardPublicKey')
  const shaped = isWireGuardKey(privateKey)
  const inVault = !!spec.privateKeyRef?.vaultEntryId
  // A usable key on screen that the form is not yet holding. Compared against
  // the pending pair rather than against the vault, because "will be saved" is
  // the state that matters and the vault has not been touched.
  const dirty = shaped && publicKey !== '' && publicKey !== pending?.publicKey

  // Live `wg pubkey` while the user pastes. Cheap enough to run on a settled
  // keystroke and the only way the field is worth having.
  useEffect(() => {
    if (!shaped || !canDerive) {
      setPublicKey('')
      return
    }
    let live = true
    const timer = setTimeout(() => {
      void window.pmfOps?.vpn.wireguardPublicKey(privateKey).then((r) => {
        if (!live) return
        setPublicKey(r?.ok && r.publicKey ? r.publicKey : '')
      })
    }, PUBKEY_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [privateKey, shaped, canDerive])

  /** Mint a fresh pair. Nothing is stored — the form writes it on Save. */
  const mint = async (): Promise<void> => {
    if (!canMint || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await window.pmfOps?.vpn.wireguardMint()
      if (!res?.ok || !res.privateKey || !res.publicKey) {
        setError(res?.error ?? t('vpn.profileForm.keyNotGenerated'))
        return
      }
      setPrivateKey(res.privateKey)
      setPublicKey(res.publicKey)
      // Not revealed on arrival: a freshly generated key on screen is a key on
      // screen, and the eye is right there for the moment it is wanted.
      setReveal(false)
      onPending({ privateKey: res.privateKey, publicKey: res.publicKey })
    } finally {
      setBusy(false)
    }
  }

  /** Take the key in the box. No IPC: its public half was already derived live
   *  by the effect above, which is the only thing adopting ever needed. */
  const adopt = (): void => {
    if (!shaped || publicKey === '') return
    setError(null)
    onPending({ privateKey, publicKey })
  }

  // One line saying what Save will do with the key, which is the question.
  const status = !canMint
    ? t('vpn.profileForm.keyHintCannotMint')
    : dirty
      ? inVault
        ? t('vpn.profileForm.stillUsesVaultKey')
        : t('vpn.profileForm.stillUsesNoKey')
      : pending !== null
        ? inVault
          ? t('vpn.profileForm.pendingReplaces')
          : t('vpn.profileForm.pendingSaves')
        : inVault
          ? t('vpn.profileForm.keyHintInVaultShort')
          : t('vpn.profileForm.keyHintNoneShort')

  return (
    <FormField
      as="div"
      wide
      required
      label={t('vpn.profileForm.privateKey')}
      at="privateKeyRef"
      issue={issue}
      error={error}
      hint={status}
      actions={
        <button type="button" className="btn sm" disabled={!canMint || busy} onClick={() => void mint()}>
          <KeyRound size={13} /> {t('vpn.profileForm.generateKeypair')}
        </button>
      }
      extra={
        <>
          <Hint when={privateKey !== ''} ok={shaped} text={t('vpn.profileForm.keyShapeHint')} />
          {dirty && (
            <div className="vpnf-inline-action">
              <button type="button" className="btn primary sm" disabled={busy} onClick={adopt}>
                {inVault ? t('vpn.profileForm.replaceStoredKey') : t('vpn.profileForm.useThisKey')}
              </button>
            </div>
          )}
          {publicKey !== '' && (
            // Monospace and copyable, because this is the value that leaves the
            // machine: it goes in the server's [Peer] section, or into the
            // provider's form.
            <div className="vpnf-pubkey">
              <span className="vpnf-pubkey-label">{t('vpn.profileForm.publicKey')}</span>
              <code className="mono selectable vpnf-pubkey-value">{publicKey}</code>
              <button
                type="button"
                className="icon-btn sm"
                title={t('vpn.profileForm.copyPublicKey')}
                aria-label={t('vpn.profileForm.copyPublicKey')}
                onClick={() => copyValue(t('vpn.profileForm.publicKeyCopied'), publicKey)}
              >
                <Copy size={14} />
              </button>
              <span className="field-hint vpnf-pubkey-hint">{t('vpn.profileForm.publicKeyHintShort')}</span>
            </div>
          )}
        </>
      }
    >
      <div className="vpnf-input-row">
        <input
          className="input mono"
          type={reveal ? 'text' : 'password'}
          spellCheck={false}
          autoComplete="off"
          aria-label={t('vpn.profileForm.privateKey')}
          placeholder={
            inVault ? t('vpn.profileForm.replaceKeyPlaceholder') : t('vpn.profileForm.pasteKeyPlaceholder')
          }
          value={privateKey}
          onChange={(e) => {
            const next = e.target.value.trim()
            setError(null)
            setPrivateKey(next)
            // Emptying the box drops the held key. Otherwise the form goes on
            // holding a pair the field no longer shows, and Save writes a key
            // the user has visibly deleted.
            if (next === '' && pending) onPending(null)
          }}
        />
        <button
          type="button"
          className="icon-btn sm"
          title={reveal ? t('vpn.profileForm.hidePrivateKey') : t('vpn.profileForm.showPrivateKey')}
          aria-label={reveal ? t('vpn.profileForm.hidePrivateKey') : t('vpn.profileForm.showPrivateKey')}
          onClick={() => setReveal((v) => !v)}
        >
          {reveal ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
        <button
          type="button"
          className="icon-btn sm"
          title={t('vpn.profileForm.copyPrivateKey')}
          aria-label={t('vpn.profileForm.copyPrivateKey')}
          disabled={!privateKey}
          onClick={() => copyValue(t('vpn.profileForm.privateKeyCopied'), privateKey)}
        >
          <Copy size={14} />
        </button>
      </div>
    </FormField>
  )
}

// ------------------------------------------------------------------ listeners

interface ListenerProps {
  listeners: VpnListener[]
  issue: IssueMap
  onChange: (l: VpnListener[]) => void
}

const LISTENER_LABEL: Record<VpnListener['kind'], MessageKey> = {
  socks5: 'vpn.profileForm.listenerSocks',
  http: 'vpn.profileForm.listenerHttp',
  forward: 'vpn.profileForm.listenerForward'
}

function ListenerFields({ listeners, issue, onChange }: ListenerProps): React.JSX.Element {
  const t = useT()
  const replace = (i: number, next: VpnListener): void => onChange(listeners.map((l, n) => (n === i ? next : l)))

  return (
    <Section
      title={t('vpn.profileForm.localListeners')}
      description={t('vpn.profileForm.listenersHint')}
      actions={
        <button
          type="button"
          className="btn sm"
          onClick={() => onChange([...listeners, { kind: 'socks5', bindHost: '127.0.0.1', bindPort: 1080 }])}
        >
          <Plus size={13} /> {t('vpn.profileForm.addListener')}
        </button>
      }
    >
      {listeners.length === 0 && <span className="field-hint">{t('vpn.profileForm.noListeners')}</span>}
      {listeners.map((l, i) => (
        <div key={i} className="vpnf-card" data-vpnf-scope={`listeners[${i}]`}>
          <div className="vpnf-card-head">
            <span className="vpnf-card-title">
              {t('vpn.profileForm.listenerTitle', { n: i + 1, kind: t(LISTENER_LABEL[l.kind]) })}
            </span>
            <button
              type="button"
              className="icon-btn sm"
              title={t('vpn.profileForm.removeListener')}
              aria-label={t('vpn.profileForm.removeListener')}
              onClick={() => onChange(listeners.filter((_, n) => n !== i))}
            >
              <Trash2 size={14} />
            </button>
          </div>
          <div className="vpnf-grid vpnf-grid-listener">
            <FormField label={t('vpn.profileForm.listenerKind')} at={`listeners[${i}].kind`} issue={issue}>
              <select
                className="input"
                value={l.kind}
                onChange={(e) => {
                  const kind = e.target.value as VpnListener['kind']
                  replace(
                    i,
                    kind === 'forward'
                      ? { kind, bindHost: l.bindHost, bindPort: l.bindPort, targetHost: '', targetPort: 0 }
                      : { kind, bindHost: l.bindHost, bindPort: l.bindPort }
                  )
                }}
              >
                <option value="socks5">SOCKS5</option>
                <option value="http">{t('vpn.profileForm.listenerHttp')}</option>
                <option value="forward">{t('vpn.profileForm.listenerForward')}</option>
              </select>
            </FormField>
            <FormField
              label={t('vpn.profileForm.listenerBindHost')}
              at={`listeners[${i}].bindHost`}
              issue={issue}
            >
              <input
                className="input mono"
                placeholder="127.0.0.1"
                value={l.bindHost}
                onChange={(e) => replace(i, { ...l, bindHost: e.target.value })}
              />
            </FormField>
            <FormField
              label={t('vpn.profileForm.listenerBindPort')}
              at={`listeners[${i}].bindPort`}
              issue={issue}
              hint={t('vpn.profileForm.listenerPortHint')}
            >
              <input
                className="input"
                type="number"
                min={0}
                max={65535}
                placeholder="1080"
                value={l.bindPort || ''}
                onChange={(e) => replace(i, { ...l, bindPort: Number(e.target.value) })}
              />
            </FormField>
            {l.kind === 'forward' && (
              <>
                {/* A Forward listener seeds an empty target host and port 0, so
                    these two are the errors a user is most likely to be staring
                    at — so they get fields of their own to appear against. */}
                <FormField
                  label={t('vpn.profileForm.listenerTargetHost')}
                  at={`listeners[${i}].targetHost`}
                  issue={issue}
                  wide
                >
                  <input
                    className="input mono"
                    placeholder={t('vpn.profileForm.targetHostPlaceholder')}
                    value={l.targetHost}
                    onChange={(e) => replace(i, { ...l, targetHost: e.target.value })}
                  />
                </FormField>
                <FormField
                  label={t('vpn.profileForm.listenerTargetPort')}
                  at={`listeners[${i}].targetPort`}
                  issue={issue}
                >
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={65535}
                    placeholder={t('vpn.profileForm.targetPortPlaceholder')}
                    value={l.targetPort || ''}
                    onChange={(e) => replace(i, { ...l, targetPort: Number(e.target.value) })}
                  />
                </FormField>
              </>
            )}
          </div>
          <BindWarning host={l.bindHost} what="listener" />
        </div>
      ))}
    </Section>
  )
}

// -------------------------------------------------------------------- openvpn

interface OvpnProps {
  spec: OpenVpnSpec
  issue: IssueMap
  onChange: (spec: OpenVpnSpec) => void
  focus?: VpnFormFocus
  /** The configuration editor is open, and lists the servers itself. */
  editingConfig?: boolean
  editor: ReactNode
}

const AUTH_LABEL: Record<OpenVpnAuthMode, MessageKey> = {
  none: 'vpn.profileForm.authNone',
  userpass: 'vpn.profileForm.authUserpass',
  'userpass-otp': 'vpn.profileForm.authUserpassOtp'
}

/**
 * OpenVPN.
 *
 * The sign-in method is SHOWN, not chosen. It used to be a select, and nothing
 * read the choice: openvpn asks for credentials when the configuration has an
 * `auth-user-pass` line, whatever the profile says, so picking "Certificate
 * only" changed a label and nothing else. It is read from the configuration at
 * import and on every configuration edit, which is where it is decided.
 */
function OpenVpnFields({ spec, issue, onChange, focus, editingConfig, editor }: OvpnProps): React.JSX.Element {
  const t = useT()
  const set = (patch: Partial<OpenVpnSpec>): void => onChange({ ...spec, ...patch })
  const platform = usePlatform()
  const stored = !!(spec.usernameRef || spec.passwordRef)
  const userSupplied = userSuppliesEngine('openvpn', platform)

  return (
    <>
      <Section title={t('vpn.profileForm.sectionServer')}>
        {!editingConfig && (
          <ReadOnly
            label={t('vpn.configEditor.servers')}
            hint={t('vpn.profileForm.remotesHint')}
            at="remotes"
            issue={issue}
          >
            {spec.remotes && spec.remotes.length > 0 ? (
              <span className="vpnf-list">
                {spec.remotes.map((r, i) => (
                  <span key={i} className="mono">
                    {r.host}:{r.port} <span className="faint">{r.proto}</span>
                  </span>
                ))}
              </span>
            ) : (
              <span className="faint">{t('vpn.profileForm.noRemotes')}</span>
            )}
          </ReadOnly>
        )}
        {editor}
      </Section>

      <Section title={t('vpn.profileForm.authentication')} description={t('vpn.profileForm.openvpnAuthDesc')}>
        <div className="vpnf-grid">
          <ReadOnly
            label={t('vpn.profileForm.signIn')}
            hint={t('vpn.profileForm.signInHint')}
            at="authMode"
            issue={issue}
          >
            {t(AUTH_LABEL[spec.authMode])}
          </ReadOnly>
          {spec.authMode !== 'none' && (
            <ReadOnly label={t('vpn.profileForm.credentials')}>
              {stored ? t('vpn.profileForm.storedInVault') : t('vpn.profileForm.askedOnConnect')}
            </ReadOnly>
          )}
          {(spec.staticChallenge || spec.authMode === 'userpass-otp') && (
            <ReadOnly label={t('vpn.profileForm.otpPrompt')} at="staticChallenge" issue={issue}>
              {spec.staticChallenge?.text || t('vpn.profileForm.otpPromptDefault')}
            </ReadOnly>
          )}
          {spec.keyPassphraseRef && (
            <ReadOnly label={t('vpn.profileForm.keyPassphrase')}>{t('vpn.profileForm.storedInVault')}</ReadOnly>
          )}
        </div>
      </Section>

      <Section title={t('vpn.profileForm.sectionRouting')}>
        <Toggle
          wide
          checked={!!spec.redirectGateway}
          onChange={(v) => set({ redirectGateway: v })}
          label={t('vpn.profileForm.fullTunnel')}
          tone="warn"
          // Main's `default-route` warning says what the ON hint says; the
          // hint alone, rather than the same sentence twice.
          hint={spec.redirectGateway ? t('vpn.profileForm.fullTunnelOn') : t('vpn.profileForm.fullTunnelOff')}
        />
        {spec.httpProxy && (
          <ReadOnly label={t('vpn.profileForm.httpProxy')} mono at="httpProxy" issue={issue}>
            {spec.httpProxy.host}:{spec.httpProxy.port}
          </ReadOnly>
        )}
      </Section>

      <Advanced
        defaultOpen={focus === 'binaryPath' || !!spec.binaryPath || matchIssues('binaryPath', issue).length > 0}
        summary={
          spec.binaryPath
            ? t('vpn.profileForm.engineSummaryCustom')
            : userSupplied
              ? t('vpn.profileForm.engineSummarySystem')
              : platform
                ? t('vpn.profileForm.engineSummaryBundled')
                : undefined
        }
      >
        <EngineBinaryField
          label={t('vpn.profileForm.openvpnProgram')}
          placeholder={t('vpn.profileForm.detectedAutomatically')}
          value={spec.binaryPath}
          onChange={(binaryPath) => set({ binaryPath })}
          focus={focus}
          issue={issue}
          // Which of these is true depends on whether we ship OpenVPN here, and
          // `shared/vpnEngines.ts` is the one place that knows. Deliberately not
          // phrased as "on Windows": the day another platform drops off that
          // list, naming the platform here would be the thing that goes stale.
          hint={
            userSupplied
              ? t('vpn.profileForm.binaryHintUserSuppliedShort')
              : platform
                ? t('vpn.profileForm.binaryHintBundledShort')
                : t('vpn.profileForm.binaryHintUnknown')
          }
        />
      </Advanced>
    </>
  )
}

/** Where a profile's engine program is, for the engines a user can supply.
 *  Opened from a "could not find …" failure, this is the field that answers
 *  it — so the caret is already in it, and the browser scrolls it into view
 *  for free. */
function EngineBinaryField(props: {
  label: string
  placeholder: string
  hint: string
  value: string | undefined
  onChange: (value: string | undefined) => void
  focus?: VpnFormFocus
  issue: IssueMap
}): React.JSX.Element {
  const t = useT()
  return (
    <FormField
      wide
      label={props.label}
      at="binaryPath"
      issue={props.issue}
      hint={
        <>
          {props.hint} {t('vpn.profileForm.notSynced')}
        </>
      }
    >
      <input
        className="input mono"
        placeholder={props.placeholder}
        autoFocus={props.focus === 'binaryPath'}
        spellCheck={false}
        value={props.value ?? ''}
        onChange={(e) => props.onChange(e.target.value || undefined)}
      />
    </FormField>
  )
}

// ------------------------------------------------------------------ tailscale

/**
 * Tailscale, which has almost nothing to configure — and that is the design.
 *
 * The node holds its own state and its own login; this profile is the app's
 * view of it. What IS worth exposing is the name it takes and whether to list
 * the tailnet's devices. Without a form for them a profile could be created and
 * then never changed, and `showPeers` could never be turned on at all.
 */
interface TailscaleProps {
  spec: TailscaleSpec
  issue: IssueMap
  onChange: (spec: TailscaleSpec) => void
  /** This machine's own name for the node. Not part of the spec — it is stored
   *  per device, so it is held and saved separately. */
  deviceName: string
  onDeviceName: (v: string) => void
}

function TailscaleFields({ spec, issue, onChange, deviceName, onDeviceName }: TailscaleProps): React.JSX.Element {
  const t = useT()
  const set = (patch: Partial<TailscaleSpec>): void => onChange({ ...spec, ...patch })
  // The same function the driver calls, so what this says is what `ts.up` gets.
  // Two fields where one wins is exactly the place a second implementation of
  // the rule would drift and start describing a node nobody has.
  const effective = tailscaleHostname(spec, deviceName)
  const overridden = effective !== spec.hostname
  return (
    <>
      <Section title={t('vpn.profileForm.sectionDevice')} description={t('vpn.profileForm.tailscaleIntroShort')}>
        <div className="vpnf-grid">
          <FormField
            label={t('vpn.profileForm.deviceNameShared')}
            at="hostname"
            issue={issue}
            hint={t('vpn.profileForm.deviceNameSharedHintShort')}
          >
            <input
              className="input"
              placeholder="pmf-ops"
              value={spec.hostname ?? ''}
              onChange={(e) => set({ hostname: e.target.value || undefined })}
            />
          </FormField>
          <FormField label={t('vpn.profileForm.deviceNameLocal')} hint={t('vpn.profileForm.deviceNameLocalHintShort')}>
            <input
              className="input"
              placeholder={spec.hostname ?? 'pmf-ops'}
              value={deviceName}
              onChange={(e) => onDeviceName(e.target.value)}
            />
          </FormField>
          {/* What the node will actually be called, spelled out. Two name
              fields where one wins is a question the user should not have to
              answer by starting the tunnel and looking at the admin console. */}
          <div className="vpnf-wide vpnf-effective">
            {effective ? (
              <Trans
                i18nKey={overridden ? 'vpn.profileForm.appearsAsOverridden' : 'vpn.profileForm.appearsAs'}
                values={{ name: effective }}
                components={{ code: <code className="mono" /> }}
              />
            ) : (
              t('vpn.profileForm.noDeviceName')
            )}
          </div>
        </div>
      </Section>

      <Section title={t('vpn.profileForm.sectionTailnet')}>
        <Toggle
          checked={spec.showPeers === true}
          onChange={(v) => set({ showPeers: v })}
          label={t('vpn.profileForm.showPeers')}
          hint={t('vpn.profileForm.showPeersHintShort')}
        />
      </Section>
    </>
  )
}

// ------------------------------------------------------------------------ frp

interface FrpProps {
  spec: FrpSpec
  issue: IssueMap
  onChange: (spec: FrpSpec) => void
  focus?: VpnFormFocus
  pendingToken: string
  onPendingToken: (v: string) => void
}

function FrpFields({ spec, issue, onChange, focus, pendingToken, onPendingToken }: FrpProps): React.JSX.Element {
  const t = useT()
  const set = (patch: Partial<FrpSpec>): void => onChange({ ...spec, ...patch })
  const setTransport = (patch: Partial<FrpSpec['transport']>): void =>
    set({ transport: { ...spec.transport, ...patch } })
  const confirm = (patch: Partial<NonNullable<FrpSpec['confirmations']>>): void =>
    set({ confirmations: { ...spec.confirmations, ...patch } })
  const platform = usePlatform()
  const [revealToken, setRevealToken] = useState(false)

  // The proxy list is below the server and transport fields, so a form opened
  // from "confirm what this exposes" starts scrolled past the checkbox it was
  // opened for. Once, on mount: re-running it while the user types would drag
  // the page back every keystroke.
  const proxiesRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focus === 'proxies') proxiesRef.current?.scrollIntoView({ block: 'center' })
  }, [focus])

  // Re-keys `proxies[3].localPort` to `localPort` for the row that owns it, so
  // the editor does not have to know its own index.
  const proxyIssues = (i: number): Record<string, string> => {
    const prefix = `proxies[${i}].`
    const out: Record<string, string> = {}
    for (const [path, list] of Object.entries(issue)) {
      if (path.startsWith(prefix)) out[path.slice(prefix.length)] = list[0].message
    }
    return out
  }

  const addProxy = (): void =>
    set({
      proxies: [
        ...spec.proxies,
        {
          name: `proxy-${spec.proxies.length + 1}`,
          type: 'tcp',
          localIp: '127.0.0.1',
          localPort: 0,
          acknowledgedExposure: false
        } satisfies FrpProxy
      ]
    })

  // The three choices validation refuses until they are confirmed. Each had a
  // blocking error and no control anywhere that could satisfy it, so a proxy
  // forwarding to another machine made the profile unsavable with nothing to
  // press. Offered whenever the profile actually makes that choice — or has
  // already confirmed it, so it can be taken back.
  const c = spec.confirmations ?? {}
  const needsLocalIp = spec.proxies.some((p) => p.localIp.trim() !== '' && p.localIp !== '127.0.0.1')
  const needsPlugins = spec.proxies.some((p) => !!p.plugin)
  const needsVisitorBind = spec.visitors.some((v) => v.bindAddr !== '127.0.0.1')
  const tokenStored = !!spec.auth.tokenRef
  const windowsFrpc = platform === 'win32'

  return (
    <>
      <Section title={t('vpn.profileForm.sectionServer')}>
        <div className="vpnf-grid vpnf-grid-host">
          <FormField label={t('vpn.profileForm.serverAddress')} required at="serverAddr" issue={issue}>
            <input
              className="input mono"
              placeholder="frp.example.com"
              value={spec.serverAddr}
              onChange={(e) => set({ serverAddr: e.target.value.trim() })}
            />
          </FormField>
          <FormField label={t('vpn.profileForm.serverPort')} required at="serverPort" issue={issue}>
            <input
              className="input"
              type="number"
              min={1}
              max={65535}
              placeholder="7000"
              value={spec.serverPort || ''}
              onChange={(e) => set({ serverPort: Number(e.target.value) })}
            />
          </FormField>
        </div>
        <div className="vpnf-grid">
          <FormField label={t('vpn.profileForm.transport')} at="transport.protocol" issue={issue}>
            <select
              className="input"
              value={spec.transport.protocol}
              onChange={(e) => setTransport({ protocol: e.target.value as FrpSpec['transport']['protocol'] })}
            >
              {(['tcp', 'kcp', 'quic', 'websocket', 'wss'] as const).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </FormField>
          <FormField
            label={t('vpn.profileForm.corporateProxy')}
            at="transport.proxyUrl"
            issue={issue}
            hint={t('vpn.profileForm.corporateProxyHint')}
          >
            <input
              className="input mono"
              placeholder="http://proxy:8080"
              value={spec.transport.proxyUrl ?? ''}
              onChange={(e) => setTransport({ proxyUrl: e.target.value || undefined })}
            />
          </FormField>
          <Toggle
            wide
            checked={spec.transport.tlsEnable}
            onChange={(v) => setTransport({ tlsEnable: v })}
            label={t('vpn.profileForm.tlsEnable')}
            hint={t('vpn.profileForm.tlsHint')}
          >
            {/* Turning TLS off is a blocking error unless it is confirmed. The
                confirmation is stored on the spec, so it satisfies validation
                at start time too rather than only in this form. */}
            {!spec.transport.tlsEnable && (
              <Confirm
                checked={c.allowPlaintextTransport === true}
                onChange={(v) => confirm({ allowPlaintextTransport: v })}
                label={t('vpn.profileForm.plaintextConfirm')}
              />
            )}
            <IssueLines list={matchIssues('transport.tlsEnable', issue)} />
          </Toggle>
          {/* PMF Ops ships no frpc anywhere (shared/vpnEngines.ts). On Windows
              nothing is detected at all — every place frp gets unzipped to is
              user-writable — so there the field is the only way in, and the
              placeholder must not promise detection. */}
          <EngineBinaryField
            label={t('vpn.profileForm.frpcBinary')}
            placeholder={windowsFrpc ? 'C:\\Tools\\frp\\frpc.exe' : t('vpn.profileForm.detectedAutomatically')}
            value={spec.binaryPath}
            onChange={(binaryPath) => set({ binaryPath })}
            focus={focus}
            issue={issue}
            hint={windowsFrpc ? t('vpn.profileForm.frpcBinaryHintWindowsShort') : t('vpn.profileForm.frpcBinaryHintShort')}
          />
        </div>
      </Section>

      <Section title={t('vpn.profileForm.authentication')}>
        <div className="vpnf-grid">
          {spec.auth.method === 'oidc' ? (
            <ReadOnly
              wide
              label={t('vpn.profileForm.authMethod')}
              hint={t('vpn.profileForm.oidcHint')}
              at="auth"
              issue={issue}
            >
              {t('vpn.profileForm.authOidc', {
                client: spec.auth.oidc?.clientId ?? t('vpn.profileForm.clientNotSet')
              })}
            </ReadOnly>
          ) : (
            <FormField
              wide
              label={t('vpn.profileForm.serverToken')}
              at="auth"
              issue={issue}
              hint={
                pendingToken.trim()
                  ? tokenStored
                    ? t('vpn.profileForm.tokenPendingReplaces')
                    : t('vpn.profileForm.tokenPendingSaves')
                  : tokenStored
                    ? t('vpn.profileForm.tokenInVaultHint')
                    : t('vpn.profileForm.tokenNoneHint')
              }
            >
              <div className="vpnf-input-row">
                <input
                  className="input mono"
                  type={revealToken ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    tokenStored
                      ? t('vpn.profileForm.tokenPlaceholderStored')
                      : t('vpn.profileForm.tokenPlaceholderNone')
                  }
                  value={pendingToken}
                  onChange={(e) => onPendingToken(e.target.value)}
                />
                <button
                  type="button"
                  className="icon-btn sm"
                  title={revealToken ? t('vpn.profileForm.hideToken') : t('vpn.profileForm.showToken')}
                  aria-label={revealToken ? t('vpn.profileForm.hideToken') : t('vpn.profileForm.showToken')}
                  onClick={() => setRevealToken((v) => !v)}
                >
                  {revealToken ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </FormField>
          )}
        </div>
      </Section>

      <Section
        title={t('vpn.profileForm.proxies')}
        description={t('vpn.profileForm.proxiesDesc')}
        sectionRef={proxiesRef}
        actions={
          <button type="button" className="btn sm" onClick={addProxy}>
            <Plus size={13} /> {t('vpn.profileForm.addProxy')}
          </button>
        }
      >
        {spec.proxies.length === 0 && <span className="field-hint">{t('vpn.profileForm.noProxies')}</span>}
        <IssueLines list={issue['proxies'] ?? []} />
        {spec.proxies.map((p, i) => (
          <div key={i} data-vpnf-scope={`proxies[${i}]`}>
            <FrpProxyEditor
              proxy={p}
              serverAddr={spec.serverAddr}
              issues={proxyIssues(i)}
              onChange={(next) => set({ proxies: spec.proxies.map((q, n) => (n === i ? next : q)) })}
              onRemove={() => set({ proxies: spec.proxies.filter((_, n) => n !== i) })}
            />
          </div>
        ))}
        {(needsLocalIp || c.allowNonLoopbackLocalIp) && (
          <Confirm
            checked={c.allowNonLoopbackLocalIp === true}
            onChange={(v) => confirm({ allowNonLoopbackLocalIp: v })}
            label={t('vpn.profileForm.confirmLocalIp')}
          />
        )}
        {(needsPlugins || c.allowProxyPlugins) && (
          <Confirm
            checked={c.allowProxyPlugins === true}
            onChange={(v) => confirm({ allowProxyPlugins: v })}
            label={t('vpn.profileForm.confirmPlugins')}
          />
        )}
      </Section>

      {spec.visitors.length > 0 && (
        <Section title={t('vpn.profileForm.visitors')} description={t('vpn.profileForm.visitorsDesc')}>
          {spec.visitors.map((v, i) => (
            <div key={i} className="vpnf-visitor" data-vpnf-scope={`visitors[${i}]`}>
              <span className="mono">
                {t('vpn.profileForm.visitorLine', {
                  name: v.name,
                  type: v.type,
                  server: v.serverName,
                  address: `${v.bindAddr}:${v.bindPort}`
                })}
              </span>
              <IssueLines list={matchIssues(`visitors[${i}]`, issue)} />
              <BindWarning host={v.bindAddr} what="visitor" />
            </div>
          ))}
          {(needsVisitorBind || c.allowNonLoopbackBindAddr) && (
            <Confirm
              checked={c.allowNonLoopbackBindAddr === true}
              onChange={(v) => confirm({ allowNonLoopbackBindAddr: v })}
              label={t('vpn.profileForm.confirmVisitorBind')}
            />
          )}
        </Section>
      )}

      <Advanced
        defaultOpen={
          spec.transport.poolCount !== undefined ||
          spec.transport.heartbeatIntervalSec !== undefined ||
          matchIssues(['transport.poolCount', 'transport.heartbeatIntervalSec'], issue).length > 0
        }
      >
        <FormField
          label={t('vpn.profileForm.poolCount')}
          at="transport.poolCount"
          issue={issue}
          hint={t('vpn.profileForm.poolCountHint')}
        >
          <input
            className="input"
            type="number"
            min={0}
            max={100}
            placeholder="1"
            value={spec.transport.poolCount ?? ''}
            onChange={(e) => setTransport({ poolCount: numOrUndef(e.target.value) })}
          />
        </FormField>
        <FormField
          label={t('vpn.profileForm.heartbeat')}
          at="transport.heartbeatIntervalSec"
          issue={issue}
          hint={t('vpn.profileForm.heartbeatHint')}
        >
          <input
            className="input"
            type="number"
            min={1}
            max={3600}
            placeholder="30"
            value={spec.transport.heartbeatIntervalSec ?? ''}
            onChange={(e) => setTransport({ heartbeatIntervalSec: numOrUndef(e.target.value) })}
          />
        </FormField>
      </Advanced>
    </>
  )
}
