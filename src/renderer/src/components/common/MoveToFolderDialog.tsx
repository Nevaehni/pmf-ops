import { useMemo } from 'react'
import { Folder, FolderInput } from 'lucide-react'
import { Modal } from './Modal'
import { useT } from '../../lib/i18n'
import type { Folder as FolderRecord } from '../../types'

/**
 * Where to put several items at once: the folders of one workspace, nested as
 * in the sidebar, and the top level. A dialog rather than a submenu, because a
 * menu with every folder in it is as long as the estate is organised.
 */
export function MoveToFolderDialog({
  count,
  folders,
  onMove,
  onClose
}: {
  count: number
  folders: FolderRecord[]
  onMove: (folder: FolderRecord | null) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  // Depth-first, so a subfolder sits under its parent.
  const rows = useMemo(() => {
    const out: { f: FolderRecord; depth: number }[] = []
    const known = new Set(folders.map((f) => f.id))
    const walk = (parent: string | null, depth: number): void => {
      for (const f of folders.filter((x) => (x.parentId && known.has(x.parentId) ? x.parentId : null) === parent)) {
        out.push({ f, depth })
        walk(f.id, depth + 1)
      }
    }
    walk(null, 0)
    return out
  }, [folders])

  return (
    <Modal title={t('common.moveTo.title', { count })} onClose={onClose}>
      <div className="move-to-list" role="listbox" aria-label={t('common.moveTo.title', { count })}>
        <button className="move-to-row" role="option" aria-selected={false} onClick={() => onMove(null)} autoFocus>
          <FolderInput size={14} aria-hidden /> {t('common.moveTo.top')}
        </button>
        {rows.map(({ f, depth }) => (
          <button
            key={f.id}
            className="move-to-row"
            role="option"
            aria-selected={false}
            style={{ paddingLeft: `calc(var(--sp-2) + ${depth} * var(--sp-4))` }}
            onClick={() => onMove(f)}
          >
            <Folder size={14} aria-hidden /> {f.name}
          </button>
        ))}
      </div>
    </Modal>
  )
}

/** "3 selected", with the menu for them and a way to let go, under a list. */
export function SelectionBar({
  count,
  onActions,
  onClear
}: {
  count: number
  onActions: (anchor: DOMRect) => void
  onClear: () => void
}): React.JSX.Element | null {
  const t = useT()
  if (count < 2) return null
  return (
    <div className="selection-bar" role="status">
      <span>{t('common.selection.count', { count })}</span>
      <span className="spacer" />
      <button className="btn sm" onClick={(e) => onActions(e.currentTarget.getBoundingClientRect())}>
        {t('common.selection.actions')}
      </button>
      <button className="btn sm ghost" onClick={onClear} title={t('common.selection.clearTitle')}>
        {t('common.selection.clear')}
      </button>
    </div>
  )
}
