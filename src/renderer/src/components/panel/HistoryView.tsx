import { Fragment, useCallback, useEffect, useState } from 'react'
import { ChevronRight, ClipboardList, Copy, History, Play, Search, Trash2, WrapText } from 'lucide-react'
import { Modal } from '../common/Modal'
import { HighlightedOutput } from '../../lib/outputHighlight'
import { clsx } from '../../lib/format'
import { confirmAction } from '../../store/confirm'
import { EmptyState } from '../common/EmptyState'
import { useApp } from '../../store/app'
import { toast } from '../../store/toast'
import { t, useT } from '../../lib/i18n'
import { onCommandRecorded } from '../../lib/commandCapture'
import { copyText as copyToClipboard } from '../../lib/clipboard'
import type { CommandEntry } from '../../../../shared/commandHistory'

/** What main puts where a credential was. */
const REDACTED = '[REDACTED]'

/**
 * The commands typed on this tab's connection, newest first.
 *
 * Run again types the command into the tab's active terminal and presses
 * Enter. A command with a redacted part is typed without Enter, so the part
 * can be filled in first.
 */
export function HistoryView({
  tabId,
  target,
  local,
  visible
}: {
  tabId: string
  target: string
  local: boolean
  visible: boolean
}): React.JSX.Element {
  const t = useT()
  const enabled = useApp((s) => s.settings.commandHistory !== false)
  const setTabView = useApp((s) => s.setTabView)
  const [entries, setEntries] = useState<CommandEntry[] | null>(null)
  const [query, setQuery] = useState('')

  const load = useCallback(async () => {
    const list = (await window.pmfOps?.commandHistory?.list({ targets: [target], query, limit: 500 })) ?? []
    setEntries(list)
  }, [target, query])

  useEffect(() => {
    if (!visible) return
    void load()
    return onCommandRecorded((recorded) => {
      if (recorded === target) void load()
    })
  }, [visible, load, target])

  const runAgain = (e: CommandEntry): void => {
    const s = useApp.getState()
    const paneId = s.panes[tabId]?.activePaneId ?? tabId
    const session = s.tabSession[paneId]
    if (!session) {
      toast(t('panel.history.noSession'), 'error')
      return
    }
    const redacted = e.command.includes(REDACTED)
    const text = redacted ? e.command : `${e.command}\r`
    if (local) window.pmfOps?.local?.write(session, text)
    else window.pmfOps?.ssh?.write(session, text)
    setTabView(tabId, 'terminal')
    if (redacted) toast(t('panel.history.fillRedacted'), 'info')
  }

  const copy = (e: CommandEntry): void => copyText(e.command)

  const clear = async (): Promise<void> => {
    const ok = await confirmAction({
      title: t('panel.history.clearTitle'),
      message: t('panel.history.clearConfirm'),
      confirmLabel: t('panel.history.clear')
    })
    if (!ok) return
    await window.pmfOps?.commandHistory?.clear(target)
    void load()
  }

  return (
    <div className="history-view">
      <div className="history-toolbar">
        <div className="history-search">
          <Search size={14} aria-hidden />
          <input
            className="input"
            placeholder={t('panel.history.search')}
            aria-label={t('panel.history.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button
          className="btn sm"
          onClick={() => void clear()}
          disabled={!entries?.length}
          title={t('panel.history.clearTitle')}
        >
          <Trash2 size={13} /> {t('panel.history.clear')}
        </button>
      </div>
      {entries && entries.length === 0 ? (
        <EmptyState
          icon={<History size={26} />}
          title={query ? t('panel.history.noMatch') : t('panel.history.emptyTitle')}
          message={enabled ? t('panel.history.emptyBody') : t('panel.history.off')}
        />
      ) : (
        <ul className="history-list">
          {(entries ?? []).map((e, i, all) => (
            <Fragment key={e.id}>
            {/* One heading per day, instead of the date repeated on every row. */}
            {(i === 0 || dayKey(all[i - 1].at) !== dayKey(e.at)) && (
              <li className="history-day-head" role="presentation">
                {dayLabel(e.at)}
              </li>
            )}
            <li className="history-row">
              <time className="history-when" dateTime={new Date(e.at).toISOString()} title={new Date(e.at).toLocaleString()}>
                {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </time>
              <div className="history-main">
                <code className="history-cmd" title={e.cwd ? t('panel.history.ranIn', { cwd: e.cwd }) : undefined}>
                  {e.command}
                </code>
                {e.output && <OutputBlock entry={e} />}
                {!e.output && e.outputDropped && (
                  <span className="faint history-out-dropped">{t('panel.history.outputDropped')}</span>
                )}
              </div>
              <span className="history-actions">
                {e.output && (
                  <button
                    className="icon-btn"
                    title={t('panel.history.copyOutput')}
                    aria-label={t('panel.history.copyOutput')}
                    onClick={() => copyText(e.output ?? '')}
                  >
                    <ClipboardList size={14} />
                  </button>
                )}
                <button className="icon-btn" title={t('panel.history.copy')} aria-label={t('panel.history.copy')} onClick={() => copy(e)}>
                  <Copy size={14} />
                </button>
                <button
                  className="icon-btn"
                  title={t('panel.history.runAgain')}
                  aria-label={t('panel.history.runAgain')}
                  onClick={() => runAgain(e)}
                >
                  <Play size={14} />
                </button>
              </span>
            </li>
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  )
}

// Through the app's copy, so what is copied from History is in the Clipboard
// view too.
function copyText(text: string): void {
  copyToClipboard(text, { notify: t('panel.history.copied'), origin: t('panel.view.history') })
}

const dayKey = (at: number): string => new Date(at).toDateString()

/** "Today", "Yesterday", or the date, with its year only when it is not this one. */
function dayLabel(at: number, now: Date = new Date()): string {
  const d = new Date(at)
  if (d.toDateString() === now.toDateString()) return t('panel.history.today')
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return t('panel.history.yesterday')
  return d.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' })
  })
}

/** Up to this many lines opens in place; more opens in a dialog. */
const INLINE_MAX = 25

/**
 * A command's output: shown as is when it is one or two lines, folded behind
 * its line count otherwise. Opening it shows it in place up to 25 lines, and
 * in a dialog beyond that. The dialog shows it as the terminal did: lines
 * are not wrapped unless asked, so columns from `ps` or `df` stay columns,
 * and nothing is coloured on a guess at its format.
 */
function OutputBlock({ entry }: { entry: CommandEntry }): React.JSX.Element {
  const tr = useT()
  const text = entry.output ?? ''
  const lines = text.split('\n').length
  const [open, setOpen] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [wrap, setWrap] = useState(false)
  if (lines <= 2) return <HighlightedOutput text={text} />
  const when = new Date(entry.at).toLocaleString()
  return (
    <>
      <button
        className="history-out-toggle"
        aria-expanded={lines > INLINE_MAX ? undefined : open}
        onClick={() => (lines > INLINE_MAX ? setDialog(true) : setOpen((o) => !o))}
      >
        <ChevronRight size={12} className={clsx('chev', open && 'open')} />
        {tr('panel.history.outputLines', { count: lines })}
      </button>
      {open && <HighlightedOutput text={text} />}
      {dialog && (
        <Modal
          title={entry.command}
          subtitle={entry.cwd ? tr('panel.history.ranAtIn', { when, cwd: entry.cwd }) : when}
          size="lg"
          onClose={() => setDialog(false)}
          cancelLabel={tr('common.close')}
          footerNote={tr('panel.history.outputLines', { count: lines })}
          footer={
            <button className={clsx('btn', wrap && 'active')} aria-pressed={wrap} onClick={() => setWrap((w) => !w)}>
              <WrapText size={13} /> {tr('panel.history.wrap')}
            </button>
          }
          confirm={{ label: tr('panel.history.copyOutput'), onClick: () => copyText(text) }}
        >
          <HighlightedOutput text={text} className={clsx('history-out in-dialog', !wrap && 'nowrap')} />
        </Modal>
      )}
    </>
  )
}
