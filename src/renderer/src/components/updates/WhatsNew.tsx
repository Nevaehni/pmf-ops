import { useEffect, useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Modal } from '../common/Modal'
import { ChatMarkdown } from '../chat/ChatMarkdown'
import { useWhatsNew } from '../../store/whatsNew'
import { useOnboarding } from '../../store/onboarding'
import { useT } from '../../lib/i18n'

/** Whether another dialog is up: the launch check waits for it (the vault unlock, say). */
function otherDialogOpen(): boolean {
  return [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some((d) => !d.querySelector('[data-whats-new]'))
}

/**
 * The release notes of what an update brought (store/whatsNew.ts). After an
 * update it waits for anything already asking for attention, so it never
 * covers the vault's password prompt; from Settings it opens at once.
 */
export function WhatsNew(): React.JSX.Element | null {
  const t = useT()
  const { open, from, to, notes, failed, automatic, close } = useWhatsNew()
  const onboarding = useOnboarding((s) => s.setupOpen || s.open)
  const [clear, setClear] = useState(false)

  useEffect(() => {
    if (!open || !automatic) {
      setClear(false)
      return
    }
    // Once shown it stays: only the wait is polled, not the dialog's own presence.
    let id = 0
    const tick = (): void => {
      if (otherDialogOpen()) return
      setClear(true)
      window.clearInterval(id)
    }
    id = window.setInterval(tick, 1000)
    tick()
    return () => window.clearInterval(id)
  }, [open, automatic])

  if (!open || !to || (automatic && (!clear || onboarding))) return null

  const openPage = (version?: string): void => void window.pmfOps?.updater.openReleasePage(version)
  const empty = notes !== null && notes.length === 0

  return (
    <Modal
      title={from ? t('whatsNew.titleUpdated', { version: to }) : t('whatsNew.title', { version: to })}
      subtitle={from ? t('whatsNew.since', { from }) : undefined}
      onClose={close}
      size="lg"
      cancelLabel={t('whatsNew.close')}
      footer={
        <button type="button" className="btn" onClick={() => openPage(notes?.length === 1 ? notes[0].version : to)}>
          {t('whatsNew.onGithub')}
          <ExternalLink size={13} aria-hidden />
        </button>
      }
    >
      <div className="whats-new" data-whats-new>
        {notes === null && !failed && (
          <p className="faint">
            <Loader2 size={14} className="spin" aria-hidden /> {t('whatsNew.loading')}
          </p>
        )}
        {failed && <p className="faint">{t('whatsNew.failed')}</p>}
        {empty && <p className="faint">{t('whatsNew.none')}</p>}
        {notes?.map((n) => (
          <section key={n.version} className="whats-new-release">
            {notes.length > 1 && (
              <h3>
                v{n.version}
                {n.publishedAt && <span className="faint"> · {new Date(n.publishedAt).toLocaleDateString()}</span>}
              </h3>
            )}
            {n.body ? <ChatMarkdown text={n.body} /> : <p className="faint">{t('whatsNew.noNotes')}</p>}
          </section>
        ))}
      </div>
    </Modal>
  )
}
