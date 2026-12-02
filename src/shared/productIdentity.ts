// What the product is called, and where an install from before the rename
// keeps its data.
//
// Three things are keyed on the app's NAME rather than on anything the user
// chose:
//
//   userData       <appData>/<name>: servers, the vault, settings, host keys
//   safeStorage    macOS keeps its key in the Keychain under "<name> Safe
//                  Storage", Linux under the same label in the secret service.
//                  Every stored credential is encrypted with it. Windows uses
//                  DPAPI, whose key sits in userData's "Local State" file, so
//                  it moves with the folder.
//   the CLI cache  <config>/<name>/cli, where `pmf-ops claude` keeps its token
//
// So on Windows, the only platform PMF Ops ships for, an old profile folder is
// moved to the new name on first launch (main/legacyMigration.ts). On macOS and
// Linux a move would orphan the keychain key, so an old profile keeps being
// used where it is (profileName).
//
// No imports: the CLI is compiled on its own under NodeNext and bundles this as
// well as main and the renderer. The old names come in as arguments, from
// shared/legacyIdentity.ts.

export const PRODUCT_NAME = 'PMF Ops'
/** Package and CLI command name. */
export const PRODUCT_SLUG = 'pmf-ops'
/** The Electron app id, which Windows also uses as the AppUserModelID. */
export const APP_ID = 'nl.pmfactory.ops'
/** Every data file in userData starts with this. */
export const FILE_PREFIX = 'pmf-ops-'

/** The portable build keeps its data beside the .exe, under this folder. */
export const PORTABLE_DATA_DIR = 'PMF-Ops-data'

type Exists = (path: string) => boolean
type Join = (a: string, b: string) => string
const slashJoin: Join = (a, b) => `${a.replace(/[\\/]+$/, '')}/${b}`

/**
 * The name the app runs under, which decides userData and the safeStorage key.
 *
 * The new name when its profile exists or no old one does. Otherwise the first
 * name in `legacy` that has a profile, so an install that could not be moved
 * opens exactly the data, and decrypts with exactly the key, it had before.
 *
 * @param legacy  Names an older build may have used, most likely first.
 */
export function profileName(
  appData: string,
  exists: Exists,
  legacy: readonly string[],
  join: Join = slashJoin
): string {
  if (exists(join(appData, PRODUCT_NAME))) return PRODUCT_NAME
  return legacy.find((name) => exists(join(appData, name))) ?? PRODUCT_NAME
}

/** The portable build's data folder: the old one while it is still there. */
export function portableDataDir(exeDir: string, exists: Exists, legacy: string, join: Join = slashJoin): string {
  if (exists(join(exeDir, PORTABLE_DATA_DIR))) return PORTABLE_DATA_DIR
  return exists(join(exeDir, legacy)) ? legacy : PORTABLE_DATA_DIR
}
