// One conversation's state, built from what Codex streams.
//
// Pure, so it is tested without a window or a Codex: every function takes the
// state and returns a new one. Codex sends an item when it starts, deltas while
// it runs and the whole item again when it completes, and the completed item is
// the authoritative one, so deltas only ever fill in until it arrives.

import { readItem, readTurn, type ChatItem, type ChatTurn } from '../../../shared/codexChat'

export interface Conversation {
  threadId: string | null
  turns: ChatTurn[]
  /** A passing note from Codex, such as "Reconnecting... 2/5". Cleared by progress. */
  notice: string | null
}

export const emptyConversation = (threadId: string | null = null): Conversation => ({ threadId, turns: [], notice: null })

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
      return { ...withTurn(c, turn.id, (t) => ({ ...t, status: 'inProgress', error: null })), notice: null }
    }
    case 'turn/completed': {
      const turn = readTurn(p.turn)
      if (!turn) return c
      return {
        ...withTurn(c, turn.id, (t) => ({
          ...t,
          status: turn.status,
          error: turn.error,
          // Completed items are authoritative; keep any the notification left out.
          items: turn.items.length ? mergeItems(t.items, turn.items) : t.items
        })),
        notice: null
      }
    }
    case 'item/started':
    case 'item/completed': {
      const item = readItem(p.item)
      if (!item || !turnId) return c
      return { ...withTurn(c, turnId, (t) => upsert(t, item)), notice: null }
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
