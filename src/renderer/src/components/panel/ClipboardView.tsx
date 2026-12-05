import { useState } from 'react'
import { ClipboardList, Copy, CornerDownLeft, Settings as SettingsIcon, Trash2, X } from 'lucide-react'
import { EmptyState } from '../common/EmptyState'
import { useApp } from '../../store/app'
import { useClipHistory, type ClipEntry } from '../../store/clipboardHistory'
import { toast } from '../../store/toast'
import { openSettings } from '../../store/nav'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import { copyText } from '../../lib/clipboard'
import { liveTerminal } from '../../lib/terminalRegistry'
import { focusPane } from '../../lib/paneHosts'

/** Lines of an entry shown before it is folded. */
const PREVIEW_LINES = 6

/**
 * What was copied in the app, newest first: terminal selections, addresses,
 * commands from History. Copy puts an entry back on the clipboard; Paste types
 * it into this tab's focused terminal, without Enter, so running it is still
 * the person's keypress.
 *
 * One list for the whole app rather than one per tab, because the point is
 * carrying text from one place to another; "This tab" narrows it when the list
 * gets long. Memory only: see store/clipboardHistory.ts.
 */
export function ClipboardView({ tabId }: { tabId: string }): React.JSX.Element {
  const t = useT()
  const enabled = useApp((s) => s.settings.clipboardHistory !== false)
  const entries = useClipHistory((s) => s.entries)
  const remove = useClipHistory((s) => s.remove)
  const clear = useClipHistory((s) => s.clear)
  const setTabView = useApp((s) => s.setTabView)
  const [onlyHere, setOnlyHere] = useState(false)

  const shown = onlyHere ? entries.filter((e) => e.tabId === tabId) : entries

  const paste = (e: ClipEntry): void => {
    const s = useApp.getState()
    const paneId = s.panes[tabId]?.activePaneId ?? tabId
    const live = liveTerminal(paneId)
    if (!live) {
      toast(t('panel.history.noSession'), 'error')
      return
    }
    // A pasted line break is Enter. A clip with several lines is typed as one
    // bracketed paste, which a shell that asked for it holds until Enter; the
    // note says so, because one that did not ask runs each line.
    const multiline = /[\r\n]/.test(e.text.trimEnd())
    if (multiline && !window.confirm(t('panel.clipboard.multilineConfirm'))) return
    live.term.paste(multiline ? e.text : e.text.replace(/[\r\n]+$/, ''))
    setTabView(tabId, 'terminal')
    requestAnimationFrame(() => focusPane(paneId))
  }

  if (!enabled) {
    return (
      <div className="history-view">
        <EmptyState
          icon={<ClipboardList size={26} />}
          title={t('panel.clipboard.offTitle')}
          message={t('panel.clipboard.offBody')}
          action={
            <button className="btn" onClick={() => openSettings('terminal', 'settingsPage.terminal.clipboardHistory.title')}>
              <SettingsIcon size={14} /> {t('panel.clipboard.openSettings')}
            </button>
          }
        />
      </div>
    )
  }

  return (
    <div className="history-view">
      <div className="history-toolbar">
        <div className="segment" role="group" aria-label={t('panel.clipboard.scope')}>
          <button className={clsx('seg-btn', !onlyHere && 'active')} aria-pressed={!onlyHere} onClick={() => setOnlyHere(false)}>
            {t('panel.clipboard.all')}
          </button>
          <button className={clsx('seg-btn', onlyHere && 'active')} aria-pressed={onlyHere} onClick={() => setOnlyHere(true)}>
            {t('panel.clipboard.thisTab')}
          </button>
        </div>
        <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
          {t('panel.clipboard.memoryOnly')}
        </span>
        <span className="spacer" />
        <button
          className="btn sm"
          disabled={entries.length === 0}
          onClick={() => {
            if (window.confirm(t('panel.clipboard.clearConfirm'))) clear()
          }}
        >
          <Trash2 size={13} /> {t('panel.clipboard.clear')}
        </button>
      </div>
      {shown.length === 0 ? (
        <EmptyState
          icon={<ClipboardList size={26} />}
          title={t('panel.clipboard.emptyTitle')}
          message={t('panel.clipboard.emptyBody')}
        />
      ) : (
        <ul className="history-list">
          {shown.map((e) => (
            <ClipRow
              key={e.id}
              entry={e}
              onCopy={() => copyText(e.text, { notify: t('panel.history.copied'), origin: e.origin, tabId: e.tabId, paneId: e.paneId })}
              onPaste={() => paste(e)}
              onRemove={() => remove(e.id)}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

function ClipRow({
  entry,
  onCopy,
  onPaste,
  onRemove
}: {
  entry: ClipEntry
  onCopy: () => void
  onPaste: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const lines = entry.text.split(/\r\n|\r|\n/)
  const folded = !open && lines.length > PREVIEW_LINES
  const text = folded ? lines.slice(0, PREVIEW_LINES).join('\n') : entry.text
  const at = new Date(entry.at)
  return (
    <li className="history-row">
      <time className="history-when" dateTime={at.toISOString()} title={at.toLocaleString()}>
        {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        <span className="history-day">{entry.origin}</span>
      </time>
      <div className="history-main">
        <code className="history-cmd clip-text">{text}</code>
        {lines.length > PREVIEW_LINES && (
          <button className="history-out-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? t('panel.clipboard.less') : t('panel.clipboard.more', { count: lines.length - PREVIEW_LINES })}
          </button>
        )}
      </div>
      <span className="history-actions">
        <button className="icon-btn" title={t('panel.clipboard.copy')} aria-label={t('panel.clipboard.copy')} onClick={onCopy}>
          <Copy size={14} />
        </button>
        <button className="icon-btn" title={t('panel.clipboard.paste')} aria-label={t('panel.clipboard.paste')} onClick={onPaste}>
          <CornerDownLeft size={14} />
        </button>
        <button className="icon-btn" title={t('panel.clipboard.remove')} aria-label={t('panel.clipboard.remove')} onClick={onRemove}>
          <X size={14} />
        </button>
      </span>
    </li>
  )
}
