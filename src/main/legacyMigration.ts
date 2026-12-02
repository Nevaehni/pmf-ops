// Moves what an install from before the rename left behind to the names PMF Ops
// uses now. Run once per launch by portable.ts, before anything resolves a
// path; every step is idempotent and does nothing on a fresh install.
//
// NOTHING HERE MAY THROW (see portable.ts): a step that fails leaves the old
// data where it is and reports to the console, and the app then opens the old
// data in place (profileName, portableDataDir), so a failed move costs nothing
// but the name of a folder.

import { existsSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { FILE_PREFIX, PORTABLE_DATA_DIR, PRODUCT_NAME } from '../shared/productIdentity'
import { LEGACY_FILE_PREFIX, LEGACY_NAME, LEGACY_PORTABLE_DATA_DIR } from '../shared/legacyIdentity'

type Fs = {
  exists: (p: string) => boolean
  rename: (from: string, to: string) => void
  list: (dir: string) => string[]
}

const realFs: Fs = { exists: existsSync, rename: renameSync, list: (dir) => readdirSync(dir) }

function log(message: string): void {
  try {
    console.log(`[migrate] ${message}`)
  } catch {
    /* a console that cannot be written to is not worth failing over */
  }
}

/** Renames `from` to `to` when `from` exists and `to` does not. */
function move(fs: Fs, from: string, to: string): boolean {
  try {
    if (!fs.exists(from) || fs.exists(to)) return false
    fs.rename(from, to)
    log(`${from} -> ${to}`)
    return true
  } catch (err) {
    log(`could not move ${from}: ${(err as Error).message}`)
    return false
  }
}

/**
 * The profile folder, `<appData>/<old name>` to `<appData>/PMF Ops`.
 *
 * Windows only. There the key that encrypts stored secrets (DPAPI's, in the
 * folder's "Local State") moves with the folder. On macOS and Linux it is a
 * keychain item named after the app, which a move would leave behind, so
 * there the old folder stays in use (productIdentity.ts).
 *
 * Fails, harmlessly, while an old copy still has the folder open: the next
 * launch tries again.
 */
export function moveProfileFolder(appData: string, platform: NodeJS.Platform = process.platform, fs: Fs = realFs): boolean {
  if (platform !== 'win32') return false
  return move(fs, join(appData, LEGACY_NAME), join(appData, PRODUCT_NAME))
}

/** The portable build's data folder beside the .exe. */
export function movePortableFolder(exeDir: string, fs: Fs = realFs): boolean {
  return move(fs, join(exeDir, LEGACY_PORTABLE_DATA_DIR), join(exeDir, PORTABLE_DATA_DIR))
}

/**
 * The data files: every `<old prefix>name` in the profile, and in the
 * folders below it that keep prefixed files, becomes `pmf-ops-name`. A file
 * whose new name already exists is left alone, so a newer copy is never
 * overwritten by an older one.
 */
export function renameDataFiles(dir: string, fs: Fs = realFs): number {
  let moved = 0
  for (const sub of ['', 'inspect']) {
    const at = sub ? join(dir, sub) : dir
    let names: string[]
    try {
      if (!fs.exists(at)) continue
      names = fs.list(at)
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.startsWith(LEGACY_FILE_PREFIX)) continue
      if (move(fs, join(at, name), join(at, FILE_PREFIX + name.slice(LEGACY_FILE_PREFIX.length)))) moved++
    }
  }
  return moved
}
