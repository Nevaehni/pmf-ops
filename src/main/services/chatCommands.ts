// The chat's "/" menu: the provider's commands, read from the provider and kept
// on disk so the menu has them the moment the tab opens. What is read and how
// it is parsed is shared/chatCommands.ts; this is when, and where it is kept.
//
//   - A cached list is shown at once, whatever its age.
//   - It is read again in the background when it is older than the TTL, when
//     the provider's version changed, or when the provider said it changed
//     (Codex sends skills/changed). One read at a time.
//   - A failed read keeps the cached list and says why. With no cached list
//     the menu is empty: nothing is made up.

import {
  effectiveUnsupported,
  isBuiltinMethod,
  needsRefresh,
  readCommandCacheFile,
  readUnsupportedFile,
  type ChatCommand,
  type ChatCommandCache,
  type ChatCommandsSnapshot,
  type ChatProvider,
  type ChatUnsupported
} from '../../shared/chatCommands'
import type { ChatCallResult } from '../../shared/codexChat'

export interface ChatCommandCatalogDeps {
  provider: ChatProvider
  /** The cache file's text, or null when there is none. */
  readFile: () => string | null
  writeFile: (text: string) => void
  /** Asks the running provider for its list (Codex: skills/list). */
  fetch: () => Promise<ChatCallResult>
  /** The provider's answer as commands (Codex: readCodexSkills). */
  parse: (result: unknown) => ChatCommand[]
  /** The running provider's version, when it is known. */
  version: () => string | null
  /** Whether the provider is running and can be asked. */
  ready: () => boolean
  emit: (s: ChatCommandsSnapshot) => void
  now?: () => number
  ttlMs?: number
}

export class ChatCommandCatalog {
  private cache: ChatCommandCache | null | undefined = undefined
  private unsupported: ChatUnsupported | null = null
  private refreshing: Promise<void> | null = null
  private invalidated = false
  private error: string | null = null

  constructor(private readonly deps: ChatCommandCatalogDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private load(): ChatCommandCache | null {
    if (this.cache !== undefined) return this.cache
    let parsed: unknown = null
    try {
      const text = this.deps.readFile()
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null // unreadable: as if there were none
    }
    this.cache = readCommandCacheFile(parsed)[this.deps.provider] ?? null
    this.unsupported = readUnsupportedFile(parsed, this.deps.provider)
    return this.cache
  }

  /** What the menu shows now. */
  snapshot(): ChatCommandsSnapshot {
    const c = this.load()
    return {
      provider: this.deps.provider,
      commands: c?.commands ?? [],
      fetchedAt: c?.fetchedAt ?? null,
      refreshing: this.refreshing !== null,
      error: this.error,
      unsupported: effectiveUnsupported(this.unsupported, this.deps.version())
    }
  }

  /**
   * The running provider answered that it does not know a built-in's method:
   * that built-in is not offered again for this version. Anything that is not
   * a built-in's method is ignored.
   */
  markUnsupported(method: string): void {
    if (!isBuiltinMethod(method)) return
    this.load()
    const version = this.deps.version()
    const methods = effectiveUnsupported(this.unsupported, version)
    if (methods.includes(method)) return
    this.unsupported = { version, methods: [...methods, method] }
    this.save()
    this.deps.emit(this.snapshot())
  }

  private save(): void {
    const out: Record<string, unknown> = {}
    if (this.cache) out[this.deps.provider] = this.cache
    if (this.unsupported) out.unsupported = { [this.deps.provider]: this.unsupported }
    try {
      this.deps.writeFile(JSON.stringify(out, null, 2))
    } catch {
      /* kept in memory for this run */
    }
  }

  /** The provider said its list changed: read it again at the next chance. */
  invalidate(): void {
    this.invalidated = true
  }

  /** Reads the list again if it is stale and the provider is running. Resolves when done. */
  refreshIfStale(force = false): Promise<void> {
    if (this.refreshing) return this.refreshing
    if (!this.deps.ready()) return Promise.resolve()
    const stale = needsRefresh(this.load(), {
      now: this.now(),
      version: this.deps.version(),
      invalidated: force || this.invalidated,
      ...(this.deps.ttlMs !== undefined ? { ttlMs: this.deps.ttlMs } : {})
    })
    if (!stale) return Promise.resolve()
    this.refreshing = this.refresh().finally(() => {
      this.refreshing = null
      this.deps.emit(this.snapshot())
    })
    this.deps.emit(this.snapshot())
    return this.refreshing
  }

  private async refresh(): Promise<void> {
    this.invalidated = false
    let r: ChatCallResult
    try {
      r = await this.deps.fetch()
    } catch (err) {
      r = { ok: false, error: (err as Error).message }
    }
    if (!r.ok) {
      this.error = r.error || 'The list could not be read.'
      return
    }
    const next: ChatCommandCache = {
      provider: this.deps.provider,
      version: this.deps.version(),
      fetchedAt: this.now(),
      commands: this.deps.parse(r.result)
    }
    this.cache = next
    this.error = null
    this.save()
  }
}
