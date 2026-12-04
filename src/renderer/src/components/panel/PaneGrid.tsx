import { useState } from 'react'
import { X, GripHorizontal } from 'lucide-react'
import { useApp } from '../../store/app'
import type { PaneEdge, PaneTarget, TabPanes } from '../../store/app'
import { resolveTarget } from '../../lib/focusTarget'
import { usePaneDrag } from '../../store/paneDrag'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { PaneSlot } from './PaneLayer'

// The N panes of one tab: along one axis, or tiled in a grid.
//
// Two things here are load-bearing and easy to undo by accident:
//
//  - **The React key is the pane id, minted by the store.** It keeps each
//    pane's slot, and with it the terminal's node, in place across a re-render,
//    a re-orient and a sibling being closed.
//  - **The grid is rendered even for a single pane.** Splitting and
//    un-splitting then move nothing in the DOM around the surviving pane.
//
// The terminals themselves are not rendered here: PaneLayer renders each one
// once and this grid gives it a slot, so a pane can change tabs without its
// session noticing. See PaneLayer.tsx.
export function PaneGrid({ tabId, tp }: { tabId: string; tp: TabPanes }): React.JSX.Element {
  const t = useT()
  const setActivePane = useApp((s) => s.setActivePane)
  const closePane = useApp((s) => s.closePane)
  const closeTab = useApp((s) => s.closeTab)
  const drag = usePaneDrag((s) => s.drag)
  const startDrag = usePaneDrag((s) => s.start)
  const endDrag = usePaneDrag((s) => s.end)

  const servers = useApp((s) => s.servers)
  const shells = useApp((s) => s.localShells)
  const paneName = (target: PaneTarget): string => {
    const r = resolveTarget(target, '', servers, shells)
    return r.server?.name ?? r.shell?.label ?? ''
  }

  const count = tp.panes.length
  const single = count < 2
  // Tiles differs from side by side only from three panes up.
  const tiled = tp.direction === 'tiles' && count >= 3
  // A pane of THIS tab on the move: the others show where it would land. A
  // pane from another tab is the panel's SnapOverlay's business instead.
  const moving = drag?.kind === 'pane' && drag.tabId === tabId && !single ? drag.paneId : null

  // Read at click time; see the note on `dismiss` in PaneLayer.
  const dismiss = (paneId: string) => (): void => {
    const now = useApp.getState().panes[tabId]
    if (now && now.panes.length > 1) closePane(tabId, paneId)
    else closeTab(tabId)
  }

  return (
    <div
      className="splits"
      style={
        tiled
          ? { display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: '1fr 1fr' }
          : { flexDirection: tp.direction === 'h' ? 'column' : 'row' }
      }
    >
      {tp.panes.map((p, i) => (
        <div
          key={p.id}
          className={clsx('split-pane', !single && p.id === tp.activePaneId && 'active')}
          onMouseDown={() => setActivePane(tabId, p.id)}
          style={{
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            // Three tiles: the first takes the whole left column.
            gridRow: tiled && count === 3 && i === 0 ? '1 / span 2' : undefined,
          }}
          // Which pane has focus is drawn by .split-pane.active::after, ABOVE
          // the terminal. An outline on this box was drawn under it: xterm's
          // canvases cover the pane edge to edge, so it never showed.
          aria-current={!single && p.id === tp.activePaneId ? 'true' : undefined}
        >
          {!single && (
            <div className="pane-controls">
              {/* What each pane is connected to: with two servers side by side,
                  the terminals themselves often look the same. */}
              <span className="pane-label" title={paneName(p.target)}>
                {paneName(p.target)}
              </span>
              <button
                className="icon-btn pane-grip"
                draggable
                title={t('panel.pane.drag')}
                aria-label={t('panel.pane.drag')}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  // Never read: the drag store is the source of truth, because
                  // dataTransfer cannot be inspected during dragover.
                  e.dataTransfer.setData('text/plain', p.id)
                  startDrag({ kind: 'pane', tabId, paneId: p.id })
                }}
                onDragEnd={endDrag}
              >
                <GripHorizontal size={13} />
              </button>
              <button
                className="icon-btn"
                title={t('panel.pane.closePane')}
                aria-label={t('panel.pane.closePane')}
                onClick={(e) => {
                  e.stopPropagation()
                  dismiss(p.id)()
                }}
              >
                <X size={13} />
              </button>
            </div>
          )}
          <PaneSlot paneId={p.id} />
          {moving && moving !== p.id && (
            <PaneDropZone tabId={tabId} paneId={moving} targetPaneId={p.id} swap={tp.direction === 'tiles'} />
          )}
        </div>
      ))}
    </div>
  )
}

/**
 * The edge of a pane the pointer is nearest to, as fractions of its box.
 * Exported for the test: jsdom has no layout to drag across.
 */
export function nearestEdge(x: number, y: number): Exclude<PaneEdge, 'center'> {
  const distance = { left: x, right: 1 - x, top: y, bottom: 1 - y }
  let best: Exclude<PaneEdge, 'center'> = 'left'
  for (const edge of ['right', 'top', 'bottom'] as const) {
    if (distance[edge] < distance[best]) best = edge
  }
  return best
}

/**
 * Laid over another pane of the same tab while one is dragged: the half it
 * would take is shown, and the drop puts it there. In a grid the two swap.
 * Over the terminal, because xterm would otherwise take the dragover and the
 * drop would not be allowed.
 */
function PaneDropZone({
  tabId,
  paneId,
  targetPaneId,
  swap
}: {
  tabId: string
  paneId: string
  targetPaneId: string
  swap: boolean
}): React.JSX.Element {
  const dropPaneOnPane = useApp((s) => s.dropPaneOnPane)
  const endDrag = usePaneDrag((s) => s.end)
  const [edge, setEdge] = useState<PaneEdge | null>(null)

  const edgeAt = (e: React.DragEvent<HTMLDivElement>): PaneEdge => {
    if (swap) return 'center'
    const box = e.currentTarget.getBoundingClientRect()
    if (box.width === 0 || box.height === 0) return 'right'
    return nearestEdge((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height)
  }

  return (
    <div
      className="pane-drop"
      data-testid="pane-drop"
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const next = edgeAt(e)
        if (next !== edge) setEdge(next)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEdge(null)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dropPaneOnPane(tabId, paneId, targetPaneId, edgeAt(e))
        endDrag()
      }}
    >
      {edge && <div className={clsx('pane-drop-hint', `edge-${edge}`)} />}
    </div>
  )
}
