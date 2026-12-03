import { useState } from 'react'
import { KeyRound, Lock, Globe, StickyNote, User, FileKey, Shield, Trash2, Database, BadgeCheck, ChevronRight } from 'lucide-react'
import { useVault } from '../../store/vault'
import { clsx } from '../../lib/format'
import { useApp, useViewIds } from '../../store/app'
import { colorVar } from '../layout/WorkspaceSwitcher'
import { useT } from '../../lib/i18n'
import {
  VAULT_CATEGORIES,
  vaultMatches,
  vaultEntriesFor,
  isSharedVaultEntry,
  vaultCategoryOf,
  vpnEngineOf,
  type VaultCategory,
  type VaultKind
} from '../../../../shared/vault'

const KIND_ICON: Record<VaultKind, React.ReactNode> = {
  login: <User size={13} className="faint" />,
  url: <Globe size={13} className="faint" />,
  key: <KeyRound size={13} className="faint" />,
  sshkey: <FileKey size={13} className="faint" />,
  note: <StickyNote size={13} className="faint" />,
  vpn: <Shield size={13} className="faint" />,
  database: <Database size={13} className="faint" />,
  certificate: <BadgeCheck size={13} className="faint" />
}

const VPN_ENGINE_LABEL: Record<string, string> = {
  openvpn: 'OpenVPN',
  wireguard: 'WireGuard',
  frp: 'frp',
  tailscale: 'Tailscale',
  ngrok: 'ngrok'
}

// Which categories are folded. A view preference, kept per machine.
const FOLDED_KEY = 'pmf-ops.vault.foldedCategories'

function readFolded(): VaultCategory[] {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? (v.filter((x) => typeof x === 'string') as VaultCategory[]) : []
  } catch {
    return []
  }
}

function writeFolded(v: VaultCategory[]): void {
  try {
    localStorage.setItem(FOLDED_KEY, JSON.stringify(v))
  } catch {
    /* a fold that is not remembered is still a fold */
  }
}

