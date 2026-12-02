// What the product is called, and what it was called.
//
// The rename from OpsMaxx to PMF Ops changed the display name, the app id and
// the package and CLI names. It must not move anyone's data. Three things are
// keyed on the app's NAME rather than on anything the user chose:
//
//   userData       <appData>/<name>: servers, the vault, settings, host keys
//   safeStorage    macOS keeps its key in the Keychain under "<name> Safe
//                  Storage", Linux under the same label in the secret service.
//                  Every stored credential is encrypted with it. (Windows uses
//                  DPAPI, which is tied to the user account, not the name.)
//   the CLI cache  <config>/<name>/cli, where `pmf-ops claude` keeps its token
//
// So an install that already has a profile keeps using its old name for all of
// them (profileName below), and only a fresh install starts under the new one.
// The display name the OS shows comes from the build (productName in
// electron-builder.yml), which is PMF Ops either way.
//
// No imports: the CLI bundles this as well as main and the renderer.

export const PRODUCT_NAME = 'PMF Ops'
/** Package and CLI command name. */
export const PRODUCT_SLUG = 'pmf-ops'
/** The Electron app id, which Windows also uses as the AppUserModelID. */
export const APP_ID = 'nl.pmfactory.ops'

export const LEGACY_PRODUCT_NAME = 'OpsMaxx'
export const LEGACY_APP_ID = 'com.opsmaxx.app'
/**
 * The NSIS installer GUID the OpsMaxx builds used: electron-builder derives it
 * from the app id, so a new app id would make the installer a different
 * program and install PMF Ops BESIDE OpsMaxx. electron-builder.yml pins this.
 */
export const LEGACY_NSIS_GUID = 'ec05c313-b2b9-5200-bf8c-28da6e038679'

/** The portable build keeps its data beside the .exe, under this folder. */
export const PORTABLE_DATA_DIR = 'PMF-Ops-data'
export const LEGACY_PORTABLE_DATA_DIR = 'OpsMaxx-data'

/**
 * The name the app runs under, which decides userData and the safeStorage key.
 *
 * The first name in `legacy` that already has a profile in `appData` wins, so
 * an upgraded install opens exactly the data, and decrypts with exactly the
 * key, it had before. Otherwise the new name.
 *
 * @param legacy  Names an older build may have used, most likely first.
 */
export function profileName(
  appData: string,
  exists: (path: string) => boolean,
  legacy: readonly string[] = [LEGACY_PRODUCT_NAME],
  join: (a: string, b: string) => string = (a, b) => `${a.replace(/[\\/]+$/, '')}/${b}`
): string {
  return legacy.find((name) => exists(join(appData, name))) ?? PRODUCT_NAME
}

/** The portable build's data folder: the old one if it is there. */
export function portableDataDir(
  exeDir: string,
  exists: (path: string) => boolean,
  join: (a: string, b: string) => string = (a, b) => `${a.replace(/[\\/]+$/, '')}/${b}`
): string {
  return exists(join(exeDir, LEGACY_PORTABLE_DATA_DIR)) ? LEGACY_PORTABLE_DATA_DIR : PORTABLE_DATA_DIR
}
