import type { ServerStatus } from '../types'

/**
 * Which terminal sessions to each saved server are connecting or live, and the
 * one status the sidebar's dot shows for all of them.
 *
 * Reported from the running app: "the green dot makes it seem the connection is
 * kept online until the app closes". It was, as far as the dot could tell, for
 * two reasons that compounded:
 *
 *  - Closing a tab never said so. The session hook unsubscribed from the close
 *    event before closing the session, so the 'offline' that event carries was
 *    never delivered, and nothing else ever set the server back.
 *  - The status was last-writer-wins across every session to the server. Two
 *    panes on one host, one of them closed, and the host read offline while a
 *    shell on it was still open -- or online after every shell had gone,
 *    depending on which event happened to arrive last.
 *
 * So each session reports its own phase here and the server's status is derived
 * from all of them: online while any session is, connecting while one is still
 * dialling, offline once none are left.
 *
 * Module state rather than store state: nothing renders it directly, it must
 * never be persisted (a session id means nothing after a restart), and the store
 * only needs the one derived value it already holds in `Server.status`.
 */
export type SessionPhase = 'connecting' | 'online' | 'offline'

const bySession = new Map<string, Map<string, Exclude<SessionPhase, 'offline'>>>()

/** Record one session's phase and return the status its server now has. */
export function trackServerSession(serverId: string, sessionId: string, phase: SessionPhase): ServerStatus {
  let mine = bySession.get(serverId)
  if (phase === 'offline') {
    mine?.delete(sessionId)
    if (mine && mine.size === 0) bySession.delete(serverId)
  } else {
    if (!mine) {
      mine = new Map()
      bySession.set(serverId, mine)
    }
    mine.set(sessionId, phase)
  }
  return serverStatusOf(serverId)
}

/** The status every live session to this server adds up to. */
export function serverStatusOf(serverId: string): ServerStatus {
  const phases = [...(bySession.get(serverId)?.values() ?? [])]
  if (phases.includes('online')) return 'online'
  if (phases.includes('connecting')) return 'connecting'
  return 'offline'
}

/** How many terminal sessions to this server are connecting or open. */
export function liveSessionCount(serverId: string): number {
  return bySession.get(serverId)?.size ?? 0
}

/**
 * Forget every session to one server.
 *
 * For Disconnect, which closes all of them at once: each would report its own
 * 'offline' as its pane unmounts, but the dot should not wait on React to say
 * what the user just did.
 */
export function forgetServerSessions(serverId: string): void {
  bySession.delete(serverId)
}

/** Tests only: forget every session. */
export function resetServerSessions(): void {
  bySession.clear()
}
