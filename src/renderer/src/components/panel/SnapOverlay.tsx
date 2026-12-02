import { useState } from 'react'
import { MAX_PANES, paneMoveRoom, useApp } from '../../store/app'
import type { PaneLayout } from '../../store/app'
import { dragSource, usePaneDrag } from '../../store/paneDrag'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'

type At = 'start' | 'end'

/**
 * The layout chooser a drop onto another tab offers, like Windows Snap: a tab,
 * or one pane of another tab, is dragged over this tab's terminals, and the
 * drop picks the layout and the side the incoming sessions take.
 *
 * Drawn only for a drop the store will take (`paneMoveRoom` decides both),
 * and as a short note instead when the tab is already full. A drop anywhere
 * else on it is a cancel.
 */
export function SnapOverlay({ targetTabId }: { targetTabId: string }): React.JSX.Element | null {
  const t = useT()
  const drag = usePaneDrag((s) => s.drag)
  const end = usePaneDrag((s) => s.end)
  const tabs = useApp((s) => s.tabs)
  const servers = useApp((s) => s.servers)
  const panes = useApp((s) => s.panes)
  const movePanes = useApp((s) => s.movePanes)
  const [hot, setHot] = useState<string | null>(null)

  if (!drag) return null
  const from = dragSource(drag)
  // Its own tab is rearranged on the panes themselves; see PaneGrid.
  if (from.tabId === targetTabId) return null
  const room = paneMoveRoom({ tabs, servers, panes }, from, targetTabId)
  if (!room.ok && room.reason === 'unsupported') return null
  const incoming = from.paneId ? 1 : (panes[from.tabId]?.panes.length ?? 1)

  const zone = (key: string, layout: PaneLayout, at: At, className: string): React.JSX.Element => (
    <div
      className={clsx('snap-zone', className, hot === key && 'hot')}
      data-testid={`snap-${key}`}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (hot !== key) setHot(key)
      }}
      onDragLeave={() => setHot((h) => (h === key ? null : h))}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        end()
        movePanes(from, targetTabId, layout, at)
      }}
    />
  )

  return (
    <div
      className="snap-overlay"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        end()
      }}
    >
      <div className="snap-flyout" role="group" aria-label={t('panel.snap.title')}>
        {room.ok ? (
          <>
            <div className="snap-option">
              <div className="snap-frame snap-v">
                {zone('v-start', 'v', 'start', 'snap-half')}
                {zone('v-end', 'v', 'end', 'snap-half')}
              </div>
              <span>{t('panel.snap.sideBySide')}</span>
            </div>
            <div className="snap-option">
              <div className="snap-frame snap-h">
                {zone('h-start', 'h', 'start', 'snap-half')}
                {zone('h-end', 'h', 'end', 'snap-half')}
              </div>
              <span>{t('panel.snap.stacked')}</span>
            </div>
            {/* Two panes tiled are two panes side by side, so it waits for three. */}
            <div className={clsx('snap-option', room.total < 3 && 'disabled')}>
              <div className="snap-frame snap-tiles">
                <TilesPreview total={room.total} incoming={incoming} />
                {room.total >= 3 && zone('tiles', 'tiles', 'end', 'snap-cover')}
              </div>
              <span>{t('panel.snap.tiles')}</span>
            </div>
          </>
        ) : (
          <div className="snap-full">{t('panel.snap.full', { max: MAX_PANES })}</div>
        )}
      </div>
    </div>
  )
}

/** The grid the drop would make, with the incoming cells marked. */
function TilesPreview({ total, incoming }: { total: number; incoming: number }): React.JSX.Element {
  const cells = Math.max(total, 2)
  return (
    <div className={clsx('snap-tile-grid', cells === 2 && 'two', cells === 3 && 'three')} aria-hidden>
      {Array.from({ length: cells }, (_, i) => (
        <div key={i} className={clsx('snap-tile', i >= cells - incoming && 'incoming')} />
      ))}
    </div>
  )
}
