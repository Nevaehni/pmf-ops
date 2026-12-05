/**
 * Whether the line the cursor is on is a program asking for a password, so
 * the terminal can offer to fill it from the vault.
 *
 * Only the line the cursor sits at the end of counts: a prompt is waiting for
 * input there, and the same words anywhere else in the scrollback are output.
 * A prompt for a NEW password (`passwd`, `Retype new password:`) is not
 * offered, because the vault's copy of the old one is the wrong answer to it.
 */

export type PasswordPromptKind = 'sudo' | 'password' | 'passphrase'

export interface PasswordPrompt {
  kind: PasswordPromptKind
  /** The account sudo asks for, from `[sudo] password for alice:`. */
  user?: string
}

const SUDO = /\[sudo\] password for ([^\s:]+):\s*$/
const PASSPHRASE = /\bpassphrase(?: for .*)?:\s*$/i
const PASSWORD = /\bpassword(?: for .*)?:\s*$/i
const NOT_A_LOGIN = /\b(?:new|retype|re-enter|repeat|confirm|verify)\b[^:]*:\s*$/i

export function detectPasswordPrompt(line: string): PasswordPrompt | null {
  const text = line.replace(/\s+$/, ' ')
  if (!text.trim()) return null
  const sudo = SUDO.exec(text)
  if (sudo) return { kind: 'sudo', user: sudo[1] }
  if (NOT_A_LOGIN.test(text)) return null
  if (PASSPHRASE.test(text)) return { kind: 'passphrase' }
  if (PASSWORD.test(text)) return { kind: 'password' }
  return null
}

/** Which stored secret to type at a prompt: named by the renderer, looked up in main. */
export type FillSource = { kind: 'server'; serverId: string } | { kind: 'vault'; entryId: string }
