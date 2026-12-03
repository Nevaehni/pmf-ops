import { app, safeStorage } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentRule } from '../../../shared/sshAgentHost'
import { atomicWriteFileSync } from '../atomicWrite'
import { memoryRuleStore, type AgentRuleStore } from './policy'

/**
 * The SSH agent's "Always" answers, on disk.
 *
 * Sealed with safeStorage: the file is a map of which key the user lets reach
 * which host from which server, and editing it in place must not be a way to
 * add an "allow". On a machine with no real OS keyring nothing is written and
 * the rules last until the app quits, the same choice command history makes.
 *
 * Device-local and never synced (NOT_SYNCED.sshAgentRules): a rule names
 * servers and host keys as this machine sees them.
 */
const FILE = join(app.getPath('userData'), 'pmf-ops-ssh-agent-rules.json')

function canSeal(): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    const backend = (safeStorage as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend?.()
    return backend !== 'basic_text'
  } catch {
    return false
  }
}

function isRule(v: unknown): v is AgentRule {
  const r = v as AgentRule
  return (
    !!r &&
    typeof r.id === 'string' &&
    typeof r.entryId === 'string' &&
    typeof r.keyFingerprint === 'string' &&
    typeof r.destination === 'string' &&
    r.destination.length > 0 &&
    typeof r.forwarded === 'boolean' &&
    (r.decision === 'allow' || r.decision === 'refuse')
  )
}

function readRules(): AgentRule[] {
  try {
    if (!existsSync(FILE) || !canSeal()) return []
    const sealed = JSON.parse(readFileSync(FILE, 'utf8')) as { enc?: string }
    if (typeof sealed.enc !== 'string') return []
    const list = JSON.parse(safeStorage.decryptString(Buffer.from(sealed.enc, 'base64')))
    return Array.isArray(list) ? list.filter(isRule) : []
  } catch {
    // An unreadable file is no rules, which means asking: the safe direction.
    return []
  }
}

/** The store the running agent uses. */
export function fileRuleStore(): AgentRuleStore & { remove(id: string): void; clear(): void } {
  let rules = memoryRuleStore()
  for (const r of readRules()) rules.add(r)
  const save = (): void => {
    if (!canSeal()) return
    const enc = safeStorage.encryptString(JSON.stringify(rules.list())).toString('base64')
    atomicWriteFileSync(FILE, JSON.stringify({ enc }))
  }
  return {
    list: () => rules.list(),
    add: (rule) => {
      rules.add(rule)
      save()
    },
    touch: (id, at) => {
      // Not written on every signature: "last used" is a hint, and a write per
      // git fetch would be a write per git fetch. Saved with the next change.
      rules.touch(id, at)
    },
    remove: (id) => {
      const next = memoryRuleStore()
      for (const r of rules.list()) if (r.id !== id) next.add(r)
      rules = next
      save()
    },
    clear: () => {
      rules = memoryRuleStore()
      save()
    }
  }
}
