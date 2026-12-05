import { useEffect, useMemo, useRef, useState } from 'react'
import type { Terminal } from '@xterm/xterm'
import { KeyRound, Loader2, Search, X } from 'lucide-react'
import { detectPasswordPrompt, type FillSource, type PasswordPrompt } from '../../../../shared/passwordPrompt'
import type { VaultEntryDescriptor } from '../../../../shared/vaultIndex'
import { withVaultUnlock } from '../../lib/withVaultUnlock'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'
import type { Server } from '../../types'

/**
 * A program in the terminal is asking for a password (sudo, ssh, a database
 * client, a key's passphrase): offer to type one from the vault.
 *
 * Offered, never done. Nothing is typed until the person picks which secret,
 * and Enter is never pressed for them, so they see the prompt take it and
 * decide. The value is looked up and written by the main process; this
 * component only ever holds the vault's names (`vaultIndex`), never a value.
 * Agents have no way to reach it.
 *
 * The secret goes to whatever is running in this terminal, which is why the
 * choice is the person's: a prompt is only text a program printed.
 */

interface Shown extends PasswordPrompt {
  /** Where the prompt is, so filling or closing it does not bring it back. */
  at: string
}

/** The prompt at the cursor, if the line up to the cursor is one. */
function promptAtCursor(term: Terminal): Shown | null {
  const buf = term.buffer.active
  if (buf.type !== 'normal') return null
  const row = buf.baseY + buf.cursorY
  const text = buf.getLine(row)?.translateToString(true, 0, buf.cursorX) ?? ''
  const found = detectPasswordPrompt(text)
  return found ? { ...found, at: `${row}:${text}` } : null
}

export function PasswordFill({
  term,
  server,
  fill
}: {
  term: Terminal | null
  /** The server this shell is on, when it is a shell on a server (not a container). */
  server?: Server
  fill: (source: FillSource) => Promise<{ ok: boolean; error?: string }>
}): React.JSX.Element | null {
  const t = useT()
  const [prompt, setPrompt] = useState<Shown | null>(null)
  const [closed, setClosed] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!term) return
    const check = (): void => setPrompt((was) => {
      const now = promptAtCursor(term)
      return was?.at === now?.at ? was : now
    })
    check()
    const a = term.onWriteParsed(check)
    const b = term.onCursorMove(check)
    return () => {
      a.dispose()
      b.dispose()
    }
  }, [term])

  // A new prompt starts with the picker shut.
  useEffect(() => setPicking(false), [prompt?.at])

  if (!prompt || !term || closed === prompt.at) return null

  // sudo asks for the password of the account it runs as. When that is not
  // the account this server is saved with, its stored password is not the one.
  const serverLogin =
    server && server.auth === 'password' && (prompt.kind !== 'sudo' || !prompt.user || prompt.user === server.username)
      ? server
      : undefined

  const run = async (source: FillSource): Promise<void> => {
    setBusy(true)
    try {
      const r = await withVaultUnlock(t('terminal.fill.unlockReason'), () => fill(source))
      if (r.ok) {
        setClosed(prompt.at)
        term.focus()
      } else toast(t('terminal.fill.failed', { error: r.error ?? t('terminal.port.noAnswer') }), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pw-fill" role="group" aria-label={t('terminal.fill.label')}>
      {picking && <VaultPicker onPick={(id) => void run({ kind: 'vault', entryId: id })} onClose={() => setPicking(false)} />}
      <div className="pw-fill-bar">
        <KeyRound size={13} aria-hidden />
        <span className="pw-fill-what">
          {prompt.kind === 'sudo'
            ? t('terminal.fill.sudo', { user: prompt.user ?? '' })
            : prompt.kind === 'passphrase'
              ? t('terminal.fill.passphrase')
              : t('terminal.fill.password')}
        </span>
        {busy && <Loader2 size={13} className="spin" aria-hidden />}
        {serverLogin && (
          <button
            className="btn sm primary"
            disabled={busy}
            title={t('terminal.fill.serverTitle')}
            onClick={() => void run({ kind: 'server', serverId: serverLogin.id })}
          >
            {t('terminal.fill.server', { user: serverLogin.username })}
          </button>
        )}
        <button className={serverLogin ? 'btn sm' : 'btn sm primary'} disabled={busy} onClick={() => setPicking((p) => !p)}>
          {t('terminal.fill.fromVault')}
        </button>
        <button
          className="icon-btn sm"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={() => {
            setClosed(prompt.at)
            term.focus()
          }}
        >
          <X size={12} />
        </button>
      </div>
    </div>
  )
}

/** The vault's entries that have a password, by name only. */
function VaultPicker({ onPick, onClose }: { onPick: (id: string) => void; onClose: () => void }): React.JSX.Element {
  const t = useT()
  const [entries, setEntries] = useState<VaultEntryDescriptor[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let alive = true
    void withVaultUnlock(t('terminal.fill.unlockReason'), async () => window.pmfOps?.vaultIndex.list())
      .then((r) => {
        if (!alive) return
        if (r?.ok) setEntries(r.entries.filter((e) => e.has.password))
        else setError(r?.error ?? t('terminal.port.noAnswer'))
      })
      .catch((err: unknown) => alive && setError(String(err)))
    input.current?.focus()
    return () => {
      alive = false
    }
  }, [t])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (entries ?? []).filter((e) => !q || e.name.toLowerCase().includes(q)).slice(0, 50)
  }, [entries, query])

  return (
    <div className="pw-fill-picker">
      <div className="pw-fill-search">
        <Search size={13} aria-hidden />
        <input
          ref={input}
          className="input sm"
          placeholder={t('terminal.fill.search')}
          aria-label={t('terminal.fill.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            if (e.key === 'Enter' && shown[0]) onPick(shown[0].id)
          }}
        />
      </div>
      {error ? (
        <div className="pw-fill-empty">{error}</div>
      ) : entries === null ? (
        <div className="pw-fill-empty">
          <Loader2 size={13} className="spin" aria-hidden />
        </div>
      ) : shown.length === 0 ? (
        <div className="pw-fill-empty">{entries.length ? t('terminal.fill.noMatch') : t('terminal.fill.empty')}</div>
      ) : (
        <ul className="pw-fill-list" role="listbox" aria-label={t('terminal.fill.fromVault')}>
          {shown.map((e) => (
            <li key={e.id}>
              <button className="pw-fill-entry" role="option" aria-selected={false} onClick={() => onPick(e.id)}>
                <span>{e.name}</span>
                <span className="faint">{e.kind === 'sshkey' ? t('terminal.fill.keyPassphrase') : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="faint pw-fill-note">{t('terminal.fill.note')}</div>
    </div>
  )
}