export function VaultSidebar(): React.JSX.Element {
  const t = useT()
  const unlocked = useVault((s) => s.unlocked)
  const entries = useVault((s) => s.entries)
  const selectedId = useVault((s) => s.selectedId)
  const select = useVault((s) => s.select)
  const remove = useVault((s) => s.deleteEntry)
  const query = useVault((s) => s.query)
  const setQuery = useVault((s) => s.setQuery)
  const activeWorkspaceId = useApp((s) => s.activeWorkspaceId)
  const viewIds = useViewIds()
  const workspaces = useApp((s) => s.workspaces)
  const [folded, setFolded] = useState<VaultCategory[]>(readFolded)
  const toggleFold = (c: VaultCategory): void =>
    setFolded((was) => {
      const next = was.includes(c) ? was.filter((x) => x !== c) : [...was, c]
      writeFolded(next)
      return next
    })

  if (!unlocked) {
    return (
      <div className="tree-section">
        <div className="faint" style={{ padding: '10px 12px', fontSize: 12, display: 'flex', gap: 6 }}>
          <Lock size={13} /> {t('vault.sidebar.locked')}
        </div>
      </div>
    )
  }

  // Entries belonging to this workspace, plus the shared ones. Hidden from
  // view, not cryptographically separated — the vault is still one encrypted
  // file under one master password, and SECURITY.md says so.
  // Every workspace on screen (see the switcher), with shared entries in a
  // group of their own when there is more than one.
  const multi = viewIds.length > 1
  const visible = multi
    ? entries.filter((e) => isSharedVaultEntry(e) || viewIds.includes(e.workspaceId ?? ''))
    : vaultEntriesFor(entries, activeWorkspaceId)
  const shown = visible.filter((e) => vaultMatches(e, query))
  const hiddenCount = entries.length - visible.length
  // One section per category, in a fixed order, and only the ones that have
  // something in them. With several workspaces on screen, each category
  // groups its entries by workspace.
  const sections = VAULT_CATEGORIES.map((c) => ({
    id: c.id,
    items: shown.filter((e) => vaultCategoryOf(e.kind) === c.id)
  })).filter((c) => c.items.length > 0)

  const row = (e: (typeof entries)[number]): React.JSX.Element => (
      <div
        key={e.id}
        className={clsx('tree-row', selectedId === e.id && 'active')}
        onClick={() => select(e.id)}
        title={e.url || e.username || e.name}
      >
        {KIND_ICON[e.kind]}
        {isSharedVaultEntry(e) && (
          <span className="faint" style={{ fontSize: 'var(--fs-xs)' }} title={t('vault.sidebar.sharedTitle')}>
            {t('vault.sidebar.shared')}
          </span>
        )}
        <span className="label">{e.name}</span>
        {vpnEngineOf(e) && <span className="vault-row-sub">{VPN_ENGINE_LABEL[vpnEngineOf(e)!]}</span>}
        {/* Deleting was only reachable by selecting an entry and finding the
            bin in the editor, and it happened on the first click with no
            confirmation -- for a secret that cannot be recovered afterwards.
            The row's own control asks first, and names what it is about to
            destroy so the answer is to a question and not to a reflex. */}
        <button
          className="faint"
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            padding: '2px 4px',
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            color: 'inherit'
          }}
          title={t('vault.sidebar.deleteEntry', { name: e.name })}
          aria-label={t('vault.sidebar.deleteEntry', { name: e.name })}
          onClick={(ev) => {
            ev.stopPropagation()
            if (
              !window.confirm(t('vault.entry.confirmDelete', { name: e.name }))
            ) {
              return
            }
            void remove(e.id)
          }}
        >
          <Trash2 size={12} />
        </button>
      </div>
  )


  return (
    <>
      <div className="sidebar-search">
        <input
          className="input"
          style={{ height: 30, width: '100%' }}
          placeholder={t('vault.sidebar.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="tree-section">
        <div className="tree-section-label">
          {t('vault.sidebar.entries')} <span className="count">{shown.length}</span>
        </div>
        {hiddenCount > 0 && (
          // Saying nothing here would recreate the original confusion in the
          // opposite direction: entries you saved would simply be missing.
          <div className="faint" style={{ padding: '2px 12px 6px', fontSize: 11 }}>
            {t('vault.sidebar.hiddenCount', { count: hiddenCount })}
          </div>
        )}
        {sections.map((c) => {
          // A search opens every section: a match hidden in a folded one is a
          // match the search did not find.
          const open = !!query.trim() || !folded.includes(c.id)
          return (
            <div key={c.id} className="vault-category">
              <button
                type="button"
                className="vault-category-label"
                aria-expanded={open}
                onClick={() => toggleFold(c.id)}
              >
                <ChevronRight size={12} className={clsx('vault-category-chevron', open && 'open')} aria-hidden />
                <span>{t(`vault.category.${c.id}`)}</span>
                <span className="count">{c.items.length}</span>
              </button>
              {open &&
                (multi
                  ? // Several workspaces in view: within the category, one group
                    // per workspace, shared entries first.
                    [
                      { id: '__shared', name: t('vault.sidebar.sharedGroup'), color: null as string | null, items: c.items.filter(isSharedVaultEntry) },
                      ...viewIds.map((id) => {
                        const w = workspaces.find((x) => x.id === id)
                        return { id, name: w?.name ?? '', color: w?.color ?? null, items: c.items.filter((e) => e.workspaceId === id) }
                      })
                    ].map((g) =>
                      g.items.length === 0 ? null : (
                        <div key={g.id} className="tree-ws-group">
                          <div className="tree-ws-label">
                            {g.color && (
                              <span
                                className="ws-dot"
                                style={{ background: colorVar[g.color as keyof typeof colorVar], color: colorVar[g.color as keyof typeof colorVar] }}
                              />
                            )}
                            <span className="label">{g.name}</span>
                            <span className="count">{g.items.length}</span>
                          </div>
                          {g.items.map(row)}
                        </div>
                      )
                    )
                  : c.items.map(row))}
            </div>
          )
        })}
        {shown.length === 0 && (
          <div className="faint" style={{ padding: '8px 10px', fontSize: 12 }}>
            {entries.length ? t('vault.sidebar.noMatches') : t('vault.sidebar.noEntries')}
          </div>
        )}
      </div>
    </>
  )
}
