// What the read-only Codex (main/services/codexHelper.ts) is asked and
// answers: the terminal's command helper, improve-prompt and compare.

/** Where a request is aimed, as the window describes the terminal it came from. */
export interface HelperContext {
  serverName?: string
  os?: string
  shell?: string
  cwd?: string
  /** A terminal on this computer: there is no server to look at. */
  local?: boolean
}

export interface ImproveOutcome {
  prompt: string
  /** The prompt was rewritten. */
  improved: boolean
  /** Why it was sent as written, when it was. */
  note?: 'timeout' | 'failed' | 'local'
}

export type HelperCommandResult =
  | { ok: true; command: string; explanation: string; improved?: ImproveOutcome }
  | { ok: false; error: string; improved?: ImproveOutcome }

export type TurnOutcome =
  | { ok: true; text: string; threadId: string; turnId: string | null }
  | { ok: false; error: string; timedOut?: true; threadId?: string }

/** Which step a streamed text belongs to: improving the prompt, or the answer. */
export type StreamPhase = 'improve' | 'answer'

/** Text as Codex writes it, for the request that named `streamId`. */
export interface HelperStream {
  streamId: string
  phase: StreamPhase
  text: string
}

export interface HelperCommandRequest {
  /** Names this request in the stream events it gets. */
  streamId?: string
  request: string
  context: HelperContext
  model?: string
  effort?: string
  attachments?: string[]
  improve?: boolean
  improveModel?: string
}

/**
 * The model improve-prompt asks: the one the user picked, else the first
 * offered whose id names Luna (the cheapest Codex model), else Codex's
 * default (undefined).
 */
export function improveModelOf(picked: string | undefined, offered: readonly { id: string }[]): string | undefined {
  if (picked) return picked
  return offered.find((m) => /luna/i.test(m.id))?.id
}
