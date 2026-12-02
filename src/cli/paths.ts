import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { LEGACY_PRODUCT_NAME, PRODUCT_NAME, PRODUCT_SLUG, profileName } from '../shared/productIdentity.js'

// Deliberately separate from PMF Ops Desktop/Core's own userData directory:
// this is a small cache the CLI keeps for itself, keyed by agent, so it does
// not need to re-pair on every launch. It holds only an already-scoped MCP
// bearer token, the same kind of secret a user would otherwise paste into a
// client's mcp.json by hand, nothing more sensitive than that.
//
// Under the OpsMaxx-era folder when that exists, so a renamed install does not
// make every agent pair again; see shared/productIdentity.ts.
function configDir(): string {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  // Linux used the lowercase package name.
  const legacy = process.platform === 'win32' || process.platform === 'darwin' ? LEGACY_PRODUCT_NAME : 'opsmaxx'
  const current = process.platform === 'win32' || process.platform === 'darwin' ? PRODUCT_NAME : PRODUCT_SLUG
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
