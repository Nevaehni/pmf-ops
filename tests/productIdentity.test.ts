import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { load } from 'js-yaml'
import { UUID } from 'builder-util-runtime'
import {
  APP_ID,
  PORTABLE_DATA_DIR,
  PRODUCT_NAME,
  PRODUCT_SLUG,
  portableDataDir,
  profileName
} from '../src/shared/productIdentity'
import {
  LEGACY_APP_ID,
  LEGACY_BRIDGE_TOKEN_ENV,
  LEGACY_CODEX_BLOCK_END,
  LEGACY_CODEX_BLOCK_PREFIX,
  LEGACY_MCP_SERVER_KEY,
  LEGACY_NAME,
  LEGACY_NSIS_GUID,
  LEGACY_PORTABLE_DATA_DIR,
  currentTheme,
  migrateStorageKeys
} from '../src/shared/legacyIdentity'
import { ADDY_LINK_SCHEME } from '../src/shared/addyLink'
import { movePortableFolder, moveProfileFolder, renameDataFiles } from '../src/main/legacyMigration'
import { retargetCodexConfig, retargetJsonConfig, writeCodexConfigTo } from '../src/main/services/clientConfig'
import { BRIDGE_TOKEN_ENV, MCP_SERVER_KEY, spliceCodexBlock } from '../src/shared/mcpClientKeys'

/**
 * The product was renamed. A new install is PMF Ops through and through: its
 * own installer GUID, install folder, profile folder and file names. An install
 * from before keeps everything it had: the installer removes the old program
 * but not its data, and the first launch moves that data to the new names.
 */

const builder = load(readFileSync('electron-builder.yml', 'utf8')) as Record<string, any>
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const NS = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')

describe('the identity', () => {
  it('is what the build, the package and the CLI are called', () => {
    expect(builder.appId).toBe(APP_ID)
    expect(builder.productName).toBe(PRODUCT_NAME)
    expect(pkg.productName).toBe(PRODUCT_NAME)
    expect(pkg.name).toBe(PRODUCT_SLUG)
    expect(pkg.bin).toEqual({ [PRODUCT_SLUG]: './out/cli/index.js' })
  })

  it('names every release asset without a space', () => {
    for (const k of ['nsis', 'portable', 'dmg', 'linux']) {
      expect(String(builder[k].artifactName), k).not.toMatch(/\s|\$\{productName\}/)
    }
  })

  it('registers the link scheme the app parses', () => {
    expect(builder.protocols[0].schemes).toEqual([ADDY_LINK_SCHEME])
  })

  it('sets the Windows AppUserModelID to the app id', () => {
    const main = readFileSync('src/main/index.ts', 'utf8')
    expect(main).toContain('app.setAppUserModelId(APP_ID)')
  })

  it('is its own program to the installer, not an upgrade of the old one', () => {
    expect(builder.nsis.guid).toBeUndefined()
    expect(UUID.v5(LEGACY_APP_ID, NS)).toBe(LEGACY_NSIS_GUID)
    expect(UUID.v5(APP_ID, NS)).not.toBe(LEGACY_NSIS_GUID)
  })

  it('ships the licence', () => {
    expect(builder.files).toContain('LICENSE')
  })
})

describe('the installer and an install from before the rename', () => {
  const nsh = readFileSync('build/installer.nsh', 'utf8')

  it('uninstalls the old program by its GUID', () => {
    expect(nsh).toContain(`!define PMFOPS_LEGACY_GUID "${LEGACY_NSIS_GUID}"`)
    expect(nsh).toMatch(/!macro customInit[\s\S]*ExecWait[\s\S]*!macroend/)
  })

  it('keeps the old data: never asks the uninstaller to delete it', () => {
    const runs = nsh.split('\n').filter((l) => /^\s*ExecWait/.test(l))
    expect(runs.length).toBeGreaterThan(0)
    for (const run of runs) {
      expect(run).toContain('/KEEP_APP_DATA')
      expect(run).not.toContain('--delete-app-data')
    }
    expect(builder.nsis.deleteAppDataOnUninstall).not.toBe(true)
  })

  it('never deletes the old folder recursively', () => {
    expect(nsh).not.toMatch(/RMDir\s+\/r/i)
  })
})

