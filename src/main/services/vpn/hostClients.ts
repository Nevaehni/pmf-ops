import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { shell } from 'electron'
import type { HostActionResult, HostVpnClients } from '../../../shared/vpn'
import { isVaultLockedError, resolveVpnSecrets } from '../credentialResolver'
import { forgetEngineSearch, otherVpnClients, winProgramRoots } from './binaries'
import { vpnProfile } from './manager'
import { createRunDir, disposeRunDir, writeSecretFile } from './runDir'

/**
 * The two ways PMF Ops helps with an OpenVPN that is not its own.
 *
 * "Install OpenVPN" used to open a download page. On Windows, winget can
 * install the same community build in one step, and the profile row re-checks
 * the moment it finishes, so a click is all it takes.
 *
 * OpenVPN Connect is the other case: a perfectly good client that PMF Ops does
 * not run (its engine is private to it, see `otherVpnClients`). What PMF Ops
 * can do is give it the profile, through the import option Connect documents
 * for exactly this.
 */

/** The community OpenVPN build, as winget names it. */
export const OPENVPN_WINGET_ID = 'OpenVPNTechnologies.OpenVPN'

// An installer that waits on a UAC prompt nobody answers should not hold the
// button forever.
const INSTALL_TIMEOUT_MS = 15 * 60_000
// How long a handed-off profile stays on disk. Connect copies it on import;
// the file only has to outlive the import pop-up.
const HANDOFF_TTL_MS = 3 * 60_000

/** Run a program without a shell and report its exit code (null if it never ran). */
function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = ''
    let done = false
    const finish = (code: number | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, out })
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      resolve({ code: null, out })
      return
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, timeoutMs)
    const keep = (b: Buffer): void => {
      out = (out + b.toString()).slice(-4000)
    }
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code))
  })
}

async function hasWinget(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  return (await run('winget', ['--version'], 10_000)).code === 0
}

/** Where OpenVPN Connect's program is, or undefined. Only the administrator-
 *  owned program directories are looked in, like every other engine. */
export async function openVpnConnectExe(): Promise<string | undefined> {
  if (process.platform !== 'win32') return undefined
  for (const root of winProgramRoots()) {
    const exe = join(root, 'OpenVPN Connect', 'OpenVPNConnect.exe')
    if (await stat(exe).then((s) => s.isFile(), () => false)) return exe
  }
  return undefined
}

/**
 * Whether the Tailscale app is installed here, by where its installers put it.
 * Only a hint for the VPN page, which then offers to add a Tailscale profile:
 * PMF Ops runs its own Tailscale node, so nothing of the app's is read or used.
 */
export async function tailscaleInstalled(): Promise<boolean> {
  const places =
    process.platform === 'darwin'
      ? ['/Applications/Tailscale.app']
      : process.platform === 'win32'
        ? winProgramRoots().map((root) => join(root, 'Tailscale'))
        : ['/usr/bin/tailscale', '/usr/sbin/tailscaled', '/usr/local/bin/tailscale', '/snap/bin/tailscale']
  for (const path of places) {
    if (await stat(path).then(() => true, () => false)) return true
  }
  return false
}

export async function hostVpnClients(): Promise<HostVpnClients> {
  const [others, winget, tailscale] = await Promise.all([otherVpnClients(), hasWinget(), tailscaleInstalled()])
  return { openVpnConnect: others.includes('OpenVPN Connect'), winget, tailscale }
}

/** winget's "already installed, nothing newer" answer, which is a success for
 *  someone who only wants OpenVPN to be there. */
const WINGET_NOTHING_TO_DO = new Set([0x8a15002b, -1978335189])

/** winget's answer to an argument it does not know: an old winget without
 *  `--custom`. The install is retried as the full package. */
const WINGET_BAD_ARGUMENTS = new Set([0x8a150002, -1978335230])

