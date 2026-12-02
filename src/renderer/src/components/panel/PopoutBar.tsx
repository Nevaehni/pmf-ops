import { useState } from 'react'
import { createPortal } from 'react-dom'
import { PanelTopClose, Pin, PinOff } from 'lucide-react'
import { usePopout } from '../../store/popout'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'

/**
 * The thin bar at the top of a popped-out terminal window: keep it above
 * other windows, or put it back in its tab. Minimize, maximize and close are
 * the window's own, from the OS frame.
 */
export function PopoutBar({ win }: { win: Window }): React.JSX.Element | null {
  const t = useT()
  const popIn = usePopout((s) => s.popIn)
  const frameName = usePopout((s) => s.frameName)
  const [onTop, setOnTop] = useState(false)
  const target = win.document.getElementById('pmf-popout-bar')
  if (!target || !frameName) return null
  return createPortal(
    <div className="popout-bar">
      <button
        className={clsx('icon-btn', onTop && 'active')}
        title={t(onTop ? 'panel.popout.notOnTop' : 'panel.popout.onTop')}
        aria-label={t(onTop ? 'panel.popout.notOnTop' : 'panel.popout.onTop')}
        aria-pressed={onTop}
        onClick={() => {
          window.opsmaxx?.popout?.setOnTop(frameName, !onTop)
          setOnTop(!onTop)
        }}
      >
        {onTop ? <PinOff size={14} /> : <Pin size={14} />}
      </button>
      <span className="grow" />
      <button className="btn sm" onClick={popIn}>
        <PanelTopClose size={13} /> {t('panel.popout.putBack')}
      </button>
    </div>,
    target
  )
}
