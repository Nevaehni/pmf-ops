import { Fragment, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ChevronRight, ExternalLink, Loader2, Package, Sparkles, TrendingUp, Wrench } from 'lucide-react'
import { Modal } from '../common/Modal'
import { ChatMarkdown } from '../chat/ChatMarkdown'
import { useWhatsNew } from '../../store/whatsNew'
import { useOnboarding } from '../../store/onboarding'
import { useT } from '../../lib/i18n'
import type { MessageKey } from '../../../../shared/i18n'
import {
  parseReleaseNotes,
  sectionCount,
  type ReleaseNote,
  type ReleaseNoteItem,
  type ReleaseNoteSection,
  type ReleaseSectionKind
} from '../../../../shared/whatsNew'
import './whatsNew.css'

/** Whether another dialog is up: the launch check waits for it (the vault unlock, say). */
function otherDialogOpen(): boolean {
  return [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some((d) => !d.querySelector('[data-whats-new]'))
}

const SECTION_META: Record<ReleaseSectionKind, { icon: typeof Sparkles; title: MessageKey; count: MessageKey }> = {
  breaking: { icon: AlertTriangle, title: 'whatsNew.section.breaking', count: 'whatsNew.count.breaking' },
  feat: { icon: Sparkles, title: 'whatsNew.section.feat', count: 'whatsNew.count.feat' },
  fix: { icon: Wrench, title: 'whatsNew.section.fix', count: 'whatsNew.count.fix' },
  improve: { icon: TrendingUp, title: 'whatsNew.section.improve', count: 'whatsNew.count.improve' },
  other: { icon: Package, title: 'whatsNew.section.other', count: 'whatsNew.count.other' }
}

/** Text with `code` spans, which commit messages use for file names and commands. */
function Inline({ text }: { text: string }): React.JSX.Element {
  const parts = text.split(/(`[^`]+`)/g)
  return (
    <>
      {parts.map((p, i) =>
        p.length > 2 && p.startsWith('`') && p.endsWith('`') ? <code key={i}>{p.slice(1, -1)}</code> : <Fragment key={i}>{p}</Fragment>
      )}
    </>
  )
}

function Item({ item }: { item: ReleaseNoteItem }): React.JSX.Element {
  return (
    <li className="wn-item">
      <div className="wn-item-head">
        <span className="wn-item-title">
          <Inline text={item.title} />
        </span>
        {item.scope && <span className="wn-scope">{item.scope}</span>}
        {item.sha && item.url && (
          <a className="wn-sha" href={item.url} target="_blank" rel="noreferrer noopener" title={item.url}>
            {item.sha}
          </a>
        )}
      </div>
      {item.description && (
        <p className="wn-desc">
          <Inline text={item.description} />
        </p>
      )}
      {item.bullets.length > 0 && (
        <ul className="wn-bullets">
          {item.bullets.map((b, i) => (
            <li key={i}>
              <Inline text={b} />
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

function Section({ section }: { section: ReleaseNoteSection }): React.JSX.Element {
  const t = useT()
  const meta = SECTION_META[section.kind]
  const Icon = meta.icon
  return (
    <section className={`wn-section wn-${section.kind}`}>
      <h4 className="wn-section-head">
        <span className="wn-section-icon" aria-hidden>
          <Icon size={14} />
        </span>
        {t(meta.title)}
        <span className="wn-count">{sectionCount(section)}</span>
      </h4>
      <ul className="wn-items">
        {section.items.map((item, i) => (
          <Item key={`${item.sha ?? ''}${i}`} item={item} />
        ))}
      </ul>
      {section.more > 0 && <p className="wn-more">{t('whatsNew.more', { count: section.more })}</p>}
    </section>
  )
}

/** The counts as chips: "11 new features", "4 fixes". */
function Summary({ sections }: { sections: ReleaseNoteSection[] }): React.JSX.Element {
  const t = useT()
  return (
    <div className="wn-summary">
      {sections.map((s) => {
        const Icon = SECTION_META[s.kind].icon
        return (
          <span key={s.kind} className={`wn-chip wn-${s.kind}`}>
            <Icon size={12} aria-hidden />
            {t(SECTION_META[s.kind].count, { count: sectionCount(s) })}
          </span>
        )
      })}
    </div>
  )
}

function Release({ note, collapsible, initiallyOpen }: { note: ReleaseNote; collapsible: boolean; initiallyOpen: boolean }): React.JSX.Element {
  const t = useT()
  const parsed = useMemo(() => parseReleaseNotes(note.body), [note.body])
  const [open, setOpen] = useState(initiallyOpen)
  const date = note.publishedAt ? new Date(note.publishedAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) : null
  const shown = !collapsible || open

  return (
    <section className={`wn-release${shown ? ' open' : ''}`}>
      {collapsible && (
        <button type="button" className="wn-release-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <ChevronRight size={14} className="wn-chevron" aria-hidden />
          <span className="wn-version">v{note.version}</span>
          {date && <span className="wn-date">{date}</span>}
        </button>
      )}
      {shown && (
        <div className="wn-release-body">
          {!collapsible && date && <p className="wn-date wn-date-solo">{t('whatsNew.released', { date })}</p>}
          {!note.body ? (
            <p className="faint">{t('whatsNew.noNotes')}</p>
          ) : parsed ? (
            <>
              <Summary sections={parsed.sections} />
              {parsed.sections.map((s) => (
                <Section key={s.kind} section={s} />
              ))}
            </>
          ) : (
            <div className="wn-markdown">
              <ChatMarkdown text={note.body} />
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * The release notes of what an update brought (store/whatsNew.ts). After an
 * update it waits for anything already asking for attention, so it never
 * covers the vault's password prompt; from Settings it opens at once.
 *
 * Notes written by scripts/release-notes.mjs are laid out as sections of
 * entries (a title, its description under it, the commit link quiet at the
 * end); anything else falls back to markdown.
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
        {notes?.map((n, i) => (
          <Release key={n.version} note={n} collapsible={notes.length > 1} initiallyOpen={i === 0} />
        ))}
      </div>
    </Modal>
  )
}
