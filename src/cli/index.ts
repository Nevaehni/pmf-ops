#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { getOrPairSession } from './pairing.js'
import { runBridge } from './bridge.js'
import { registerClaudeMcp, registerCodexMcp } from './agents.js'
import { runVpnCommand } from './vpn.js'
import { getCachedSession } from './paths.js'
import { BRIDGE_TOKEN_ENV, LEGACY_BRIDGE_TOKEN_ENVS } from '../shared/mcpClientKeys.js'

const selfScript = fileURLToPath(import.meta.url)
const execPath = process.execPath

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag)
  return i === -1 ? undefined : args[i + 1]
}

function spawnInherit(cmd: string, args: string[], extraEnv: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: { ...process.env, ...extraEnv }
    })
    child.on('exit', (code) => resolve(code ?? 1))
    child.on('error', (err) => {
      console.error(`Could not start "${cmd}": ${err.message}`)
      resolve(1)
    })
  })
}

function printHelp(): void {
  console.log(`PMF Ops CLI launcher

Usage:
  pmf-ops claude            Launch Claude Code with PMF Ops MCP auto-configured
  pmf-ops codex             Launch Codex with PMF Ops MCP auto-configured
  pmf-ops run -- <command>  Launch any command with PMF_OPS_MCP_COMMAND/ARGS set
  pmf-ops vpn <subcommand>  List, start or stop VPN profiles (see: pmf-ops vpn help)

Requires PMF Ops Desktop/Core already running, with AI & MCP enabled (AI & MCP → Security).
First run pairs with it: a one-time code appears in PMF Ops for you to type here. Set
PMF_OPS_PORT if PMF Ops's MCP bridge is not on the default port 5177.`)
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2)

  if (cmd === 'bridge') {
    // From the environment: argv is readable by every local user through `ps`,
    // a process's environment is not. `--token` stays for configs written
    // before the switch, and wins when given -- an explicit flag is the more
    // deliberate of the two, and a stale variable left in someone's shell must
    // not quietly override it.
    //
    // `--token-file` is how an alert handoff hands over its own session: the
    // file is 0600 and named by path, so the token is on no command line, and
    // it outranks the environment so a broader token in an existing client
    // config cannot stand in for it.
    const tokenFile = argValue(rest, '--token-file')
    let fileToken: string | undefined
    if (tokenFile) {
      try {
        fileToken = readFileSync(tokenFile, 'utf8').trim() || undefined
      } catch {
        console.error(`Could not read the token file ${tokenFile}`)
        process.exitCode = 1
        return
      }
    }
    const token =
      argValue(rest, '--token') ||
      fileToken ||
      process.env[BRIDGE_TOKEN_ENV] ||
      // An entry an older build wrote, which the app rewrites at its next launch.
      LEGACY_BRIDGE_TOKEN_ENVS.map((k) => process.env[k]).find(Boolean)
    // With no token given, the session `pmf-ops claude` or `pmf-ops codex`
    // already paired, so a client config (the Claude Code plugin's included)
    // can name the bridge without carrying a secret.
    const cached = token ? null : (getCachedSession('claude') ?? getCachedSession('codex'))
    const port = Number(argValue(rest, '--port')) || cached?.port || 0
    if (!token && cached) {
      await runBridge(cached.token, port)
      return
    }
    if (!token || !port) {
      console.error(`Usage: ${BRIDGE_TOKEN_ENV}=<token> pmf-ops bridge --port <port>`)
      process.exitCode = 1
      return
    }
    await runBridge(token, port)
    return
  }

  if (cmd === 'claude') {
    const { token, port } = await getOrPairSession('claude', 'Claude Code (CLI)')
    registerClaudeMcp(execPath, selfScript, token, port)
    process.exitCode = await spawnInherit('claude', rest)
    return
  }

  if (cmd === 'codex') {
    const { token, port } = await getOrPairSession('codex', 'Codex (CLI)')
    registerCodexMcp(execPath, selfScript, token, port)
    process.exitCode = await spawnInherit('codex', rest)
    return
  }

  if (cmd === 'run') {
    const sepIdx = rest.indexOf('--')
    const target = sepIdx === -1 ? rest : rest.slice(sepIdx + 1)
    if (target.length === 0) {
      console.error('Usage: pmf-ops run -- <command> [args...]')
      process.exitCode = 1
      return
    }
    const [targetCmd, ...targetArgs] = target
    const { token, port } = await getOrPairSession(targetCmd, `${targetCmd} (CLI)`)
    process.exitCode = await spawnInherit(targetCmd, targetArgs, {
      PMF_OPS_MCP_COMMAND: execPath,
      PMF_OPS_MCP_ARGS: JSON.stringify([selfScript, 'bridge', '--token', token, '--port', String(port)])
    })
    return
  }

  if (cmd === 'vpn') {
    // Routed through the MCP session rather than straight into the app, so it
    // inherits the vpnControl capability check, the approval prompt and the
    // audit entry instead of quietly bypassing all three.
    const session = await getOrPairSession('cli-vpn', 'PMF Ops CLI (vpn)')
    process.exitCode = await runVpnCommand(rest, session)
    return
  }

  printHelp()
  process.exitCode = cmd ? 1 : 0
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
