// One conversation's state, built from what Codex streams.
//
// Pure, so it is tested without a window or a Codex: every function takes the
// state and returns a new one. Codex sends an item when it starts, deltas while
// it runs and the whole item again when it completes, and the completed item is
// the authoritative one, so deltas only ever fill in until it arrives.
//
// A message the person sends is shown at once, as `pending`, and stays until
// Codex echoes it back as the turn's userMessage. Codex does not echo it until
// the turn has really started, which on a new conversation is a second or two
// later, while it starts its MCP servers; without this the message left the box
// and was nowhere on screen until then.

import { readItem, readTurn, type ChatItem, type ChatTurn } from '../../../shared/codexChat'

/** A message sent and not yet echoed back by Codex. */
export interface PendingMessage {
  /** Local, never one of Codex's ids. */
  id: string
  text: string
  images: number
  /** The turn it opens, once known: from turn/start's answer or turn/started. */
  turnId: string | null
}

export interface Conversation {
  threadId: string | null
  turns: ChatTurn[]
  /** A passing note from Codex, such as "Reconnecting... 2/5". Cleared by progress. */
  notice: string | null
  pending: PendingMessage | null
}

export const emptyConversation = (threadId: string | null = null): Conversation => ({ threadId, turns: [], notice: null, pending: null })

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})

/** The turn still running, if any. */
export function activeTurn(c: Conversation): ChatTurn | null {
  for (let i = c.turns.length - 1; i >= 0; i--) if (c.turns[i].status === 'inProgress') return c.turns[i]
  return null
}

function withTurn(c: Conversation, turnId: string, change: (t: ChatTurn) => ChatTurn): Conversation {
  const at = c.turns.findIndex((t) => t.id === turnId)
  if (at === -1) {
    const fresh: ChatTurn = { id: turnId, items: [], status: 'inProgress', error: null }
    return { ...c, turns: [...c.turns, change(fresh)] }
  }
  const turns = c.turns.slice()
  turns[at] = change(turns[at])
  return { ...c, turns }
}

function withItem(t: ChatTurn, itemId: string, make: () => ChatItem, change: (i: ChatItem) => ChatItem): ChatTurn {
  const at = t.items.findIndex((i) => i.id === itemId)
  if (at === -1) return { ...t, items: [...t.items, change(make())] }
  const items = t.items.slice()
  items[at] = change(items[at])
  return { ...t, items }
}

function upsert(t: ChatTurn, item: ChatItem): ChatTurn {
  return withItem(t, item.id, () => item, () => item)
}

/** The message just sent, on screen before Codex has it. */
export function withPending(c: Conversation, p: { id: string; text: string; images: number }): Conversation {
  return { ...c, pending: { ...p, turnId: null } }
}

/** The turn the pending message opens, once Codex says which it is. */
export function bindPending(c: Conversation, turnId: string | null): Conversation {
  if (!c.pending || c.pending.turnId || !turnId) return c
  // Already echoed while turn/start's answer was on its way.
  const turn = c.turns.find((t) => t.id === turnId)
  if (turn && turn.items.some((i) => i.type === 'userMessage')) return { ...c, pending: null }
  return { ...c, pending: { ...c.pending, turnId } }
}

/** Sending failed: the message goes back to the box, not into the conversation. */
export function dropPending(c: Conversation, id?: string): Conversation {
  if (!c.pending || (id !== undefined && c.pending.id !== id)) return c
  return { ...c, pending: null }
}

function pendingItem(p: PendingMessage, stillPending: boolean): ChatItem {
  const content = [
    ...(p.text ? [{ type: 'text', text: p.text }] : []),
    ...Array.from({ length: p.images }, () => ({ type: 'localImage' }))
  ]
  return { type: 'userMessage', id: p.id, content, ...(stillPending ? { pending: true } : {}) }
}

/**
 * The turns as they are shown: the pending message at the top of its turn, or
 * in a turn of its own after the others while Codex has not started one.
 */
export function visibleTurns(c: Conversation): ChatTurn[] {
  const p = c.pending
  if (!p) return c.turns
  const at = p.turnId ? c.turns.findIndex((t) => t.id === p.turnId) : -1
  if (at === -1) return [...c.turns, { id: p.id, items: [pendingItem(p, true)], status: 'inProgress', error: null }]
  const turns = c.turns.slice()
  turns[at] = { ...turns[at], items: [pendingItem(p, true), ...turns[at].items] }
  return turns
}

/**
 * Something the window adds to the conversation itself, such as the "/usage"
 * card: a turn of its own, after the others, that Codex never sees.
 */
export function withLocalItem(c: Conversation, item: ChatItem): Conversation {
  return { ...c, turns: [...c.turns, { id: `local-${item.id}`, items: [item], status: 'completed', error: null, local: true }] }
}

/** Turns Codex knows, leaving out the window's own. */
export const codexTurns = (c: Conversation): ChatTurn[] => c.turns.filter((t) => !t.local)

/** A message is on its way: nothing else can be sent until it has started. */
export const isBusy = (c: Conversation): boolean => c.pending !== null || activeTurn(c) !== null

/** History loaded from Codex, oldest turn first. */
export function withHistory(c: Conversation, rawTurns: unknown[]): Conversation {
  const turns = rawTurns.map(readTurn).filter((t): t is ChatTurn => t !== null)
  const known = new Set(turns.map((t) => t.id))
  // Turns that streamed in while the history was loading stay.
  return { ...c, turns: [...turns, ...c.turns.filter((t) => !known.has(t.id))] }
}

