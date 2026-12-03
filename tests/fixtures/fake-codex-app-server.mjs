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
//        --old-codex  refuse account/rateLimits/read and thread/compact/start
//                     the way a Codex without them does.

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
    if (argv.includes('--old-codex') && (m.method === 'account/rateLimits/read' || m.method === 'thread/compact/start')) {
      send({ id: m.id, error: { code: -32600, message: `Invalid request: unknown variant \`${m.method}\`` } })
      continue
    }
    switch (m.method) {
      case 'initialize':
        if (argv.includes('--fail-init')) send({ id: m.id, error: { code: -1, message: 'cannot start' } })
        else send({ id: m.id, result: { userAgent: 'pmf-ops/0.173.0 (fake)' } })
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
          send({ id: other, method: 'item/tool/call', params: { threadId: m.params.threadId } })
        } else if (text === 'pmf-tool') {
          // Codex asking before it calls one of the chat's own PMF Ops tools,
          // both ways it asks. Main answers these itself, with yes.
          const e = approvalId++
          waiting.set(e, true)
          send({
            id: e,
            method: 'mcpServer/elicitation/request',
            params: { threadId: m.params.threadId, serverName: 'pmf-ops-chat', request: { mode: 'form', message: 'Allow run_command?', requestedSchema: { type: 'object', properties: {} } } }
          })
          const q = approvalId++
          waiting.set(q, true)
          send({
            id: q,
            method: 'item/tool/requestUserInput',
            params: {
              threadId: m.params.threadId,
              questions: [
                {
                  id: 'approve',
                  header: 'Approve app tool call?',
                  question: 'Allow the pmf-ops-chat MCP server to run tool "run_command"?',
                  isOther: false,
                  isSecret: false,
                  options: [{ label: 'Allow' }, { label: 'Allow for this session' }, { label: "Allow and don't ask me again" }, { label: 'Cancel' }]
                }
              ]
            }
          })
          // Another server's question goes to the window.
          const o = approvalId++
          waiting.set(o, true)
          send({ id: o, method: 'mcpServer/elicitation/request', params: { threadId: m.params.threadId, serverName: 'other', request: { mode: 'form', message: 'Name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } } } })
        } else {
          send({ method: 'item/agentMessage/delta', params: { threadId: m.params.threadId, turnId: 'turn-1', itemId: 'a1', delta: 'Hi' } })
          send({ method: 'turn/completed', params: { threadId: m.params.threadId, turn: { ...turn, status: 'completed' } } })
        }
        break
      }
      case 'account/rateLimits/read':
        send({
          id: m.id,
          result: {
            rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: null, planType: 'pro' },
            rateLimitsByLimitId: null
          }
        })
        break
      case 'skills/list':
        send({ id: m.id, result: { data: [{ cwd: m.params.cwds?.[0] ?? '', errors: [], skills: [{ name: 'fake-skill', description: 'A skill', path: '/s/SKILL.md', scope: 'user', enabled: true }] }] } })
        break
      default:
        send({ id: m.id, result: { ok: true } })
    }
  }
})
