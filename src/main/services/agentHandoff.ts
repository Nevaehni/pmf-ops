// Handing a monitoring alert to a local AI agent (Claude Code or Codex).
//
// What keeps the agent from changing anything is NOT the prompt. It is the
// PMF Ops MCP session the agent is given: a new session in Read only or Ask
// first, scoped to the one workspace the alert is in. Read only refuses every
// change; Ask first queues every change for the person's approval. Nothing here
// can create a session in any other profile, and the agent is pointed at this
// session ONLY:
//
//   Claude Code  --strict-mcp-config: the user's own MCP entries (which may
//                carry a broader PMF Ops session) are not loaded at all.
//   Codex        the `pmf-ops` MCP entry is overridden for this run with -c,
//                its env replaced, and the bridge reads this session's token
//                from a file that wins over any token in the environment.
//                Codex also runs in its read-only sandbox.
//
// The token never appears on a command line or in shell history. It is written
// to a 0600 file in a fresh 0700 temp directory, and the command typed into the
// terminal names only a launcher script in that directory.

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LocalShellKind } from '../../shared/local'
import { MCP_SERVER_KEY } from '../../shared/mcpClientKeys'
import type { HandoffAgent, HandoffBrief, HandoffMode } from '../../shared/agentHandoff'

/** How long a handoff session lives. A day covers a diagnosis and the
 *  approvals that follow it; after that the token is useless. */
export const HANDOFF_TTL_MINUTES = 24 * 60

/** Anything outside this set is dropped from names that reach the prompt, so
 *  the prompt can be quoted for every shell without escaping. */
const SAFE = /[^A-Za-z0-9 ._:@/()+,=-]/g

