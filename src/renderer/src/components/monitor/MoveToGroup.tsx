import { useState } from 'react'
import { Check, FolderInput, FolderPlus } from 'lucide-react'
import { Popover } from '../common/Popover'
import { useApp, useWorkspaceMonitorGroups } from '../../store/app'
import { useT } from '../../lib/i18n'
import './monitorGroups.css'

/**
 * "Move to group" on a server card: the way to group servers that does not
 * depend on finding out that cards can be dragged.
 *
 * Lists the workspace's groups (Ungrouped last, so a card can be taken back
 * out), and makes a new group in place, with the card already in it.
 */
export function MoveToGroup({ serverId, serverName }: { serverId: string; serverName: string }): React.JSX.Element {
  const t = useT()
  const groups = useWorkspaceMonitorGroups()
  const moveMonitorCard = useApp((s) => s.moveMonitorCard)
  const addMonitorGroup = useApp((s) => s.addMonitorGroup)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [name, setName] = useState('')
  const current = groups.find((g) => g.serverIds.includes(serverId))?.id

  const moveTo = (groupId: string): void => {
    const g = groups.find((x) => x.id === groupId)
    moveMonitorCard(serverId, groupId, g ? g.serverIds.length : 0)
    setAnchor(null)
  }

  const create = (): void => {
    const n = name.trim()
    if (!n) return
    const id = addMonitorGroup(n)
    moveMonitorCard(serverId, id, 0)
    setName('')
    setAnchor(null)
  }

  return (
    <>
      <button
        className="icon-btn xs mg-move"
        title={t('monitor.groups.moveTitle')}
        aria-label={t('monitor.groups.moveAria', { name: serverName })}
        // The card under this button opens the server; the button must not.
        onClick={(e) => {
          e.stopPropagation()
          setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())
        }}
        onMouseDown={(e) => e.stopPropagation()}
        draggable={false}
      >
        <FolderInput size={13} />
      </button>
      <Popover anchor={anchor} open={anchor !== null} onClose={() => setAnchor(null)} ariaLabel={t('monitor.groups.moveTitle')}>
        <div className="mg-menu" onClick={(e) => e.stopPropagation()}>
          <div className="mg-menu-title">{t('monitor.groups.moveHeading', { name: serverName })}</div>
          {groups.map((g) => (
            <button key={g.id} className="menu-item" disabled={g.id === current} onClick={() => moveTo(g.id)}>
              <span className="mg-menu-check">{g.id === current && <Check size={13} />}</span>
              {g.system ? t('monitor.groups.ungrouped') : g.name}
              <span className="spacer" />
              <span className="faint">{g.serverIds.length}</span>
            </button>
          ))}
          <form
            className="mg-menu-new"
            onSubmit={(e) => {
              e.preventDefault()
              create()
            }}
          >
            <FolderPlus size={13} className="faint" />
            <input
              className="input sm"
              placeholder={t('monitor.groups.newPlaceholder')}
              aria-label={t('monitor.groups.newAria')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="btn sm" type="submit" disabled={!name.trim()}>
              {t('monitor.groups.create')}
            </button>
          </form>
        </div>
      </Popover>
    </>
  )
}
