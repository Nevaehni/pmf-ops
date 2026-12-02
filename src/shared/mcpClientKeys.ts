// What PMF Ops is called inside an MCP client's own config file, shared by the
// two writers that register it: the app (main/services/clientConfig.ts) and the
// `pmf-ops` CLI (cli/agents.ts). One copy, because two copies had already drifted
// -- the Codex markers differed, so each writer failed to recognise the other's
// block and a second `[mcp_servers.pmf-ops]` was stacked under the first.
//
// The only import is shared/legacyIdentity, which imports nothing. Written with
// `.js` because the CLI is compiled under NodeNext; the main build resolves it
// to the .ts file.

import {
  LEGACY_BRIDGE_TOKEN_ENV,
  LEGACY_CODEX_BLOCK_END,
  LEGACY_CODEX_BLOCK_PREFIX,
  LEGACY_MCP_SERVER_KEY
} from './legacyIdentity.js'

/** The key PMF Ops registers under. A client derives its tool prefix from this
 *  key (`mcp__pmf-ops__…`), not from the name the server declares about itself. */
export const MCP_SERVER_KEY = 'pmf-ops'

/**
 * Keys older builds registered under, removed whenever PMF Ops registers again.
 *
 * Why this has to exist: the client keeps the old entry working -- it points at
 * the same port -- so nothing ever signals that it is stale, and every agent goes
 * on listing tools under the retired product name. Re-registering removed only
 * the current key, so it added a second entry beside the old one instead of
 * replacing it.
 *
 * The first is built from parts for the same reason tests/branding.test.ts
 * builds its needle: that name must not appear anywhere in the tracked tree.
 */
export const LEGACY_MCP_SERVER_KEYS: readonly string[] = [['shell', 'pilot'].join(''), LEGACY_MCP_SERVER_KEY]

/** The bridge token variable in entries an older build wrote. The bridge still
 *  reads it, so those entries keep working until they are rewritten. */
export const LEGACY_BRIDGE_TOKEN_ENVS: readonly string[] = [LEGACY_BRIDGE_TOKEN_ENV]

/** Where the stdio bridge reads its bearer token. An environment variable rather
 *  than `--token`, because a process's argv is visible to every local user
 *  through `ps` and its environment is not. */
export const BRIDGE_TOKEN_ENV = 'PMF_OPS_MCP_TOKEN'

export const CODEX_BLOCK_START = '# >>> pmf-ops managed block. Written by PMF Ops, safe to remove >>>'
export const CODEX_BLOCK_END = '# <<< pmf-ops managed block <<<'

// Matched on this prefix rather than the whole line: the CLI used to write a
// different sentence after it, and a block it wrote must still be recognised
// as ours and replaced, not stacked under.
export const CODEX_BLOCK_PREFIX = '# >>> pmf-ops managed block'

/** The markers of the block an older build wrote. */
export const LEGACY_CODEX_BLOCKS: readonly (readonly [string, string])[] = [[LEGACY_CODEX_BLOCK_PREFIX, LEGACY_CODEX_BLOCK_END]]

/**
 * Puts `block` into a Codex config.toml, leaving everything the user wrote
 * exactly as it was.
 *
 * An existing managed block is replaced where it stands; otherwise the block is
 * appended. Either way any `[mcp_servers.<legacy>]` table is removed first. A
 * TOML table runs from its header to the next `[` header or end of file, and
 * that is the only TOML rule this relies on — there is no TOML dependency here,
 * and three key/value pairs are not worth adding one.
 */
export function spliceCodexBlock(existing: string, block: string): string {
  let out = existing
  // A whole block an older build wrote, markers and all. First: the table
  // removal below stops at the next header, which would take the end marker
  // with it and leave the start marker behind.
  for (const [start, end] of LEGACY_CODEX_BLOCKS) {
    const ls = out.indexOf(start)
    const le = out.indexOf(end)
    if (ls !== -1 && le > ls) out = out.slice(0, ls) + out.slice(le + end.length).replace(/^\n/, '')
  }
  for (const key of LEGACY_MCP_SERVER_KEYS) {
    const header = new RegExp(`^\\[mcp_servers\\.${key}(\\.[^\\]]*)?\\]\\s*$`, 'm')
    let m: RegExpExecArray | null
    while ((m = header.exec(out))) {
      const rest = out.slice(m.index + m[0].length)
      const next = rest.search(/^\[/m)
      out = out.slice(0, m.index) + (next === -1 ? '' : rest.slice(next))
    }
  }
  const s = out.indexOf(CODEX_BLOCK_PREFIX)
  const e = out.indexOf(CODEX_BLOCK_END)
  if (s !== -1 && e > s) return out.slice(0, s) + block + out.slice(e + CODEX_BLOCK_END.length)
  const kept = out.trimEnd()
  return kept + (kept ? '\n\n' : '') + block + '\n'
}
