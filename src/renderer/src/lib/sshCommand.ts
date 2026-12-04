import type { Server } from '../types'

/**
 * `user@host` for an address, with IPv6 literals bracketed so a port can follow.
 */
function bracket(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

function quote(arg: string): string {
  return /^[A-Za-z0-9_@%+=:,./[\]-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`
}

/** `user@host:port`, as the viewbar shows it and "Copy address" copies it. */
export function serverAddress(server: Pick<Server, 'username' | 'host' | 'port'>): string {
  const who = server.username ? `${server.username}@` : ''
  return `${who}${bracket(server.host)}:${server.port}`
}

/**
 * The OpenSSH command that reaches this server from a plain terminal: the
 * user, the port when it is not 22, and the jump chain as `-J`.
 *
 * Credentials are deliberately absent. A key path is a fact about THIS machine
 * and a password is a secret; the person pasting this either has their own
 * key loaded or will be asked. A cloud server has no address of its own, so it
 * has no command, and a VPN cannot be expressed in one: both return null.
 */
export function sshCommandFor(server: Server): string | null {
  if (server.cloud || !server.host) return null
  const parts = ['ssh']
  if (server.port && server.port !== 22) parts.push('-p', String(server.port))
  const jumps = server.route
    .filter((h) => h.host)
    .map((h) => `${h.username ? `${h.username}@` : ''}${bracket(h.host)}${h.port && h.port !== 22 ? `:${h.port}` : ''}`)
  if (jumps.length) parts.push('-J', jumps.join(','))
  parts.push(`${server.username ? `${server.username}@` : ''}${server.host}`)
  return parts.map(quote).join(' ')
}
