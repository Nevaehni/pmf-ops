import { useState } from 'react'
import { createPortal } from 'react-dom'
import { PanelTopClose, Pin, PinOff } from 'lucide-react'
import { usePopout } from '../../store/popout'
import { useApp } from '../../store/app'
import { useFocusTarget } from '../../lib/focusTarget'
import { MonitorStrip } from './MonitorStrip'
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
          window.pmfOps?.popout?.setOnTop(frameName, !onTop)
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

/**
 * The live monitor strip of a popped-out terminal, at the bottom of its window
 * as it is under the terminal in the main one, and closable the same way. It
 * follows the popped tab's focused pane, like the strip it stands in for.
 */
export function PopoutStrip({ win }: { win: Window }): React.JSX.Element | null {
  const tabId = usePopout((s) => s.tabId)
  const tab = useApp((s) => s.tabs.find((x) => x.id === tabId))
  const focus = useFocusTarget(tab)
  const target = win.document.getElementById('pmf-popout-strip')
  const server = focus?.kind === 'ssh' || focus?.kind === 'container' ? focus.server : undefined
  if (!target || !server || server.sftpOnly === true) return null
  return createPortal(<MonitorStrip key={server.id} server={server} visible />, target)
}
