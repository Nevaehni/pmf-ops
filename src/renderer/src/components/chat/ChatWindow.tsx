import { createPortal } from 'react-dom'
import { PictureInPicture2 } from 'lucide-react'
import { CHAT_FRAME, useChatPopout } from '../../store/chatPopout'
import { PopoutBar } from '../panel/PopoutBar'
import { useT } from '../../lib/i18n'
import { EmptyState } from '../common/EmptyState'

/**
 * The popped-out Chat: its bar (keep on top, put back) and whatever it is
 * given, rendered into the window. The window's page is empty; everything in
 * it lives in this renderer, so the conversation never reloads.
 */
export function ChatWindow({ win, children }: { win: Window; children: React.ReactNode }): React.JSX.Element | null {
  const popIn = useChatPopout((s) => s.popIn)
  const host = win.document.getElementById('pmf-popout-chat')
  if (!host) return null
  return (
    <>
      <PopoutBar win={win} frameName={CHAT_FRAME} popIn={popIn} />
      {createPortal(children, host)}
    </>
  )
}

/** The Chat page in the main window while the Chat is in its own. */
export function ChatPoppedOut(): React.JSX.Element {
  const t = useT()
  const show = useChatPopout((s) => s.show)
  const popIn = useChatPopout((s) => s.popIn)
  return (
    <div className="main">
      <EmptyState
        icon={<PictureInPicture2 size={26} />}
        title={t('chat.popout.outTitle')}
        message={t('chat.popout.outBody')}
        action={
          <>
            <button type="button" className="btn primary" onClick={show}>
              {t('chat.popout.show')}
            </button>{' '}
            <button type="button" className="btn" onClick={popIn}>
              {t('panel.popout.putBack')}
            </button>
          </>
        }
      />
    </div>
  )
}
