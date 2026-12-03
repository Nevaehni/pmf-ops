import { useMemo } from 'react'
import { Laptop, Server as ServerIcon } from 'lucide-react'
import { useWorkspaceServers } from '../../store/app'
import { useContainers } from '../../store/containers'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { resolveHostId } from '../../lib/hostChoices'
import { CONTAINER_LOCAL_ID, type ContainerMode } from '../../lib/containers'
import { disambiguateServerNames } from '../../../../shared/serverNames'

/**
 * The hosts the Containers page can read, as a list rather than a dropdown.
 *
 * The sidebar on this page used to be Monitoring's server list, and clicking a
 * server in it left the page for that server's monitor tab — the one thing a
 * person choosing which host's containers to look at did not want. Here it
 * picks the host for the mode on screen, in one click, with the choice visible
 * the whole time. The dropdown in the toolbar stays, for a collapsed sidebar.
 *
 * Resolved exactly as the panels resolve it, so the highlighted row is always
 * the host being shown.
 */
export function ContainersSidebar({ mode }: { mode: ContainerMode }): React.JSX.Element {
  const t = useT()
  const servers = useWorkspaceServers()
  const labels = useMemo(() => disambiguateServerNames(servers), [servers])
  const dockerHost = useContainers((s) => s.dockerHost)
  const k8sHost = useContainers((s) => s.k8sHost)
  const setDockerHost = useContainers((s) => s.setDockerHost)
  const setK8sHost = useContainers((s) => s.setK8sHost)
  const stored = mode === 'docker' ? dockerHost : k8sHost
  const selected = resolveHostId(stored, servers, CONTAINER_LOCAL_ID)
  const choose = mode === 'docker' ? setDockerHost : setK8sHost

  const row = (id: string, icon: React.ReactNode, label: string): React.JSX.Element => (
    <div
      key={id}
      role="option"
      aria-selected={selected === id}
      tabIndex={0}
      className={clsx('tree-row', selected === id && 'active')}
      onClick={() => choose(id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          choose(id)
        }
      }}
    >
      {icon}
      <span className="label">{label}</span>
    </div>
  )

  return (
    <div className="tree-section" role="listbox" aria-label={t('containers.sidebar.hosts')}>
      <div className="tree-section-label">
        <ServerIcon size={11} /> {t('containers.sidebar.hosts')}{' '}
        <span className="count">{servers.length + 1}</span>
      </div>
      {row(CONTAINER_LOCAL_ID, <Laptop size={13} className="faint" />, t('containers.sidebar.thisMachine'))}
      {servers.map((s) =>
        row(s.id, <span className={clsx('status-dot', s.status)} />, labels.get(s.id) ?? s.name)
      )}
    </div>
  )
}
