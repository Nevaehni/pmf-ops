#!/usr/bin/env node
// A stand-in for `codex app-server`: newline-delimited JSON-RPC on stdio, so
// the chat service is tested against a real process and real pipes.
//
// It answers the calls the chat makes with fixed results, and reports what it
// was given as a `fake/seen` notification (the method, params, its argv and
// whether the bearer variable was set, never its value), so a test can see
// exactly what the service sent. A turn whose text is "approve" asks for an
// approval and reports the answer as `fake/answer`.
//
// Flags: --fail-init  answer initialize with an error.
//        --exit-now   exit before reading anything.

const argv = process.argv.slice(2)
if (argv.includes('--exit-now')) process.exit(3)

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)
const seen = (method, params) =>
  send({
    method: 'fake/seen',
    params: { method, params, argv, tokenSet: typeof process.env.PMF_OPS_CHAT_TOKEN === 'string' && process.env.PMF_OPS_CHAT_TOKEN.length > 0 }
  })

let approvalId = 1000
const waiting = new Map()
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl)
    buf = buf.slice(nl + 1)
    if (!line.trim()) continue
    const m = JSON.parse(line)
    if (m.method === undefined && waiting.has(m.id)) {
      send({ method: 'fake/answer', params: { id: m.id, result: m.result ?? null, error: m.error ?? null } })
      waiting.delete(m.id)
      continue
    }
    if (m.id === undefined) continue // a notification, e.g. initialized
    seen(m.method, m.params)
    switch (m.method) {
      case 'initialize':
        if (argv.includes('--fail-init')) send({ id: m.id, error: { code: -1, message: 'cannot start' } })
        else send({ id: m.id, result: { userAgent: 'fake' } })
        break
      case 'thread/start':
        send({ id: m.id, result: { thread: { id: 'thread-1', preview: '', createdAt: 1, updatedAt: 1 } } })
        break
      case 'turn/start': {
        const turn = { id: 'turn-1', items: [], status: 'inProgress', error: null }
        send({ id: m.id, result: { turn } })
        send({ method: 'turn/started', params: { threadId: m.params.threadId, turn } })
        const text = m.params.input?.[0]?.text
        if (text === 'approve') {
          const id = approvalId++
          waiting.set(id, true)
          send({ id, method: 'item/commandExecution/requestApproval', params: { threadId: m.params.threadId, turnId: 'turn-1', itemId: 'i1', command: 'ls' } })
          // A request this app does not handle: must be refused, not left waiting.
          const other = approvalId++
          waiting.set(other, true)
          send({ id: other, method: 'item/tool/requestUserInput', params: { threadId: m.params.threadId } })
        } else {
          send({ method: 'item/agentMessage/delta', params: { threadId: m.params.threadId, turnId: 'turn-1', itemId: 'a1', delta: 'Hi' } })
          send({ method: 'turn/completed', params: { threadId: m.params.threadId, turn: { ...turn, status: 'completed' } } })
        }
        break
      }
      default:
        send({ id: m.id, result: { ok: true } })
    }
  }
})
