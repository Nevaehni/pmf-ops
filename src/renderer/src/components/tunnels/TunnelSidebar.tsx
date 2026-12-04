import { Network } from 'lucide-react'
import { useApp, useWorkspaceTunnels } from '../../store/app'
import { revealInTunnels, useNav } from '../../store/nav'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { pickOnKey } from './sidebarPick'

export function TunnelSidebar(): React.JSX.Element {
  const t = useT()
  const tunnels = useWorkspaceTunnels()
  // The section label marks which tab is on screen, so the sidebar is not
  // silently describing a list the user cannot currently see.
  const current = useApp((s) => s.tunnelsTab) === 'tunnels'
  const picked = useNav((s) => s.tunnelsPick?.id)
  return (
    <div className="tree-section">
      <div className={clsx('tree-section-label', current && 'active')}>
        <Network size={11} /> {t('tunnels.tab.tunnels')} <span className="count">{tunnels.length}</span>
      </div>
      {tunnels.map((tn) => {
        const pick = (): void => revealInTunnels('tunnels', tn.id)
        return (
          <div
            key={tn.id}
            className={clsx('tree-row', current && picked === tn.id && 'active')}
            title={`${tn.listen} → ${tn.target}`}
            role="button"
            tabIndex={0}
            onClick={pick}
            onKeyDown={pickOnKey(pick)}
          >
            <span className={clsx('status-dot', tn.status === 'active' ? 'online' : 'offline')} />
            <span className="label">{tn.name}</span>
            <span className="spacer" />
            <span className="faint" style={{ fontSize: 'var(--fs-xs)', textTransform: 'uppercase' }}>
              {tn.kind}
            </span>
          </div>
        )
      })}
    </div>
  )
}
