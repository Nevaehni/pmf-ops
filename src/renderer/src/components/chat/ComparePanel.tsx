import { Check, Loader2, ShieldCheck, Wand2, X } from 'lucide-react'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { useChatCompare, type CompareSide } from '../../store/chatCompare'
import { ChatMarkdown } from './ChatMarkdown'
import { ImprovedPrompt } from './ImproveToggle'

/**
 * The two answers of a comparison, side by side, above the message box: the
 * message as written, and with improve-prompt. Says up front that both ran
 * read-only.
 */
export function ComparePanel(): React.JSX.Element | null {
  const t = useT()
  const message = useChatCompare((s) => s.message)
  const sides = useChatCompare((s) => s.sides)
  const keep = useChatCompare((s) => s.keep)
  const keepNeither = useChatCompare((s) => s.keepNeither)
  if (message === null) return null
  return (
    <section className="chat-compare" aria-label={t('chat.compare.title')}>
      <div className="chat-compare-banner" role="note">
        <ShieldCheck size={14} aria-hidden /> {t('chat.compare.readOnly')}
        <span className="spacer" />
        <button type="button" className="btn sm ghost" onClick={() => void keepNeither()}>
          <X size={12} /> {t('chat.compare.keepNeither')}
        </button>
      </div>
      <div className="chat-compare-message">{message}</div>
      <div className="chat-compare-sides">
        {sides.map((side) => (
          <Side key={side.id} side={side} onKeep={() => void keep(side.id)} />
        ))}
      </div>
    </section>
  )
}

function Side({ side, onKeep }: { side: CompareSide; onKeep: () => void }): React.JSX.Element {
  const t = useT()
  const note = side.note === 'timeout' ? t('chat.improve.timeout') : side.note === 'failed' ? t('chat.improve.failed') : null
  return (
    <div className={clsx('chat-compare-side', side.state === 'failed' && 'failed')}>
      <div className="chat-compare-head">
        {side.id === 'improved' && <Wand2 size={13} aria-hidden />}
        <span>{side.id === 'plain' ? t('chat.compare.plain') : t('chat.compare.improved')}</span>
        <span className="spacer" />
        <button type="button" className="btn sm primary" disabled={side.state !== 'done'} onClick={onKeep}>
          <Check size={12} /> {t('chat.compare.keep')}
        </button>
      </div>
      {side.id === 'improved' && side.state !== 'improving' && <ImprovedPrompt text={side.prompt} note={note} />}
      <div className="chat-compare-body">
        {side.state === 'improving' && side.prompt && <div className="improve-live">{side.prompt}</div>}
        {side.state === 'failed' ? (
          <div className="chat-compare-error">{side.error}</div>
        ) : (
          side.text && <ChatMarkdown text={side.text} />
        )}
        {(side.state === 'improving' || side.state === 'running') && (
          <div className="chat-working">
            <Loader2 size={13} className="spin" />{' '}
            {side.state === 'improving' ? t('chat.improve.improving') : t('chat.compare.answering')}
          </div>
        )}
      </div>
    </div>
  )
}
