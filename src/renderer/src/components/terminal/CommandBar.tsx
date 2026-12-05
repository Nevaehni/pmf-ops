import { useEffect, useReducer, useState } from 'react'
import type { Terminal } from '@xterm/xterm'
import { Check, ChevronDown, ChevronUp, Copy, CornerDownLeft, Loader2, Sparkles, X } from 'lucide-react'
import { blockState, blockText, formatDuration, stepCommand, type CommandBlocks } from '../../lib/commandBlocks'
import { liveTerminal } from '../../lib/terminalRegistry'
import { useApp } from '../../store/app'
import { useEngine } from '../../store/aiEngines'
import { toast } from '../../store/toast'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { MenuButton } from '../common/MenuButton'

/**
 * Rendered inside the terminal's `.cmd-bar-wrap`, the stack of things that sit
 * over its bottom-right corner.
 *
 * The last command, as a block: whether it worked, what it exited with and how
 * long it took, and what can be done with it. Previous and next step through
 * the commands in the scrollback (also Ctrl+Shift+Up and Down), and the bar
 * then describes the one stepped to.
 *
 * Shown only where the shell reports its commands (OSC 133): PMF Ops's local
 * shells with shell integration on, and any remote shell whose own dotfiles
 * emit the marks. Without them nothing is guessed from the screen.
 */

