// Handing an alert to a local AI agent: the request the window sends and the
// answer it gets. See main/services/agentHandoff.ts for how the agent is kept
// from changing anything without approval.

import type { LocalShellKind } from './local'

export type HandoffAgent = 'claude' | 'codex'

/**
 * The only two profiles a handoff can use. Read only refuses every change;
 * Ask first sends every change to the person for approval. Auto, Bypass and
 * Custom are not offered and are refused by main if asked for.
 */
export type HandoffMode = 'readOnly' | 'ask'

export const HANDOFF_MODES: readonly HandoffMode[] = ['ask', 'readOnly']

export interface HandoffBrief {
  server: string
  workspace: string
  /** The alert, in a few words: "Failed services", "Disk 91%". */
  summary: string
  units?: string[]
}

export interface HandoffRequest {
  agent: HandoffAgent
  mode: HandoffMode
  workspaceId: string
  shellKind: LocalShellKind
  brief: HandoffBrief
}

export type HandoffResult = { ok: true; sessionId: string; command: string } | { ok: false; error: string }

const SHELL_KINDS: readonly LocalShellKind[] = ['posix', 'cmd', 'powershell', 'pwsh', 'gitbash', 'msys2', 'wsl']

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null)

/** Checks a request from the window. Null for anything malformed, including a
 *  profile other than Read only or Ask first. */
export function parseHandoffRequest(v: unknown): HandoffRequest | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  if (r.agent !== 'claude' && r.agent !== 'codex') return null
  if (!HANDOFF_MODES.includes(r.mode as HandoffMode)) return null
  if (!SHELL_KINDS.includes(r.shellKind as LocalShellKind)) return null
  const workspaceId = str(r.workspaceId, 200)
  const b = r.brief as Record<string, unknown> | undefined
  if (!workspaceId || !b || typeof b !== 'object') return null
  const server = str(b.server, 500)
  const workspace = str(b.workspace ?? '', 500)
  const summary = str(b.summary, 1000)
  if (server === null || workspace === null || summary === null) return null
  const units = Array.isArray(b.units) ? b.units.filter((u): u is string => typeof u === 'string').slice(0, 50) : undefined
  return {
    agent: r.agent,
    mode: r.mode as HandoffMode,
    workspaceId,
    shellKind: r.shellKind as LocalShellKind,
    brief: { server, workspace, summary, units }
  }
}