export function safeText(s: string, max = 120): string {
  return s.replace(SAFE, '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** The task the agent is started with. Instructions, not a guard: the guard
 *  is the session profile, which the last sentence states as a fact. */
export function handoffPrompt(brief: HandoffBrief, mode: HandoffMode): string {
  const server = safeText(brief.server) || 'unknown'
  const workspace = safeText(brief.workspace)
  const summary = safeText(brief.summary, 200)
  const units = (brief.units ?? []).map((u) => safeText(u, 128)).filter(Boolean)
  const parts = [
    `PMF Ops alert on server ${server}${workspace ? ` (workspace ${workspace})` : ''}: ${summary || 'see PMF Ops'}.`,
    units.length > 0 ? `Failed units: ${units.join(', ')}.` : '',
    `Use the ${MCP_SERVER_KEY} MCP tools to diagnose the cause.`,
    'Then explain the cause and propose a fix, or a few options with their trade-offs.',
    mode === 'readOnly'
      ? 'Your PMF Ops session is Read only: every change is refused, so describe the fix for me to apply.'
      : 'Your PMF Ops session is Ask first: every change you request waits for my approval in PMF Ops.'
  ]
  return parts.filter(Boolean).join(' ')
}

export interface LaunchInput {
  agent: HandoffAgent
  shellKind: LocalShellKind
  prompt: string
  token: string
  port: number
  /** The stdio bridge: PMF Ops's own binary and the CLI script. */
  bridgeCommand: string
  bridgeArgs: string[]
  platform?: NodeJS.Platform
  /** Where the files go. A fresh private temp directory when absent. */
  dir?: string
  /** The session the files belong to, so they can be removed with it. */
  sessionId?: string
}

export interface Launch {
  /** What to type into the terminal, without the trailing Enter. */
  command: string
  dir: string
}

const isWindows = (p: NodeJS.Platform): boolean => p === 'win32'

/** A TOML basic string. Windows paths use forward slashes, which Windows
 *  accepts and which need no escaping in any shell. */
function tomlString(s: string, win: boolean): string {
  return JSON.stringify(win ? s.replace(/\\/g, '/') : s)
}

export function claudeArgs(prompt: string, configPath: string): string[] {
  // The prompt first: --mcp-config takes a list, and would swallow it.
  return [prompt, '--strict-mcp-config', '--mcp-config', configPath]
}

export function codexArgs(
  prompt: string,
  bridgeCommand: string,
  bridgeArgs: string[],
  tokenFile: string,
  win: boolean
): string[] {
  const args = [...bridgeArgs, '--token-file', tokenFile].map((a) => tomlString(a, win)).join(', ')
  return [
    '--sandbox',
    'read-only',
    '-c',
    `mcp_servers.${MCP_SERVER_KEY}.command=${tomlString(bridgeCommand, win)}`,
    '-c',
    `mcp_servers.${MCP_SERVER_KEY}.args=[${args}]`,
    // Replaces the entry's env, and with it any token a broader session left.
    '-c',
    `mcp_servers.${MCP_SERVER_KEY}.env={ ELECTRON_RUN_AS_NODE = "1" }`,
    prompt
  ]
}

/** POSIX single-quoting. */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** One argument for a .cmd file: quoted the way the C runtime splits a
 *  command line, with `%` doubled because a batch file expands it. */
export function cmdQuote(s: string): string {
  const escaped = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').replace(/%/g, '%%')
  return `"${escaped}"`
}

export function launcherScript(program: string, args: string[], win: boolean): string {
  return win
    ? ['@echo off', [program, ...args.map(cmdQuote)].join(' '), ''].join('\r\n')
    : ['#!/bin/sh', `exec ${[program, ...args].map(shQuote).join(' ')}`, ''].join('\n')
}

/** The line typed into the terminal: the launcher, and nothing secret. */
export function typedCommand(shellKind: LocalShellKind, script: string): string {
  switch (shellKind) {
    case 'powershell':
    case 'pwsh':
      return `& '${script.replace(/'/g, "''")}'`
    case 'cmd':
      return `"${script}"`
    case 'gitbash':
    case 'msys2':
      return `sh ${shQuote(script.replace(/\\/g, '/'))}`
    default:
      return `sh ${shQuote(script)}`
  }
}

export function prepareHandoffLaunch(input: LaunchInput): Launch {
  const platform = input.platform ?? process.platform
  const win = isWindows(platform)
  // A WSL shell runs Linux binaries that cannot read these Windows paths.
  if (input.shellKind === 'wsl') throw new Error('Open the agent from PowerShell, cmd or Git Bash, not WSL.')
  // A .cmd needs cmd or PowerShell to run it; every other shell gets a .sh.
  const cmdScript = win && (input.shellKind === 'cmd' || input.shellKind === 'powershell' || input.shellKind === 'pwsh')
  const dir = input.dir ?? mkdtempSync(join(tmpdir(), `${HANDOFF_DIR_PREFIX}${input.sessionId ?? 'x'}-`))
  const script = join(dir, cmdScript ? 'launch.cmd' : 'launch.sh')

  let program: string
  let args: string[]
  if (input.agent === 'claude') {
    const config = join(dir, 'mcp.json')
    writeFileSync(
      config,
      JSON.stringify({
        mcpServers: {
          [MCP_SERVER_KEY]: {
            type: 'http',
            url: `http://127.0.0.1:${input.port}/mcp`,
            headers: { Authorization: `Bearer ${input.token}` }
          }
        }
      }),
      { mode: 0o600 }
    )
    program = 'claude'
    args = claudeArgs(input.prompt, config)
  } else {
    const tokenFile = join(dir, 'token')
    writeFileSync(tokenFile, input.token, { mode: 0o600 })
    program = 'codex'
    // The bridge's own --port stays; the token comes from the file.
    args = codexArgs(input.prompt, input.bridgeCommand, input.bridgeArgs, tokenFile, win)
  }
  writeFileSync(script, launcherScript(program, args, cmdScript), { mode: 0o700 })
  return { command: typedCommand(input.shellKind, script), dir }
}

/** Temp folders hold a session's token; named by the session they serve. */
export const HANDOFF_DIR_PREFIX = 'pmf-ops-handoff-'

/**
 * Remove handoff folders whose session is no longer live (revoked, deleted or
 * expired), or the one for `onlySession`. The token in them is useless by then,
 * but a bearer token should not outlive what it opens.
 */
export function cleanHandoffDirs(isLive: (sessionId: string) => boolean, onlySession?: string, root = tmpdir()): number {
  let removed = 0
  let names: string[] = []
  try {
    names = readdirSync(root)
  } catch {
    return 0
  }
  for (const name of names) {
    if (!name.startsWith(HANDOFF_DIR_PREFIX)) continue
    const sid = /^pmf-ops-handoff-(sess-[0-9a-f]+)-/.exec(name)?.[1]
    if (!sid) continue
    if (onlySession ? sid !== onlySession : isLive(sid)) continue
    try {
      rmSync(join(root, name), { recursive: true, force: true })
      removed++
    } catch {
      /* best effort */
    }
  }
  return removed
}
