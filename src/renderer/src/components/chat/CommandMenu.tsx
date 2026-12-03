import { useEffect, useRef, useState } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { applyCommand, commandTrigger, filterCommands, type ChatCommand } from '../../../../shared/chatCommands'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'
import { useCodexChat } from '../../store/codexChat'
import type { MessageKey } from '../../../../shared/i18n'

// The "/" menu over the message box: the provider's own commands (for Codex,
// its skills), as main last read them; see shared/chatCommands.ts. Typing
// filters it, the arrows move, Enter or Tab inserts, Escape closes it until
// the trigger is typed again.

const SCOPE_LABEL: Record<string, MessageKey> = {
  user: 'chat.commands.scope.user',
  repo: 'chat.commands.scope.repo',
  system: 'chat.commands.scope.system',
  admin: 'chat.commands.scope.admin'
}

export interface CommandMenuControl {
  /** Rendered above the message box, or null when the menu is closed. */
  menu: React.JSX.Element | null
  /** Call first from the box's keydown; true when the menu took the key. */
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean
  /** Call on change, click and caret moves, so the menu follows the caret. */
  onCaret: () => void
  /** Props for the box, for screen readers. */
  inputProps: {
    'aria-autocomplete': 'list'
    'aria-controls'?: string
    'aria-activedescendant'?: string
  }
}

const MENU_ID = 'chat-command-menu'

export function useCommandMenu(
  text: string,
  setText: (s: string) => void,
  box: React.RefObject<HTMLTextAreaElement | null>
): CommandMenuControl {
  const t = useT()
  const snapshot = useCodexChat((s) => s.commands)
  const loadCommands = useCodexChat((s) => s.loadCommands)
  const [caret, setCaret] = useState(0)
  const [active, setActive] = useState(0)
  /** Escape closes the menu for the trigger it was open on. */
  const [dismissed, setDismissed] = useState<string | null>(null)
  const placeCaret = useRef<number | null>(null)

  const trigger = commandTrigger(text, caret)
  const key = trigger ? `${trigger.trigger}${trigger.start}` : null
  const open = trigger !== null && key !== dismissed
  const items = trigger ? filterCommands(snapshot?.commands ?? [], trigger.query) : []

  // A different query starts at the top again.
  const query = trigger?.query
  useEffect(() => setActive(0), [query, key])
  // The trigger gone: a later one opens the menu again.
  useEffect(() => {
    if (!trigger && dismissed) setDismissed(null)
  }, [trigger, dismissed])
  // Opening the menu checks the list; main reads it again only when it is stale.
  useEffect(() => {
    if (open) void loadCommands()
  }, [open, loadCommands])
  // The caret goes after the inserted command once the text is in the box.
  useEffect(() => {
    const el = box.current
    if (el && placeCaret.current !== null) {
      el.setSelectionRange(placeCaret.current, placeCaret.current)
      setCaret(placeCaret.current)
      placeCaret.current = null
    }
  }, [text, box])

  const choose = (c: ChatCommand): void => {
    if (!trigger) return
    const next = applyCommand(text, caret, trigger.start, c)
    placeCaret.current = next.caret
    setText(next.text)
    box.current?.focus()
  }

  const onCaret = (): void => {
    const el = box.current
    if (el) setCaret(el.selectionStart ?? el.value.length)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || e.nativeEvent.isComposing) return false
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setDismissed(key)
      return true
    }
    if (!items.length) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((a) => (a + step + items.length) % items.length)
      return true
    }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      e.preventDefault()
      choose(items[Math.min(active, items.length - 1)])
      return true
    }
    return false
  }

  const providerName = t('chat.commands.codex')
  let body: React.ReactNode
  if (!snapshot || (snapshot.fetchedAt === null && snapshot.refreshing)) {
    body = (
      <div className="chat-cmd-empty">
        <Loader2 size={13} className="spin" /> {t('chat.commands.loading', { provider: providerName })}
      </div>
    )
  } else if (snapshot.fetchedAt === null) {
    body = (
      <div className="chat-cmd-empty">
        {t('chat.commands.none', { provider: providerName })}
        {snapshot.error ? <span className="chat-cmd-error">{snapshot.error}</span> : null}
      </div>
    )
  } else if (!snapshot.commands.length) {
    body = <div className="chat-cmd-empty">{t('chat.commands.emptyList', { provider: providerName })}</div>
  } else if (!items.length) {
    body = <div className="chat-cmd-empty">{t('chat.commands.noMatch', { query: trigger?.query ?? '' })}</div>
  } else {
    body = items.map((c, i) => (
      <div
        key={c.name}
        id={`${MENU_ID}-${i}`}
        role="option"
        aria-selected={i === active}
        className={clsx('chat-cmd-item', i === active && 'active')}
        // Keeps focus, and so the caret, in the message box.
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActive(i)}
        onClick={() => choose(c)}
      >
        <span className="chat-cmd-name">${c.name}</span>
        <span className="chat-cmd-desc">{c.description || (c.title !== c.name ? c.title : '')}</span>
        {c.scope && SCOPE_LABEL[c.scope] ? <span className="chat-cmd-scope">{t(SCOPE_LABEL[c.scope])}</span> : null}
      </div>
    ))
  }

  const menu = open ? (
    <div className="chat-cmd-menu" role="listbox" id={MENU_ID} aria-label={t('chat.commands.title', { provider: providerName })}>
      <div className="chat-cmd-head">
        <Sparkles size={12} />
        <span>{t('chat.commands.title', { provider: providerName })}</span>
        {snapshot?.refreshing && snapshot.fetchedAt !== null ? (
          <span className="chat-cmd-refresh" title={t('chat.commands.refreshing')}>
            <Loader2 size={11} className="spin" />
          </span>
        ) : null}
      </div>
      <div className="chat-cmd-list">{body}</div>
      <div className="chat-cmd-foot">{t('chat.commands.foot', { provider: providerName })}</div>
    </div>
  ) : null

  return {
    menu,
    onKeyDown,
    onCaret,
    inputProps: {
      'aria-autocomplete': 'list',
      ...(open ? { 'aria-controls': MENU_ID } : {}),
      ...(open && items.length ? { 'aria-activedescendant': `${MENU_ID}-${Math.min(active, items.length - 1)}` } : {})
    }
  }
}