/**
 * The parts of the OpenVPN installer PMF Ops uses, as the installer's MSI
 * names its features (openvpn-build, windows-msi/msi.wxs):
 *
 *  - `OpenVPN`: openvpn.exe, its libraries, and the OpenVPN Interactive
 *    Service (openvpnserv.exe), which starts openvpn without a permission
 *    prompt on every connect.
 *  - `Drivers`, `Drivers.OvpnDco`, `Drivers.TAPWindows6`: the network adapter
 *    drivers. The DCO one installs only on Windows 10 2004 and later; the MSI
 *    leaves it out by itself elsewhere.
 *
 * Left out: the OpenVPN GUI and its start at log-on, `OpenVPN.Service` (a
 * service that starts configurations by itself, unrelated to the Interactive
 * Service), documentation, sample configurations and the OpenSSL tools.
 * Listing features in ADDLOCAL installs those and nothing else.
 */
export const OPENVPN_MSI_FEATURES = ['OpenVPN', 'Drivers', 'Drivers.OvpnDco', 'Drivers.TAPWindows6']

/**
 * Install the community OpenVPN with winget. Windows asks for administrator
 * approval itself; nothing here elevates. On success the engine search is
 * forgotten, so the next probe finds the new install.
 */
export async function installOpenVpn(): Promise<HostActionResult> {
  if (!(await hasWinget())) return { ok: false, fallback: 'download' }
  const base = [
    'install',
    '--exact',
    '--id',
    OPENVPN_WINGET_ID,
    '--accept-package-agreements',
    '--accept-source-agreements',
    '--disable-interactivity'
  ]
  // `--custom` adds to the installer's own arguments rather than replacing
  // them, so winget keeps its silent-install switches and its elevation.
  let { code, out } = await run(
    'winget',
    [...base, '--custom', `ADDLOCAL=${OPENVPN_MSI_FEATURES.join(',')}`],
    INSTALL_TIMEOUT_MS
  )
  if (code !== null && WINGET_BAD_ARGUMENTS.has(code)) ({ code, out } = await run('winget', base, INSTALL_TIMEOUT_MS))
  forgetEngineSearch()
  if (code === 0 || (code !== null && WINGET_NOTHING_TO_DO.has(code))) return { ok: true }
  const last = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[-\\|/\s█▒]+$/.test(l))
    .pop()
  return {
    ok: false,
    fallback: 'download',
    error: code === null ? 'The installer did not finish.' : (last ?? `winget exited with code ${code}.`)
  }
}

/**
 * Hand a stored OpenVPN profile to OpenVPN Connect.
 *
 * The configuration is written to a private run directory (0700, swept at
 * every start-up) and deleted again a few minutes later. Usernames and
 * passwords are not passed: Connect asks for them itself.
 */
export async function openInOpenVpnConnect(profileId: string): Promise<HostActionResult> {
  const profile = vpnProfile(profileId)
  if (!profile || profile.spec.kind !== 'openvpn') {
    return { ok: false, errorCode: 'config-invalid', error: 'That is not an OpenVPN profile.' }
  }
  let body: string | undefined
  try {
    body = (await resolveVpnSecrets(profile)).configBody
  } catch (e) {
    if (isVaultLockedError(e)) return { ok: false, errorCode: 'vault-locked' }
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  if (!body) return { ok: false, errorCode: 'config-invalid', error: 'This profile has no configuration to hand over.' }

  const runId = `handoff-${randomUUID().slice(0, 8)}`
  const dir = await createRunDir(runId)
  const file = await writeSecretFile(dir, `${fileStem(profile.name)}.ovpn`, body)
  setTimeout(() => void disposeRunDir(runId), HANDOFF_TTL_MS).unref?.()

  const exe = await openVpnConnectExe()
  if (exe) {
    try {
      const child = spawn(
        exe,
        ['--accept-gdpr', '--skip-startup-dialogs', `--import-profile=${file}`, `--name=${profile.name}`],
        { detached: true, stdio: 'ignore', windowsHide: false }
      )
      child.on('error', () => void shell.openPath(file))
      child.unref()
      return { ok: true }
    } catch {
      // Fall through to the file association.
    }
  }
  const err = await shell.openPath(file)
  return err ? { ok: false, error: err } : { ok: true }
}

/** A profile name as a file name: Connect shows the file name when no name
 *  is given, so it is kept readable rather than replaced by an id. */
export function fileStem(name: string): string {
  const s = name.replace(/[^A-Za-z0-9._ -]/g, '_').trim().slice(0, 60)
  return s && s !== '.' && s !== '..' ? s.replace(/ /g, '_') : 'profile'
}
