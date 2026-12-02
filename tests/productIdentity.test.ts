import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { load } from 'js-yaml'
import { UUID } from 'builder-util-runtime'
import {
  APP_ID,
  LEGACY_APP_ID,
  LEGACY_NSIS_GUID,
  LEGACY_PORTABLE_DATA_DIR,
  LEGACY_PRODUCT_NAME,
  PORTABLE_DATA_DIR,
  PRODUCT_NAME,
  PRODUCT_SLUG,
  portableDataDir,
  profileName
} from '../src/shared/productIdentity'
import { retargetCodexConfig, retargetJsonConfig, writeCodexConfigTo } from '../src/main/services/clientConfig'
import { BRIDGE_TOKEN_ENV, MCP_SERVER_KEY } from '../src/shared/mcpClientKeys'

/**
 * OpsMaxx became PMF Ops: a new display name, app id, package and CLI name.
 * What must NOT change for an existing install is everything keyed on the old
 * name: the profile folder (servers, vault, settings, host keys), the key that
 * encrypts every stored secret (macOS Keychain and Linux secret service store
 * it under "<app name> Safe Storage"), the installer's identity, and the paths
 * agents were given to reach the bridge.
 */

const builder = load(readFileSync('electron-builder.yml', 'utf8')) as Record<string, any>
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))

describe('the new identity', () => {
  it('is what the build, the package and the CLI are called', () => {
    expect(builder.appId).toBe(APP_ID)
    expect(builder.productName).toBe(PRODUCT_NAME)
    expect(pkg.name).toBe(PRODUCT_SLUG)
    expect(pkg.bin[PRODUCT_SLUG]).toBe('./out/cli/index.js')
  })

  it('keeps the former CLI name working', () => {
    expect(pkg.bin.opsmaxx).toBe(pkg.bin[PRODUCT_SLUG])
    expect(readFileSync('bin/opsmaxx.cmd', 'utf8')).toBe(readFileSync('bin/pmf-ops.cmd', 'utf8').replace(/pmf-ops/g, 'opsmaxx'))
  })

  it('does not bump the version, which tracks upstream', () => {
    const upstream = JSON.parse(readFileSync('package-lock.json', 'utf8'))
    expect(pkg.version).toBe(upstream.version)
  })

  it('names every release asset without a space', () => {
    for (const k of ['nsis', 'portable', 'dmg', 'linux']) {
      expect(String(builder[k].artifactName), k).not.toMatch(/\s|\$\{productName\}/)
    }
  })

  it('keeps the sync link scheme, which other devices already use', () => {
    expect(builder.protocols[0].schemes).toEqual(['opsmaxx'])
  })

  it('sets the Windows AppUserModelID to the app id', () => {
    const main = readFileSync('src/main/index.ts', 'utf8')
    expect(main).toContain('app.setAppUserModelId(APP_ID)')
    expect(main).not.toContain(`'${LEGACY_APP_ID}'`)
  })
})

describe('an OpsMaxx install upgrading in place', () => {
  it('keeps the installer GUID the old app id produced', () => {
    const ns = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')
    expect(UUID.v5(LEGACY_APP_ID, ns)).toBe(LEGACY_NSIS_GUID)
    expect(builder.nsis.guid).toBe(LEGACY_NSIS_GUID)
    // Without the pin the new id would make a different program.
    expect(UUID.v5(APP_ID, ns)).not.toBe(LEGACY_NSIS_GUID)
  })

  it('runs under the old name when an OpsMaxx profile exists, so data and keychain key stay the same', () => {
    const have = new Set(['/home/u/.config/OpsMaxx'])
    expect(profileName('/home/u/.config', (p) => have.has(p))).toBe(LEGACY_PRODUCT_NAME)
    expect(profileName('/home/u/.config/', (p) => have.has(p))).toBe(LEGACY_PRODUCT_NAME)
  })

  it('uses the new name on a fresh install', () => {
    expect(profileName('/home/u/.config', () => false)).toBe(PRODUCT_NAME)
  })

  it('picks the first legacy name that exists', () => {
    const have = new Set(['/d/opsmaxx'])
    expect(profileName('/d', (p) => have.has(p), [LEGACY_PRODUCT_NAME, 'opsmaxx'])).toBe('opsmaxx')
  })

  it('keeps a portable copy’s data folder beside the exe', () => {
    expect(portableDataDir('C:/apps', (p) => p === `C:/apps/${LEGACY_PORTABLE_DATA_DIR}`)).toBe(LEGACY_PORTABLE_DATA_DIR)
    expect(portableDataDir('C:/apps', () => false)).toBe(PORTABLE_DATA_DIR)
  })

  it('settles the name before anything resolves a path', () => {
    const src = readFileSync('src/main/portable.ts', 'utf8')
    const name = src.indexOf('app.setName(')
    expect(name).toBeGreaterThan(-1)
    expect(name).toBeLessThan(src.indexOf("app.setPath('userData'"))
    // index.ts imports portable.ts before any service module.
    const main = readFileSync('src/main/index.ts', 'utf8')
    expect(main.indexOf("from './portable'")).toBeLessThan(main.indexOf("from './services/"))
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
    writeFileSync(file, JSON.stringify(desktopConfig(join(dir, 'OpsMaxx.exe'), target().script)))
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
    touch(join(elsewhere, 'OpsMaxx.exe'))
    touch(join(elsewhere, 'index.js'))
    const file = join(dir, 'c.json')
    writeFileSync(file, JSON.stringify(desktopConfig(join(elsewhere, 'OpsMaxx.exe'), join(elsewhere, 'index.js'))))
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
    // Written the way an OpsMaxx build wrote it, then the old executable goes.
    const old = join(dir, 'OpsMaxx.exe')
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
