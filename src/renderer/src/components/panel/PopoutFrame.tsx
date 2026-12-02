import { useEffect, useRef } from 'react'
import { PanelTopClose } from 'lucide-react'
import { clampRect, usePopout, type PopoutRect } from '../../store/popout'
import { useT } from '../../lib/i18n'

/**
 * The header and resize grip of a popped-out terminal.
 *
 * Rendered inside the tab's own pane container, which WorkspacePanel turns
 * into the floating panel: dragging here moves that container, the grip
 * resizes it, and the button puts the tab back where it was.
 */
export function PopoutFrame({ title }: { title: string }): React.JSX.Element {
  const t = useT()
  const rect = usePopout((s) => s.rect)
  const setRect = usePopout((s) => s.setRect)
  const popIn = usePopout((s) => s.popIn)
  const drag = useRef<{ kind: 'move' | 'size'; px: number; py: number; start: PopoutRect } | null>(null)

  useEffect(() => {
    const onResize = (): void => setRect(clampRect(usePopout.getState().rect, window.innerWidth, window.innerHeight))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [setRect])

  const begin = (kind: 'move' | 'size') => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    if (kind === 'move' && (e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { kind, px: e.clientX, py: e.clientY, start: rect }
  }
  const move = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.px
    const dy = e.clientY - d.py
    const next =
      d.kind === 'move'
        ? { ...d.start, x: d.start.x + dx, y: d.start.y + dy }
        : { ...d.start, w: d.start.w + dx, h: d.start.h + dy }
    setRect(clampRect(next, window.innerWidth, window.innerHeight))
  }
  const end = (): void => {
    drag.current = null
  }

  return (
    <>
      <div
        className="popout-header"
        onPointerDown={begin('move')}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={popIn}
      >
        <span className="popout-title" title={title}>
          {title}
        </span>
        <button className="icon-btn" title={t('panel.popout.putBack')} aria-label={t('panel.popout.putBack')} onClick={popIn}>
          <PanelTopClose size={14} />
        </button>
      </div>
      <div
        className="popout-grip"
        aria-hidden
        onPointerDown={begin('size')}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      />
    </>
  )
}