/** One notification from Codex. Ones for another conversation are ignored. */
export function applyNotification(c: Conversation, method: string, rawParams: unknown): Conversation {
  const p = obj(rawParams)
  if (typeof p.threadId === 'string' && c.threadId !== null && p.threadId !== c.threadId) return c
  const turnId = typeof p.turnId === 'string' ? p.turnId : null
  const itemId = typeof p.itemId === 'string' ? p.itemId : null
  const delta = typeof p.delta === 'string' ? p.delta : ''

  switch (method) {
    case 'turn/started': {
      const turn = readTurn(p.turn)
      if (!turn) return c
      // The first turn to start after a send is the one it opened.
      return bindPending({ ...withTurn(c, turn.id, (t) => ({ ...t, status: 'inProgress', error: null })), notice: null }, turn.id)
    }
    case 'turn/completed': {
      const turn = readTurn(p.turn)
      if (!turn) return c
      const done: Conversation = {
        ...withTurn(c, turn.id, (t) => ({
          ...t,
          status: turn.status,
          error: turn.error,
          // Completed items are authoritative; keep any the notification left out.
          items: turn.items.length ? mergeItems(t.items, turn.items) : t.items
        })),
        notice: null
      }
      return settlePending(done, turn.id)
    }
    case 'item/started':
    case 'item/completed': {
      const item = readItem(p.item)
      if (!item || !turnId) return c
      const next = { ...withTurn(c, turnId, (t) => upsert(t, item)), notice: null }
      // Codex's echo of the message sent takes the place of the pending one.
      if (item.type === 'userMessage' && next.pending && (next.pending.turnId === null || next.pending.turnId === turnId)) {
        return { ...next, pending: null }
      }
      return next
    }
    case 'item/agentMessage/delta': {
      if (!turnId || !itemId) return c
      return {
        ...withTurn(c, turnId, (t) =>
          withItem(
            t,
            itemId,
            () => ({ type: 'agentMessage', id: itemId, text: '' }),
            (i) => (i.type === 'agentMessage' ? { ...i, text: i.text + delta } : i)
          )
        ),
        notice: null
      }
    }
    case 'item/reasoning/summaryTextDelta': {
      if (!turnId || !itemId) return c
      const index = typeof p.summaryIndex === 'number' ? p.summaryIndex : 0
      return withTurn(c, turnId, (t) =>
        withItem(
          t,
          itemId,
          () => ({ type: 'reasoning', id: itemId, summary: [] }),
          (i) => {
            if (i.type !== 'reasoning') return i
            const summary = i.summary.slice()
            while (summary.length <= index) summary.push('')
            summary[index] += delta
            return { ...i, summary }
          }
        )
      )
    }
    case 'item/commandExecution/outputDelta': {
      if (!turnId || !itemId) return c
      return withTurn(c, turnId, (t) =>
        withItem(
          t,
          itemId,
          () => ({ type: 'commandExecution', id: itemId, command: '', status: 'inProgress', aggregatedOutput: null, exitCode: null }),
          (i) => (i.type === 'commandExecution' ? { ...i, aggregatedOutput: (i.aggregatedOutput ?? '') + delta } : i)
        )
      )
    }
    // Older Codex versions say a compaction happened this way rather than with
    // a contextCompaction item: shown the same, once.
    case 'thread/compacted': {
      if (!turnId) return { ...c, notice: null }
      return {
        ...withTurn(c, turnId, (t) =>
          t.items.some((i) => i.type === 'contextCompaction') ? t : upsert(t, { type: 'contextCompaction', id: `compacted-${turnId}` })
        ),
        notice: null
      }
    }
    case 'error': {
      const err = obj(p.error)
      const message = typeof err.message === 'string' ? err.message : ''
      if (p.willRetry === true) return { ...c, notice: message || null }
      if (!turnId) return { ...c, notice: message || null }
      return { ...withTurn(c, turnId, (t) => ({ ...t, error: { message } })), notice: null }
    }
    default:
      return c
  }
}

/**
 * A turn ended without Codex ever echoing the message that opened it: keep the
 * message in the turn, no longer pending, rather than lose it.
 */
function settlePending(c: Conversation, turnId: string): Conversation {
  const p = c.pending
  if (!p || p.turnId !== turnId) return c
  const settled = withTurn(c, turnId, (t) =>
    t.items.some((i) => i.type === 'userMessage') ? t : { ...t, items: [pendingItem(p, false), ...t.items] }
  )
  return { ...settled, pending: null }
}

function mergeItems(have: ChatItem[], authoritative: ChatItem[]): ChatItem[] {
  const byId = new Map(authoritative.map((i) => [i.id, i]))
  const merged = have.map((i) => byId.get(i.id) ?? i)
  const seen = new Set(have.map((i) => i.id))
  return [...merged, ...authoritative.filter((i) => !seen.has(i.id))]
}

/** A short title for a conversation in the list. */
export function threadTitle(t: { name: string | null; preview: string }, fallback: string): string {
  const raw = (t.name ?? '').trim() || t.preview.trim()
  if (!raw) return fallback
  const line = raw.split('\n')[0]
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}