describe('the profile folder', () => {
  it('runs under the new name on a fresh install', () => {
    expect(profileName('/home/u/.config', () => false, [LEGACY_NAME])).toBe(PRODUCT_NAME)
  })

  it('runs under the old name where the old profile could not be moved', () => {
    const have = new Set([`/home/u/.config/${LEGACY_NAME}`])
    expect(profileName('/home/u/.config', (p) => have.has(p), [LEGACY_NAME])).toBe(LEGACY_NAME)
    expect(profileName('/home/u/.config/', (p) => have.has(p), [LEGACY_NAME])).toBe(LEGACY_NAME)
  })

  it('prefers the new profile once it exists', () => {
    const have = new Set([`/a/${LEGACY_NAME}`, `/a/${PRODUCT_NAME}`])
    expect(profileName('/a', (p) => have.has(p), [LEGACY_NAME])).toBe(PRODUCT_NAME)
  })

  it('settles the name and moves the data before anything resolves a path', () => {
    const src = readFileSync('src/main/portable.ts', 'utf8')
    const name = src.indexOf('app.setName(')
    expect(src.indexOf('moveProfileFolder(')).toBeLessThan(name)
    expect(name).toBeLessThan(src.indexOf("app.setPath('userData'"))
    expect(src.indexOf('renameDataFiles(')).toBeGreaterThan(src.indexOf("app.setPath('userData'"))
    // index.ts imports portable.ts before any service module.
    const main = readFileSync('src/main/index.ts', 'utf8')
    expect(main.indexOf("from './portable'")).toBeLessThan(main.indexOf("from './services/"))
  })
})

describe('the first launch after the rename', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pmf-migrate-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('moves the Windows profile folder to the new name', () => {
    mkdirSync(join(dir, LEGACY_NAME))
    writeFileSync(join(dir, LEGACY_NAME, 'Local State'), 'key')
    expect(moveProfileFolder(dir, 'win32')).toBe(true)
    expect(existsSync(join(dir, LEGACY_NAME))).toBe(false)
    expect(readFileSync(join(dir, PRODUCT_NAME, 'Local State'), 'utf8')).toBe('key')
  })

  it('leaves the profile where it is on macOS and Linux, where the keychain key is named after it', () => {
    mkdirSync(join(dir, LEGACY_NAME))
    expect(moveProfileFolder(dir, 'darwin')).toBe(false)
    expect(moveProfileFolder(dir, 'linux')).toBe(false)
    expect(existsSync(join(dir, LEGACY_NAME))).toBe(true)
  })

  it('never moves over a profile that already exists', () => {
    mkdirSync(join(dir, LEGACY_NAME))
    mkdirSync(join(dir, PRODUCT_NAME))
    expect(moveProfileFolder(dir, 'win32')).toBe(false)
    expect(existsSync(join(dir, LEGACY_NAME))).toBe(true)
  })

  it('does not throw when the move fails', () => {
    const fs = {
      exists: (p: string) => p.endsWith(LEGACY_NAME),
      rename: () => {
        throw new Error('EPERM')
      },
      list: () => []
    }
    expect(moveProfileFolder(dir, 'win32', fs)).toBe(false)
  })

  it('moves the portable data folder', () => {
    mkdirSync(join(dir, LEGACY_PORTABLE_DATA_DIR))
    expect(movePortableFolder(dir)).toBe(true)
    expect(portableDataDir(dir, existsSync, LEGACY_PORTABLE_DATA_DIR, join)).toBe(PORTABLE_DATA_DIR)
  })

  it('uses the old portable folder where it could not be moved', () => {
    const have = new Set([`C:/apps/${LEGACY_PORTABLE_DATA_DIR}`])
    expect(portableDataDir('C:/apps', (p) => have.has(p), LEGACY_PORTABLE_DATA_DIR)).toBe(LEGACY_PORTABLE_DATA_DIR)
    expect(portableDataDir('C:/apps', () => false, LEGACY_PORTABLE_DATA_DIR)).toBe(PORTABLE_DATA_DIR)
  })

  it('renames the data files, and never over a newer one', () => {
    const legacy = (name: string): string => `${LEGACY_NAME.toLowerCase()}-${name}`
    writeFileSync(join(dir, legacy('vault.json')), 'v')
    writeFileSync(join(dir, legacy('data.json')), 'old')
    writeFileSync(join(dir, 'pmf-ops-data.json'), 'new')
    writeFileSync(join(dir, 'Local State'), 'k')
    mkdirSync(join(dir, 'inspect'))
    writeFileSync(join(dir, 'inspect', legacy('inspector-ca.crt')), 'ca')
    expect(renameDataFiles(dir)).toBe(2)
    expect(readFileSync(join(dir, 'pmf-ops-vault.json'), 'utf8')).toBe('v')
    expect(readFileSync(join(dir, 'pmf-ops-data.json'), 'utf8')).toBe('new')
    expect(readFileSync(join(dir, 'inspect', 'pmf-ops-inspector-ca.crt'), 'utf8')).toBe('ca')
    expect(existsSync(join(dir, 'Local State'))).toBe(true)
  })

  it('maps a saved theme to its new id', () => {
    expect(currentTheme(LEGACY_NAME.toLowerCase())).toBe('pmf-ops')
    expect(currentTheme(`${LEGACY_NAME.toLowerCase()}-light`)).toBe('pmf-ops-light')
    expect(currentTheme('dark')).toBe('dark')
    expect(currentTheme('constructor')).toBe('constructor')
  })

  it('moves browser-storage keys, keeping any already under the new name', () => {
    const m = new Map<string, string>([
      [`${LEGACY_NAME.toLowerCase()}.onboarding.seen`, '1'],
      [`${LEGACY_NAME.toLowerCase()}.updater.dismissedVersion`, '0.1.0'],
      ['pmf-ops.updater.dismissedVersion', '0.2.0'],
      ['other', 'x']
    ])
    const storage = {
      get length() {
        return m.size
      },
      key: (i: number) => [...m.keys()][i] ?? null,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k)
    }
    expect(migrateStorageKeys(storage, 'pmf-ops.')).toBe(1)
    expect(Object.fromEntries(m)).toEqual({
      'pmf-ops.onboarding.seen': '1',
      'pmf-ops.updater.dismissedVersion': '0.2.0',
      other: 'x'
    })
  })
})

