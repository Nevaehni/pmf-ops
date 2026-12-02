// What this app was called before it was PMF Ops, and what an install from
// that time left behind.
//
// THE ONLY FILE THAT MAY SPELL THE OLD NAME. tests/branding.test.ts fails on
// it anywhere else (LICENSE aside, which keeps the original copyright notice
// the MIT licence requires). Everything that has to recognise an old install
// imports from here, so the day the migration is retired, deleting this file
// and following the compile errors removes the old name completely.
//
// No imports: the CLI bundles this as well as main and the renderer.

/** The display name, which was also the userData folder on Windows and macOS. */
export const LEGACY_NAME = 'OpsMaxx'
/** The package name, which was the userData folder of a Linux development run. */
export const LEGACY_SLUG = 'opsmaxx'
/** The app id. */
export const LEGACY_APP_ID = 'com.opsmaxx.app'
/**
 * The NSIS GUID of the old installer, which electron-builder derived from the
 * old app id. build/installer.nsh finds the old install under this key in the
 * Uninstall registry and removes it.
 */
export const LEGACY_NSIS_GUID = 'ec05c313-b2b9-5200-bf8c-28da6e038679'
/** The portable build's data folder beside the .exe. */
export const LEGACY_PORTABLE_DATA_DIR = 'OpsMaxx-data'
/** Every data file in userData started with this. */
export const LEGACY_FILE_PREFIX = 'opsmaxx-'
/** The key the app registered under in an MCP client's config. */
export const LEGACY_MCP_SERVER_KEY = 'opsmaxx'
/** The environment variable that carried the bridge token in those entries. */
export const LEGACY_BRIDGE_TOKEN_ENV = 'OPSMAXX_MCP_TOKEN'
/** How the Codex block written by an old build started. */
export const LEGACY_CODEX_BLOCK_PREFIX = '# >>> opsmaxx managed block'
export const LEGACY_CODEX_BLOCK_END = '# <<< opsmaxx managed block <<<'

/** Theme ids a saved setting may still hold, and what each is now. */
export const LEGACY_THEMES: Readonly<Record<string, string>> = {
  opsmaxx: 'pmf-ops',
  'opsmaxx-light': 'pmf-ops-light'
}

/** A saved theme id, with an old one mapped to its current name. */
export function currentTheme(theme: unknown): unknown {
  return typeof theme === 'string' && Object.hasOwn(LEGACY_THEMES, theme) ? LEGACY_THEMES[theme] : theme
}

/** Browser-storage keys the renderer kept, such as onboarding having been seen. */
export const LEGACY_STORAGE_PREFIX = 'opsmaxx.'

interface KeyStore {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/**
 * Moves every old browser-storage key to its new name, unless the new name is
 * already set. Returns how many moved. Never throws: storage that cannot be
 * read is left as it is.
 */
export function migrateStorageKeys(storage: KeyStore, prefix: string): number {
  let moved = 0
  try {
    const old: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i)
      if (k?.startsWith(LEGACY_STORAGE_PREFIX)) old.push(k)
    }
    for (const k of old) {
      const next = prefix + k.slice(LEGACY_STORAGE_PREFIX.length)
      const value = storage.getItem(k)
      if (value !== null && storage.getItem(next) === null) {
        storage.setItem(next, value)
        moved++
      }
      storage.removeItem(k)
    }
  } catch {
    /* storage unavailable: nothing to move */
  }
  return moved
}