export function CommandBar({
  blocks,
  term,
  paneId,
  serverId
}: {
  blocks: CommandBlocks
  term: Terminal | null
  paneId?: string
  serverId?: string
}): React.JSX.Element | null {
  const t = useT()
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [hiddenFor, setHiddenFor] = useState<number | null>(null)
  const [explain, setExplain] = useState<
    { id: number; busy: boolean; error?: string; explanation?: string; fix?: string } | null
  >(null)
  const engine = useEngine()

  useEffect(() => blocks.onChange(redraw), [blocks])

  const block = blocks.selected()
  const state = block ? blockState(block) : null

  // A running command's clock ticks.
  useEffect(() => {
    if (state !== 'running') return
    const h = setInterval(redraw, 1000)
    return () => clearInterval(h)
  }, [state])

  if (!block || !term || state === 'prompt') return null
  // Closed for this command; the next one brings the bar back.
  if (hiddenFor === block.id && !blocks.hasSelection()) return null

  const ms = (block.endedAt ?? Date.now()) - (block.startedAt ?? Date.now())
  const stepped = blocks.hasSelection()
  const text = (): { command: string; output: string } => blockText(term, block)

  const copy = (what: 'command' | 'output' | 'both'): void => {
    const { command, output } = text()
    const value = what === 'command' ? command : what === 'output' ? output : `$ ${command}\n${output}`
    if (!value) {
      toast(t('terminal.blocks.nothingToCopy'), 'info')
      return
    }
    void window.pmfOps?.clipboard.write(value)
    toast(t('terminal.blocks.copied'), 'ok')
  }

  const ask = async (): Promise<void> => {
    const { command, output } = text()
    setExplain({ id: block.id, busy: true })
    const r = await window.pmfOps?.aiCommand?.explain({
      engine,
      ...(useApp.getState().settings.aiCommandChoice?.[engine] ?? {}),
      command,
      exit: block.exit ?? null,
      output,
      serverId,
      cwd: paneId ? useApp.getState().tabCwd[paneId] : undefined
    })
    if (!r) return setExplain(null)
    setExplain(r.ok ? { id: block.id, busy: false, explanation: r.explanation, fix: r.fix } : { id: block.id, busy: false, error: r.error })
  }

  /** Typed at the prompt, never run: the person reads it and presses Enter. */
  const insert = (cmd: string): void => {
    const live = paneId ? liveTerminal(paneId) : undefined
    if (!live) return
    if (live.prompt().running || term.buffer.active.type !== 'normal') {
      toast(t('terminal.blocks.busy'), 'error')
      return
    }
    live.write(cmd)
    setExplain(null)
    term.scrollToBottom()
    term.focus()
  }

  const shown = explain && explain.id === block.id ? explain : null

  return (
    <>
      {shown && (
        <div className="cmd-explain" role="dialog" aria-label={t('terminal.blocks.explainTitle')}>
          <div className="cmd-explain-head">
            <Sparkles size={13} aria-hidden />
            <b>{t('terminal.blocks.explainTitle')}</b>
            <span className="spacer" />
            <button className="icon-btn sm" aria-label={t('common.close')} title={t('common.close')} onClick={() => setExplain(null)}>
              <X size={13} />
            </button>
          </div>
          {shown.busy ? (
            <div className="row faint cmd-explain-busy">
              <Loader2 size={13} className="spin" /> {t('terminal.blocks.explaining')}
            </div>
          ) : shown.error ? (
            <div className="cmd-explain-error">{shown.error}</div>
          ) : (
            <>
              <p className="cmd-explain-text selectable">{shown.explanation}</p>
              {shown.fix && (
                <div className="cmd-explain-fix">
                  <code className="mono selectable">{shown.fix}</code>
                  <button className="btn sm primary" onClick={() => insert(shown.fix!)} title={t('terminal.blocks.insertTitle')}>
                    <CornerDownLeft size={13} /> {t('terminal.blocks.insert')}
                  </button>
                  <button
                    className="icon-btn sm"
                    aria-label={t('common.copy')}
                    title={t('common.copy')}
                    onClick={() => {
                      void window.pmfOps?.clipboard.write(shown.fix!)
                      toast(t('terminal.blocks.copied'), 'ok')
                    }}
                  >
                    <Copy size={13} />
                  </button>
                </div>
              )}
              <div className="faint cmd-explain-note">{t('terminal.blocks.explainNote')}</div>
            </>
          )}
        </div>
      )}
      <div className={clsx('cmd-bar', `cmd-${state}`)} role="status">
        <span className="cmd-state" aria-hidden>
          {state === 'running' ? <Loader2 size={12} className="spin" /> : state === 'failed' ? <X size={12} /> : <Check size={12} />}
        </span>
        <span className="cmd-summary">
          {state === 'running'
            ? t('terminal.blocks.running', { time: formatDuration(ms) })
            : state === 'failed'
              ? t('terminal.blocks.failed', { exit: block.exit ?? '?', time: formatDuration(ms) })
              : t('terminal.blocks.ok', { time: formatDuration(ms) })}
        </span>
        {stepped && <span className="cmd-stepped">{t('terminal.blocks.position', { n: blocks.commands().indexOf(block) + 1, total: blocks.commands().length })}</span>}
        <button
          className="icon-btn sm"
          aria-label={t('terminal.blocks.prev')}
          title={t('terminal.blocks.prev')}
          onClick={() => stepCommand(term, blocks, -1)}
        >
          <ChevronUp size={13} />
        </button>
        <button
          className="icon-btn sm"
          aria-label={t('terminal.blocks.next')}
          title={t('terminal.blocks.next')}
          disabled={!stepped}
          onClick={() => stepCommand(term, blocks, 1)}
        >
          <ChevronDown size={13} />
        </button>
        <MenuButton
          label={t('terminal.blocks.copy')}
          icon={<Copy size={13} />}
          variant="secondary"
          size="sm"
          entries={[
            { label: t('terminal.blocks.copyCommand'), onClick: () => copy('command') },
            { label: t('terminal.blocks.copyOutput'), onClick: () => copy('output') },
            { label: t('terminal.blocks.copyBoth'), onClick: () => copy('both') }
          ]}
        />
        {state === 'failed' && (
          <button className="btn sm cmd-why" onClick={() => void ask()} disabled={shown?.busy}>
            <Sparkles size={12} /> {t('terminal.blocks.why')}
          </button>
        )}
        <button
          className="icon-btn sm"
          aria-label={t('terminal.blocks.hide')}
          title={t('terminal.blocks.hide')}
          onClick={() => {
            setHiddenFor(blocks.last()?.id ?? block.id)
            if (stepped) {
              blocks.clearSelection()
              term.scrollToBottom()
            }
            setExplain(null)
          }}
        >
          <X size={12} />
        </button>
      </div>
    </>
  )
}