describe('agents connected before the rename', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pmf-retarget-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const target = () => ({ command: join(dir, 'PMF Ops.exe'), script: join(dir, 'index.js') })
  const touch = (p: string): void => writeFileSync(p, '')

  const desktopConfig = (command: string, script: string) => ({
    mcpServers: {
      other: { command: 'node', args: ['x.js'] },
      [MCP_SERVER_KEY]: {
        command,
        args: [script, 'bridge', '--port', '5177'],
        env: { ELECTRON_RUN_AS_NODE: '1', [BRIDGE_TOKEN_ENV]: 'tok' }
      }
    }
  })

  it('repoints a stdio entry whose executable is gone, keeping its token and port', () => {
    touch(target().command)
    touch(target().script)
    const file = join(dir, 'claude_desktop_config.json')
    writeFileSync(file, JSON.stringify(desktopConfig(join(dir, 'old.exe'), target().script)))
    expect(retargetJsonConfig(file, target())).toBe('updated')
    const entry = JSON.parse(readFileSync(file, 'utf8')).mcpServers[MCP_SERVER_KEY]
    expect(entry.command).toBe(target().command)
    expect(entry.args).toEqual([target().script, 'bridge', '--port', '5177'])
    expect(entry.env[BRIDGE_TOKEN_ENV]).toBe('tok')
    expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers.other).toEqual({ command: 'node', args: ['x.js'] })
  })

  it('leaves an entry that still points at a working copy alone', () => {
    const elsewhere = join(dir, 'other')
    mkdirSync(elsewhere)
    touch(join(elsewhere, 'PMF Ops.exe'))
    touch(join(elsewhere, 'index.js'))
    const file = join(dir, 'c.json')
    writeFileSync(file, JSON.stringify(desktopConfig(join(elsewhere, 'PMF Ops.exe'), join(elsewhere, 'index.js'))))
    expect(retargetJsonConfig(file, target())).toBe('unchanged')
  })

  it('does not touch an HTTP entry, which names no path', () => {
    const file = join(dir, '.claude.json')
    writeFileSync(file, JSON.stringify({ mcpServers: { [MCP_SERVER_KEY]: { type: 'http', url: 'http://127.0.0.1:5177/mcp' } } }))
    expect(retargetJsonConfig(file, target())).toBe('absent')
  })

  it('repoints Codex’s block and nothing outside it', () => {
    touch(target().command)
    touch(target().script)
    const file = join(dir, 'config.toml')
    writeFileSync(file, 'model = "o3"\n')
    // Written the way a PMF Ops build wrote it, then the old executable goes.
    const old = join(dir, 'PMF Ops.exe')
    touch(old)
    expect(writeCodexConfigTo(file, 'tok', 5177).ok).toBe(true)
    let text = readFileSync(file, 'utf8')
    text = text.replace(/^command = .*$/m, `command = ${JSON.stringify(old)}`)
    writeFileSync(file, text)
    rmSync(old)
    expect(retargetCodexConfig(file, target())).toBe('updated')
    const after = readFileSync(file, 'utf8')
    expect(after).toContain(`command = ${JSON.stringify(target().command)}`)
    expect(after).toContain(`args = [${JSON.stringify(target().script)}, "bridge", "--port", "5177"]`)
    expect(after).toContain(`${BRIDGE_TOKEN_ENV} = "tok"`)
    expect(after.startsWith('model = "o3"\n')).toBe(true)
  })
})

