import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { PRODUCT_NAME, PRODUCT_SLUG, profileName } from '../shared/productIdentity.js'
import { LEGACY_NAME, LEGACY_SLUG } from '../shared/legacyIdentity.js'

// Deliberately separate from PMF Ops Desktop/Core's own userData directory:
// this is a small cache the CLI keeps for itself, keyed by agent, so it does
// not need to re-pair on every launch. It holds only an already-scoped MCP
// bearer token, the same kind of secret a user would otherwise paste into a
// client's mcp.json by hand, nothing more sensitive than that.
//
// Under the folder an older build used while that is still the profile, so a
// renamed install does not make every agent pair again. On Windows the app
// moves that folder on its first launch (main/legacyMigration.ts), and this
// follows it there.
function configDir(): string {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  // Linux used the lowercase package name.
  const named = process.platform === 'win32' || process.platform === 'darwin'
  const legacy = named ? LEGACY_NAME : LEGACY_SLUG
  const current = named ? PRODUCT_NAME : PRODUCT_SLUG
  return join(base, profileName(base, existsSync, [legacy], join) === legacy ? legacy : current, 'cli')
}

export interface CachedSession {
  token: string
  port: number
  expiresAt: string | null
}

type Cache = Record<string, CachedSession>

function cacheFile(): string {
  return join(configDir(), 'sessions.json')
}

function loadCache(): Cache {
  try {
    return JSON.parse(readFileSync(cacheFile(), 'utf8')) as Cache
  } catch {
    return {}
  }
}

function writeCache(cache: Cache): void {
  mkdirSync(configDir(), { recursive: true })
  writeFileSync(cacheFile(), JSON.stringify(cache, null, 2), { mode: 0o600 })
}

export function getCachedSession(agentKey: string): CachedSession | null {
  const entry = loadCache()[agentKey]
  if (!entry) return null
  if (entry.expiresAt && new Date(entry.expiresAt).getTime() <= Date.now()) return null
  return entry
}

export function saveCachedSession(agentKey: string, session: CachedSession): void {
  const cache = loadCache()
  cache[agentKey] = session
  writeCache(cache)
}
