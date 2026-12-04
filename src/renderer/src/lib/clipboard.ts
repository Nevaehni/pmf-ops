import { useApp } from '../store/app'
import { useClipHistory } from '../store/clipboardHistory'
import { toast } from '../store/toast'
import { t } from './i18n'

export interface CopyOptions {
  /** Where it came from, for the Clipboard view. */
  origin?: string
  tabId?: string
  paneId?: string
  /** A toast saying so; false for none (a terminal selection says nothing). */
  notify?: string | false
}

/**
 * Put text on the system clipboard, and in the clipboard history when that is
 * switched on.
 *
 * For text that is not a secret. Anything copied out of the vault, or any
 * credential, goes through its own path so it is never kept here.
 */
export function copyText(text: string, opts: CopyOptions = {}): void {
  if (!text) return
  recordClip(text, opts)
  // Main's clipboard first: the renderer's navigator.clipboard needs focus,
  // which a pop-out window or a context menu closing can take away.
  let done: Promise<unknown>
  try {
    const viaMain = window.pmfOps?.clipboard?.write
    done = viaMain ? Promise.resolve(viaMain(text)) : navigator.clipboard.writeText(text)
  } catch (e) {
    done = Promise.reject(e)
  }
  void done
    .then(() => {
      if (opts.notify) toast(opts.notify, 'ok')
    })
    .catch(() => toast(t('lib.clipboard.failed'), 'error'))
}

/** Add text the app copied by some other route to the history. */
export function recordClip(text: string, opts: CopyOptions = {}): void {
  if (useApp.getState().settings.clipboardHistory === false) return
  useClipHistory.getState().record({
    text,
    origin: opts.origin ?? t('lib.clipboard.originApp'),
    tabId: opts.tabId,
    paneId: opts.paneId
  })
}
