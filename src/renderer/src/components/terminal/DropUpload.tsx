import { useState } from 'react'
import { Upload } from 'lucide-react'
import { Modal } from '../common/Modal'
import { useApp } from '../../store/app'
import { toast } from '../../store/toast'
import { sftpConfigFor } from '../../lib/ssh'
import { withVaultUnlock } from '../../lib/withVaultUnlock'
import { errorText } from '../../lib/connectionError'
import { useT, t as tr } from '../../lib/i18n'
import type { Server } from '../../types'

/**
 * Files dragged onto a remote terminal go to the server, into the folder the
 * shell is in: the same SFTP channel the tab's Files view uses, without
 * leaving the terminal for it.
 *
 * Always asked first, naming the folder and any file it would replace, since a
 * drop is easy to make by accident and an upload can overwrite. A shell that
 * has not reported its folder sends them to the home folder, and the question
 * says so rather than guessing a folder from the prompt.
 */

interface Pending {
  paths: string[]
  dir: string
  /** The shell's folder was not known, so `dir` is the SFTP home. */
  home: boolean
  /** Names already in `dir`, which the upload replaces. Null: the folder could not be read. */
  clashes: string[] | null
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

/** Only a drag that carries files: a pane being moved carries text, and is the pane grid's. */
const carriesFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer.types).includes('Files')

export function useDropUpload(
  server: Server | undefined,
  paneId: string | undefined
): {
  over: boolean
  handlers: Partial<Pick<React.HTMLAttributes<HTMLDivElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>>
  dialog: React.JSX.Element | null
} {
  const [over, setOver] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  if (!server) return { over: false, handlers: {}, dialog: null }

  const key = server.id

  const prepare = async (files: File[]): Promise<void> => {
    const paths = files.map((f) => window.pmfOps?.sftp.pathFor(f)).filter((p): p is string => !!p)
    if (!paths.length) return
    try {
      const conn = await withVaultUnlock(tr('panel.files.unlockReason', { name: server.name }), async () =>
        window.pmfOps?.sftp.connect(key, sftpConfigFor(server))
      )
      if (!conn?.ok) {
        toast(tr('terminal.drop.failed', { error: conn?.error ?? tr('terminal.port.noAnswer') }), 'error')
        return
      }
      const cwd = paneId ? useApp.getState().tabCwd[paneId] : undefined
      const dir = cwd || conn.data?.home || '/'
      const listing = await window.pmfOps?.sftp.list(key, dir)
      const there = new Set((listing?.ok ? listing.data : undefined)?.map((x) => x.name) ?? [])
      setPending({
        paths,
        dir,
        home: !cwd,
        clashes: listing?.ok ? paths.map(baseName).filter((n) => there.has(n)) : null
      })
    } catch (err) {
      toast(tr('terminal.drop.failed', { error: errorText(err) }), 'error')
    }
  }

  const run = async ({ paths, dir }: Pending): Promise<void> => {
    setPending(null)
    toast(tr('terminal.drop.uploading', { count: paths.length, dir }), 'info')
    const res = await window.pmfOps?.sftp.upload(key, paths, dir)
    const sum = res?.data
    if (!res?.ok && !sum) {
      toast(tr('panel.files.upload.nothingDetail', { dir, error: res?.error ?? tr('terminal.port.noAnswer') }), 'error')
      return
    }
    if (sum?.uploaded.length) toast(tr('panel.files.upload.done', { count: sum.uploaded.length, dir }), 'ok')
    for (const f of sum?.failed ?? []) toast(tr('terminal.drop.fileFailed', { name: f.name, error: f.error }), 'error')
    // Replacing these risks a half-written file, which the Files view asks
    // about one by one; a terminal drop does not overwrite in place.
    if (sum?.needsInPlace?.length)
      toast(tr('terminal.drop.inPlace', { names: sum.needsInPlace.map((x) => x.name).join(', ') }), 'error')
    if (sum?.leftover?.length)
      toast(
        sum.leftover.length === 1
          ? tr('panel.files.leftover.oneServer', { paths: sum.leftover[0] })
          : tr('panel.files.leftover.manyServer', { count: sum.leftover.length, paths: sum.leftover.join(', ') }),
        'error'
      )
  }

  return {
    over,
    handlers: {
      onDragOver: (e) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!over) setOver(true)
      },
      onDragLeave: (e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setOver(false)
      },
      onDrop: (e) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        setOver(false)
        void prepare(Array.from(e.dataTransfer.files))
      }
    },
    dialog: pending ? <DropConfirm pending={pending} server={server.name} onCancel={() => setPending(null)} onConfirm={() => void run(pending)} /> : null
  }
}

function DropConfirm({
  pending,
  server,
  onCancel,
  onConfirm
}: {
  pending: Pending
  server: string
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useT()
  const { paths, dir, home, clashes } = pending
  return (
    <Modal
      title={t('terminal.drop.title', { count: paths.length })}
      subtitle={t('terminal.drop.where', { dir, server })}
      onClose={onCancel}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" onClick={onConfirm} autoFocus>
            <Upload size={13} /> {clashes?.length ? t('terminal.drop.replace') : t('terminal.drop.upload')}
          </button>
        </>
      }
    >
      <ul className="drop-upload-list mono">
        {paths.map((p) => (
          <li key={p}>{baseName(p)}</li>
        ))}
      </ul>
      {home && <p className="faint">{t('terminal.drop.homeNote')}</p>}
      {clashes === null ? (
        <p className="drop-upload-warn">{t('terminal.drop.unchecked', { dir })}</p>
      ) : clashes.length ? (
        <p className="drop-upload-warn">{t('terminal.drop.clashes', { names: clashes.join(', '), count: clashes.length })}</p>
      ) : null}
    </Modal>
  )
}

/** The outline shown while files are held over the terminal. */
export function DropHint({ dir }: { dir?: string }): React.JSX.Element {
  const t = useT()
  return (
    <div className="drop-upload-hint" aria-hidden>
      <Upload size={18} />
      <span>{dir ? t('terminal.drop.hintDir', { dir }) : t('terminal.drop.hint')}</span>
    </div>
  )
}
