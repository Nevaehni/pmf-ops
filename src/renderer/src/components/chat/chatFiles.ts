import type { Translate } from '../../../../shared/i18n'

// Files added to a chat message by drag and drop, paste or the paperclip.
//
// Images go to main (codexChat:attach), which keeps them under the chat folder
// and returns an id; the message sends the id and Codex gets the image. Text
// files are read here and sent as part of the message, each in a <file> block
// with its name. Anything else (a PDF, an archive, a binary) is refused with a
// reason, rather than sent as noise.

export interface PendingFile {
  key: string
  name: string
  kind: 'image' | 'text'
  state: 'loading' | 'ready' | 'error'
  /** An image's id from main. */
  id?: string
  /** A text file's contents. */
  text?: string
  error?: string
}

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_TEXT_BYTES = 256 * 1024
export const MAX_FILES = 10

/** A NUL byte, or a lot of replacement characters, means it is not text. */
export function looksBinary(text: string): boolean {
  if (text.includes('\u0000')) return true
  const bad = (text.match(/\uFFFD/g) ?? []).length
  return text.length > 0 && bad / text.length > 0.01
}

let seq = 0

export async function readDroppedFiles(
  files: File[],
  current: () => PendingFile[],
  update: (change: (current: PendingFile[]) => PendingFile[]) => void,
  fail: (message: string) => void,
  t: Translate,
  /** Where images are kept: the Chat's folder unless a caller has its own (the command helper). */
  attach?: (mime: string, bytes: ArrayBuffer) => Promise<{ ok: true; id: string } | { ok: false; error: string }>
): Promise<void> {
  const api = attach ? { attach } : window.pmfOps?.codexChat
  const room = MAX_FILES - current().length
  if (files.length > room) fail(t('chat.files.tooMany', { max: MAX_FILES }))
  for (const file of files.slice(0, Math.max(0, room))) {
    const key = `f${++seq}`
    const image = IMAGE_TYPES.includes(file.type)
    const set = (patch: Partial<PendingFile>): void => update((cur) => cur.map((f) => (f.key === key ? { ...f, ...patch } : f)))
    if (image) {
      if (file.size > MAX_IMAGE_BYTES) {
        fail(t('chat.files.imageTooBig', { name: file.name }))
        continue
      }
      update((cur) => [...cur, { key, name: file.name || 'image.png', kind: 'image', state: 'loading' }])
      const r = await api?.attach(file.type, await file.arrayBuffer()).catch((err: unknown) => ({ ok: false as const, error: String(err) }))
      if (r?.ok) set({ state: 'ready', id: r.id })
      else {
        update((cur) => cur.filter((f) => f.key !== key))
        fail(t('chat.files.failed', { name: file.name, error: r && !r.ok ? r.error : t('chat.notAvailable') }))
      }
      continue
    }
    if (file.size > MAX_TEXT_BYTES) {
      fail(t('chat.files.textTooBig', { name: file.name }))
      continue
    }
    const text = await file.text().catch(() => null)
    if (text === null || looksBinary(text)) {
      fail(t('chat.files.unsupported', { name: file.name }))
      continue
    }
    update((cur) => [...cur, { key, name: file.name || 'pasted.txt', kind: 'text', state: 'ready', text }])
  }
}
