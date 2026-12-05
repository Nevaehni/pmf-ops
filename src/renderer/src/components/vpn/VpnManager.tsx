import { useState } from 'react'
import { Globe, GripVertical, Plus } from 'lucide-react'
import { clsx } from '../../lib/format'
import { EmptyState } from '../common/EmptyState'
import { FoundProfilesBanner } from './FoundProfilesBanner'
import { MenuButton } from '../common/MenuButton'
import { useApp, useWorkspaceVpns } from '../../store/app'
import { useVpnProfiles } from './useVpnProfiles'
import { isReverseProxyKind } from '../../../../shared/vpn'
import { toast } from '../../store/toast'
import type { VpnProfile } from '../../types'
import { useT } from '../../lib/i18n'

/** WireGuard and OpenVPN profiles. frp lives next door in `FrpManager`: it is
 *  the same subsystem but the opposite direction of travel, and the two lists
 *  stacked in one scrolling column were how frp ended up below the fold. */
export function VpnManager(): React.JSX.Element {
  const t = useT()
  // Everything that is not a reverse proxy. See isReverseProxyKind for why the
  // two panels share one predicate rather than each spelling it out.
  const profiles = useWorkspaceVpns().filter((p) => !isReverseProxyKind(p.spec.kind))
  const { row, dialogs, importProfile } = useVpnProfiles()
  const upsertVpnProfile = useApp((s) => s.upsertVpnProfile)
  const activeId = useApp((s) => s.activeId)
  const hasTailscale = profiles.some((p) => p.spec.kind === 'tailscale')
  const reorderVpnProfiles = useApp((s) => s.reorderVpnProfiles)
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)

  /** Move `id` to where `target` is, and save that order. */
  const moveTo = (id: string, target: string): void => {
    if (id === target) return
    const ids = profiles.map((p) => p.id)
    const from = ids.indexOf(id)
    const to = ids.indexOf(target)
    if (from === -1 || to === -1) return
    ids.splice(from, 1)
    ids.splice(to, 0, id)
    reorderVpnProfiles(ids)
  }

  const handle = (p: VpnProfile, index: number): React.ReactNode => (
    <button
      className="icon-btn sm vpn-drag-handle"
      draggable
      title={t('vpn.manager.dragToReorder')}
      aria-label={t('vpn.manager.dragToReorder')}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', p.id)
        setDragId(p.id)
      }}
      onDragEnd={() => {
        setDragId(null)
        setOverId(null)
      }}
      // The keyboard way to do the same thing.
      onKeyDown={(e) => {
        const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
        const target = profiles[index + step]
        if (!step || !target) return
        e.preventDefault()
        moveTo(p.id, target.id)
      }}
    >
      <GripVertical size={14} />
    </button>
  )

  /**
   * Tailscale is ADDED, not imported.
   *
   * There is no file and nothing to fill in: the embedded node holds its own
   * state and its own login, and there is nothing for a form to carry. So the
   * whole creation flow is one button — a form would be a form with no fields.
   *
   * One per workspace, because the spec is `{ kind: 'tailscale' }` and carries
   * nothing to tell two of them apart — a second would describe the same thing
   * twice.
   */
  const addTailscale = (): void => {
    if (hasTailscale) {
      toast(t('vpn.manager.tailscaleExists'), 'ok')
      return
    }
    const profile: VpnProfile = {
      id: `vpn-${crypto.randomUUID()}`,
      workspaceId: activeId(),
      name: 'Tailscale',
      // Never on by default: starting it only reads status, but a profile that
      // starts itself is a profile that reports errors before the user has
      // looked at it.
      autoStart: false,
      spec: { kind: 'tailscale' }
    }
    upsertVpnProfile(profile)
    toast(t('vpn.manager.tailscaleAdded'), 'ok')
  }

  return (
    <div className="content">
      <div className="content-header">
        <div>
          <h1>{t('vpn.manager.title')}</h1>
          <div className="sub">{t('vpn.manager.subtitle')}</div>
        </div>
        <div className="spacer" />
        {/* One way in, like the other tabs, rather than three buttons that all
            start with "+". The empty state below still lays all three out. */}
        <MenuButton
          variant="primary"
          size="size-32"
          icon={<Plus size={15} />}
          label={t('vpn.manager.addVpn')}
          entries={[
            {
              label: t('vpn.manager.importWireguard'),
              detail: t('vpn.manager.importWireguardDetail'),
              onClick: () => importProfile('wireguard')
            },
            {
              label: t('vpn.manager.importOpenvpn'),
              detail: t('vpn.manager.importOpenvpnDetail'),
              onClick: () => importProfile('openvpn')
            },
            // Not "Import": there is no file. See addTailscale.
            {
              label: t('vpn.manager.addTailscale'),
              detail: hasTailscale ? t('vpn.manager.tailscaleExists') : t('vpn.manager.addTailscaleDetail'),
              disabled: hasTailscale,
              onClick: addTailscale
            }
          ]}
        />
      </div>

      {/* Above both the empty state and the list. A machine that already has
          OpenVPN set up is the case where the empty state is most wrong: it
          says "No VPN profiles" to somebody who has several, a few
          directories away. */}
      {/* The kind comes from the banner: it knows what it found, and the
          dialog shows one kind at a time, so opening the OpenVPN one for a
          WireGuard find showed an empty list. */}
      <FoundProfilesBanner onReview={(kind) => importProfile(kind)} onAddTailscale={addTailscale} />

      {profiles.length === 0 ? (
        <EmptyState
          icon={<Globe size={26} />}
          title={t('vpn.manager.emptyTitle')}
          message={t('vpn.manager.emptyMessage')}
          // Both, because the header offers both and the sentence above names
          // both. A single "Import WireGuard" button here was the only thing on
          // an OpenVPN user's first screen that looked like the way in, and it
          // was the wrong one — the header's second button is easy to miss when
          // there is a filled button in the middle of the pane.
          action={
            <div className="row" style={{ gap: 'var(--sp-2)' }}>
              <button className="btn primary" onClick={() => importProfile('wireguard')}>
                <Plus size={15} /> {t('vpn.manager.importWireguard')}
              </button>
              <button className="btn secondary size-32" onClick={() => importProfile('openvpn')}>
                <Plus size={15} /> {t('vpn.manager.importOpenvpn')}
              </button>
              <button className="btn secondary size-32" onClick={addTailscale}>
                <Plus size={15} /> {t('vpn.manager.addTailscale')}
              </button>
            </div>
          }
        />
      ) : (
        <div className="col" style={{ gap: 8, paddingBottom: 16 }}>
          {profiles.map((p, i) => (
            <div
              key={p.id}
              className={clsx('vpn-drag-row', dragId === p.id && 'dragging', overId === p.id && dragId !== p.id && 'dragover')}
              onDragOver={(e) => {
                if (!dragId) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (overId !== p.id) setOverId(p.id)
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (dragId) moveTo(dragId, p.id)
                setDragId(null)
                setOverId(null)
              }}
            >
              {row(p, { handle: profiles.length > 1 ? handle(p, i) : undefined })}
            </div>
          ))}
        </div>
      )}

      {dialogs}
    </div>
  )
}