describe('agents connected under the old key', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pmf-adopt-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const target = () => ({ command: join(dir, 'PMF Ops.exe'), script: join(dir, 'index.js') })

  it('moves a stdio entry to the current key and token variable, and repoints it', () => {
    const file = join(dir, 'claude_desktop_config.json')
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          [LEGACY_MCP_SERVER_KEY]: {
            command: join(dir, 'gone.exe'),
            args: [join(dir, 'gone.js'), 'bridge', '--port', '5177'],
            env: { ELECTRON_RUN_AS_NODE: '1', [LEGACY_BRIDGE_TOKEN_ENV]: 'tok' }
          },
          other: { command: 'node' }
        }
      })
    )
    expect(retargetJsonConfig(file, target())).toBe('updated')
    const servers = JSON.parse(readFileSync(file, 'utf8')).mcpServers
    expect(servers[LEGACY_MCP_SERVER_KEY]).toBeUndefined()
    expect(servers[MCP_SERVER_KEY].command).toBe(target().command)
    expect(servers[MCP_SERVER_KEY].args).toEqual([target().script, 'bridge', '--port', '5177'])
    expect(servers[MCP_SERVER_KEY].env).toEqual({ ELECTRON_RUN_AS_NODE: '1', [BRIDGE_TOKEN_ENV]: 'tok' })
    expect(servers.other).toEqual({ command: 'node' })
  })

  it('moves an HTTP entry to the current key, in user and project scope', () => {
    const file = join(dir, '.claude.json')
    const http = { type: 'http', url: 'http://127.0.0.1:5177/mcp', headers: { Authorization: 'Bearer t' } }
    writeFileSync(file, JSON.stringify({ mcpServers: { [LEGACY_MCP_SERVER_KEY]: http }, projects: { '/p': { mcpServers: { [LEGACY_MCP_SERVER_KEY]: http } } } }))
    expect(retargetJsonConfig(file, target())).toBe('updated')
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    expect(parsed.mcpServers).toEqual({ [MCP_SERVER_KEY]: http })
    expect(parsed.projects['/p'].mcpServers).toEqual({ [MCP_SERVER_KEY]: http })
  })

  it('leaves somebody else’s entry under the old key alone', () => {
    const file = join(dir, 'c.json')
    writeFileSync(file, JSON.stringify({ mcpServers: { [LEGACY_MCP_SERVER_KEY]: { command: 'their-thing' } } }))
    expect(retargetJsonConfig(file, target())).toBe('absent')
  })

  it('rewrites an old Codex block under the current key and markers', () => {
    const file = join(dir, 'config.toml')
    writeFileSync(
      file,
      [
        'model = "o3"',
        '',
        LEGACY_CODEX_BLOCK_PREFIX + '. Written by an older build >>>',
        `[mcp_servers.${LEGACY_MCP_SERVER_KEY}]`,
        'command = "C:\\\\old\\\\app.exe"',
        'args = ["C:\\\\old\\\\index.js", "bridge", "--port", "5177"]',
        `env = { ELECTRON_RUN_AS_NODE = "1", ${LEGACY_BRIDGE_TOKEN_ENV} = "tok" }`,
        LEGACY_CODEX_BLOCK_END,
        ''
      ].join('\n')
    )
    expect(retargetCodexConfig(file, target())).toBe('updated')
    const after = readFileSync(file, 'utf8')
    expect(after).not.toContain(LEGACY_CODEX_BLOCK_PREFIX)
    expect(after).not.toContain(`[mcp_servers.${LEGACY_MCP_SERVER_KEY}]`)
    expect(after).toContain(`[mcp_servers.${MCP_SERVER_KEY}]`)
    expect(after).toContain(`${BRIDGE_TOKEN_ENV} = "tok"`)
    expect(after).toContain(`"--port", "5177"`)
    expect(after.startsWith('model = "o3"\n')).toBe(true)
  })

  it('replaces an old Codex block when the app registers again', () => {
    const old = [LEGACY_CODEX_BLOCK_PREFIX + ' >>>', `[mcp_servers.${LEGACY_MCP_SERVER_KEY}]`, 'command = "x"', LEGACY_CODEX_BLOCK_END].join('\n')
    const next = spliceCodexBlock(`a = 1\n\n${old}\n`, 'NEW')
    expect(next).not.toContain(LEGACY_CODEX_BLOCK_PREFIX)
    expect(next).toContain('NEW')
  })

  it('writes a Codex block the retarget recognises', () => {
    const file = join(dir, 'w.toml')
    expect(writeCodexConfigTo(file, 'tok', 5177).ok).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain(`[mcp_servers.${MCP_SERVER_KEY}]`)
  })
})
