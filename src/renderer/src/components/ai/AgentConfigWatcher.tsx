import { useEffect } from 'react'
import type { CloudTarget } from '../../../../shared/cloud'
import { useApp } from '../../store/app'
import { useVault } from '../../store/vault'
import { toast } from '../../store/toast'
import { bridgeOn } from '../../lib/bridge'
import { agentServerFields } from '../../lib/agentServerPatch'
import { rdpSecretId } from '../../../../shared/rdp'
import type { DbKind } from '../../../../shared/db'
import { saveDatabaseEdit } from '../../store/dbEditor'
import { flushSave, saveSoon } from '../../store/persist'
import { nameKey } from '../../../../shared/workspace'
import { normalizeTags } from '../../lib/serverTags'
import type { Hop, TunnelKind } from '../../types'
import { t } from '../../lib/i18n'

/**
 * A jump hop as main resolved it.
 *
 * `serverId` is already a saved server's id — main turned the friendly name
 * into one, because an agent is never told a hostname and so cannot type a raw
 * bastion address even if it wanted to. The hop authenticates with THAT
 * server's stored credential, so nothing here carries a secret.
 */
interface RequestHop {
  serverId: string
  label: string
  host: string
  port: number
  username: string
  auth: 'password' | 'key' | 'certificate' | 'agent'
}

interface CreateRequest {
  workspaceId: string
  name: string
  host: string
  port: number
  username: string
  auth: 'password' | 'key' | 'certificate' | 'agent'
  password?: string
  keyPath?: string
  passphrase?: string
  certificatePath?: string
  os?: string
  route?: RequestHop[]
  cloud?: CloudTarget
  folderId?: string | null
}

interface ServerPatch {
  name?: string
  host?: string
  port?: number
  username?: string
  auth?: 'password' | 'key' | 'certificate' | 'agent'
  password?: string
  keyPath?: string
  passphrase?: string
  certificatePath?: string
  os?: string
  route?: RequestHop[]
  cloud?: CloudTarget
  folderId?: string | null
}

type ConfigRequest =
  | { kind: 'server.update'; serverId: string; patch: ServerPatch }
  | { kind: 'server.remove'; serverId: string }
  | {
      kind: 'tunnel.add'
      workspaceId: string
      name: string
      tunnelKind: TunnelKind
      serverId: string | null
      listen: string
      target: string
    }
  | { kind: 'tunnel.remove'; tunnelId: string }
  | { kind: 'database.add'; workspaceId: string; fields: DatabaseFields; secret?: DatabaseSecret }
  | { kind: 'database.update'; databaseId: string; patch: Partial<DatabaseFields>; secret?: DatabaseSecret }
  | { kind: 'database.remove'; databaseId: string }
  | { kind: 'workspace.add'; name: string }
  | { kind: 'workspace.rename'; workspaceId: string; name: string }
  | { kind: 'folder.add'; workspaceId: string; name: string; parentId: string | null }
  | { kind: 'folder.rename'; folderId: string; name: string }
  | { kind: 'vault.add'; workspaceId: string; entry: VaultAdd }
  | { kind: 'server.tags'; serverId: string; tags: string[] }
  | { kind: 'monitorGroup.assign'; serverId: string; groupId: string | null; newGroupName?: string }
  /** Monitoring settings, app-wide. Main has validated every value. Watch
   *  and unwatch keys are `serverId|unit` or `*|unit`, for servers the session
   *  may manage. */
  | {
      kind: 'monitoring.settings'
      patch: {
        resourceAlertsEnabled?: boolean
        resourceAlertThreshold?: number
        unitAlertMode?: 'watched' | 'all'
        fleetSamplingEnabled?: boolean
        fleetSamplingIntervalMs?: number
      }
      watch: string[]
      unwatch: string[]
    }

/** main/services/agentConfigWrite.ts AgentVaultEntry, already validated there. */
interface VaultAdd {
  name: string
  kind: 'login' | 'key' | 'sshkey' | 'note'
  username: string
  secret: string
  privateKey: string
  url: string
  notes: string
}

interface DatabaseFields {
  name: string
  kind: DbKind
  host: string
  port: number
  username: string
  database: string
  ssl: boolean
  uri: boolean
  sshServerId: string | null
}

type DatabaseSecret = { password: string } | { uri: string }

/**
 * What to store under a database's id for a credential an agent sent.
 *
 * The same preference Add Database applies: into the vault, as a `login` for a
 * password and a `key` for a connection string, because a vault entry travels
 * in an encrypted backup and a keychain copy does not. And the same rule the
 * agent's server add follows: only when the vault is already open. Nobody is at
 * the keyboard for this, so it never raises a master-password prompt.
 */
async function databaseSecretFor(
  name: string,
  username: string,
  secret: DatabaseSecret
): Promise<{ stored: Record<string, string>; intoVault: boolean }> {
  if (useVault.getState().stage === 'open') {
    const isUri = 'uri' in secret
    const entryId = isUri
      ? await useVault.getState().createEntry('key', {
          name,
          password: secret.uri,
          tags: ['database', 'connection-string', 'agent']
        })
      : await useVault.getState().createEntry('login', {
          name: username ? `${name} (${username})` : name,
          username,
          password: secret.password,
          tags: ['database', 'agent']
        })
    if (entryId) {
      return { stored: isUri ? { vaultUriEntryId: entryId } : { vaultEntryId: entryId }, intoVault: true }
    }
  }
  return { stored: { ...secret }, intoVault: false }
}

/**
 * Main's hops, given the ids the store expects.
 *
 * `Hop.id` is the store's own key for a row in the route editor and means
 * nothing outside this window, so it is minted here rather than sent across —
 * main has no business inventing renderer identifiers.
 */
function toHops(route: RequestHop[] | undefined): Hop[] | undefined {
  if (!route) return undefined
  return route.map((h, i) => ({
    id: `hop-agent-${Date.now()}-${i}`,
    label: h.label,
    host: h.host,
    port: h.port,
    username: h.username,
    auth: h.auth,
    serverId: h.serverId
  }))
}

/**
 * A workspace protected by a password nobody has entered this run is the
 * person's to open first, for an agent as much as for anyone at the keyboard.
 *
 * The rule: nothing an agent writes goes INTO a locked workspace -- no server
 * added, no server edited or moved, no folder made or renamed, no rename of the
 * workspace itself. Removals and the tunnel and database tools are left as
 * they were: a session granted the workspace could already do those, and
 * taking something out is not putting something in.
 */
function checkUnlocked(workspaceId: string): void {
  if (!useApp.getState().isWorkspaceAccessible(workspaceId)) throw new Error('That workspace is locked in PMF Ops.')
}

/**
 * Throws unless `folderId` is a server folder in `workspaceId` (null is the
 * root) and that workspace is unlocked.
 *
 * Main resolved the folder already, but inside the workspace it believed the
 * server was in, from a cache a save behind. A folder in another workspace
 * would leave the server listed in one workspace and drawn under a folder of
 * another, and the workspace is what decides which session can reach it.
 */
function checkServerFolder(workspaceId: string, folderId: string | null): void {
  checkUnlocked(workspaceId)
  if (folderId === null) return
  const folder = useApp.getState().folders.find((f) => f.id === folderId)
  if (!folder) throw new Error('That folder no longer exists.')
  if ((folder.kind ?? 'server') !== 'server') throw new Error('That folder is not a server folder.')
  if (folder.workspaceId !== workspaceId) throw new Error('That folder is in a different workspace.')
}

/** Main refuses a same-named sibling before asking, but from a cache a save
 *  behind; this is the live tree. `except` is the folder being renamed. */
function checkFolderNameFree(workspaceId: string, parentId: string | null, name: string, except?: string): void {
  const key = nameKey(name)
  const taken = useApp
    .getState()
    .folders.some(
      (f) =>
        f.id !== except &&
        f.workspaceId === workspaceId &&
        (f.kind ?? 'server') === 'server' &&
        (f.parentId ?? null) === parentId &&
        nameKey(f.name) === key
    )
  if (taken) throw new Error('A folder with that name already exists there.')
}

/**
 * Written to disk now rather than on the debounce, because main's cache is
 * refreshed from that save and the agent's next call reads the cache: without
 * this, "create a folder, then file a server into it" fails on the second step.
 *
 * A failed write still answers ok: the change exists in the app, and an error
 * would have the agent try again and make it twice. The write is re-armed on
 * the usual debounce instead -- flushSave cleared that timer, so nothing else
 * would retry it until the next edit.
 */
async function saved(): Promise<void> {
  try {
    await flushSave()
  } catch {
    saveSoon()
  }
}

function nameOf(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) throw new Error('A name is required.')
  return name
}

// Mounted once at the app root, like ApprovalWatcher. The add_server MCP tool
// has already resolved the workspace, checked the access group and taken the
// user's approval by the time this runs — the work left here is the part only
// the renderer can do, because it owns the connection list and the persistence
// that follows from changing it.
export function AgentConfigWatcher(): null {
  useEffect(() => {
    const api = window.pmfOps?.aiMcp
    const off = bridgeOn('aiMcp.onCreateServerRequest', api?.onCreateServerRequest, ({ id, request }) => {
      void (async () => {
        const req = request as unknown as CreateRequest
        try {
          // Before the row exists, so a refusal leaves nothing to take back.
          checkUnlocked(req.workspaceId)
          if (req.folderId) checkServerFolder(req.workspaceId, req.folderId)
          const serverId = useApp.getState().addServer({
            workspaceId: req.workspaceId,
            name: req.name,
            host: req.host,
            port: req.port,
            username: req.username,
            auth: req.auth,
            os: req.os ?? 'Linux',
            // The jump chain. `addServer` builds its record field by field, so
            // a field that is not named here is dropped in silence — which is
            // exactly how a bastion-only server would come back configured to
            // dial direct and time out, with nothing saying why.
            route: toHops(req.route) ?? [],
            folderId: req.folderId ?? null,
            // Same trap, same fix: without this a cloud server would be saved
            // with an empty host and no way to reach anything.
            ...(req.cloud ? { cloud: req.cloud } : {})
          })

          // Same shape AddServerModal writes: credentials go to OS secure
          // storage keyed by server id, never into the connection list itself.
          // A cloud server has no credential to store: the provider mints a
          // short-lived one per connection and PMF Ops keeps none of it.
          // Certificate auth is the key plus the certificate beside it, in the
          // same blob AddServerModal writes; no certificatePath means OpenSSH's
          // `-cert.pub` convention, applied when the connection is dialled.
          let secret: {
            password?: string
            keyPath?: string
            passphrase?: string
            certificatePath?: string
            vaultEntryId?: string
          } | null = req.cloud
            ? null
            : req.auth === 'password'
              ? { password: req.password }
              : req.auth === 'key' || req.auth === 'certificate'
                ? {
                    keyPath: req.keyPath,
                    passphrase: req.passphrase || undefined,
                    ...(req.auth === 'certificate' && req.certificatePath
                      ? { certificatePath: req.certificatePath }
                      : {})
                  }
                : null

          /**
           * Into the vault when it is already open, and NEVER a prompt.
           *
           * The same preference the two Add dialogs apply, for the same reason:
           * a credential in the vault is one record, reusable and rotated in
           * one place, and it travels inside an encrypted backup where a
           * keychain copy cannot. But this path has no person in it — raising a
           * master-password dialog because an agent did something unattended is
           * the original bug wearing a new hat. So it takes the vault when the
           * vault is there for the taking and the keychain otherwise, and the
           * toast below says which, because "where did my credential go" should
           * not need a support thread.
           */
          let intoVault = false
          if (req.auth === 'password' && req.password && useVault.getState().stage === 'open') {
            const entryId = await useVault.getState().createEntry('login', {
              name: `${req.name} (${req.username})`,
              username: req.username,
              password: req.password,
              tags: ['server', 'agent']
            })
            if (entryId) {
              secret = { vaultEntryId: entryId }
              intoVault = true
            }
          }
          if (secret && (secret.password || secret.keyPath || secret.vaultEntryId)) {
            const ok = await window.pmfOps?.secrets.set(serverId, JSON.stringify(secret))
            if (ok === false) {
              // The server row is useless without the credential the agent
              // supplied, and half-adding it would leave the user to guess what
              // went wrong, so undo rather than report success.
              useApp.getState().deleteServer(serverId)
              // The agent is told; so is the person, who would otherwise see an
              // agent claim it added a server that is not there. Nothing in the
              // app can grant it access to the OS keychain, so this one has no
              // button — the sentence is the whole of what can be done.
              toast(t('ai.agentConfig.serverNotAdded', { name: req.name }), 'error')
              api?.replyCreateServer?.(id, {
                ok: false,
                error: 'OS secure storage is unavailable, so the credential could not be saved.'
              })
              return
            }
          }

          // Says which store the credential landed in. The two are not
          // interchangeable — a vault entry is reusable and travels in a
          // backup, a keychain copy is neither — so leaving it unsaid is
          // leaving the reader to find out later and wonder.
          toast(
            intoVault
              ? t('ai.agentConfig.serverAddedVault', { name: req.name })
              : t('ai.agentConfig.serverAdded', { name: req.name }),
            'ok',
            {
              label: t('ai.agentConfig.showIt'),
              run: () => useApp.getState().setActivity('connections')
            }
          )
          await saved()
          api?.replyCreateServer?.(id, { ok: true, serverId })
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          toast(t('ai.agentConfig.addFailed', { name: req.name, reason }), 'error')
          api?.replyCreateServer?.(id, { ok: false, error: reason })
        }
      })()
    })

    // Everything that is not an add. One store call each, so unlike the add
    // path above there is no half-written state to unwind — but a removal has
    // to take the credential with it, because deleteServer does not.
    const offWrite = bridgeOn('aiMcp.onConfigWriteRequest', api?.onConfigWriteRequest, ({ id, request }) => {
      void (async () => {
        const req = request as unknown as ConfigRequest
        try {
          switch (req.kind) {
            case 'server.update': {
              const before = useApp.getState().servers.find((s) => s.id === req.serverId)
              if (!before) throw new Error('That server no longer exists.')
              checkUnlocked(before.workspaceId)
              const { password, keyPath, passphrase, certificatePath, route } = req.patch
              const rest = agentServerFields(req.patch)
              const hops = toHops(route)
              // Checked against the server's own workspace, which no patch can
              // change, and before anything is written so a refusal is whole.
              const moving = req.patch.folderId !== undefined
              if (moving) checkServerFolder(before.workspaceId, req.patch.folderId ?? null)
              // The credential below is rewritten whole, in the shape the
              // sign-in method reads, so one that does not fit it would be
              // stored as nothing. Main refuses that before asking anyone; this
              // is the same rule again, here because it must hold before
              // anything is written.
              const authAfter = req.patch.auth ?? before.auth
              const fits =
                authAfter === 'password'
                  ? !!password && !keyPath && !passphrase
                  : (authAfter === 'key' || authAfter === 'certificate') && !!keyPath && !password
              if ((password || keyPath || passphrase) && !fits)
                throw new Error('That credential does not fit how this server signs in.')
              // A move alone is not an edit: updateServer bumps the revision and
              // retires every live connection to the server, which is right for
              // a new host or credential and wrong for a sidebar reshuffle.
              const onlyMoving =
                moving && !Object.entries(req.patch).some(([k, v]) => k !== 'folderId' && v !== undefined)
              if (!onlyMoving)
                useApp.getState().updateServer(req.serverId, { ...rest, ...(hops ? { route: hops } : {}) })
              if (req.patch.folderId !== undefined) useApp.getState().moveServerToFolder(req.serverId, req.patch.folderId)

              // A credential is only rewritten when the agent sent one. An
              // update that changes a port must not silently erase the key the
              // connection has been using.
              if (password || keyPath || passphrase) {
                const secret =
                  (req.patch.auth ?? before.auth) === 'password'
                    ? { password }
                    : { keyPath, passphrase: passphrase || undefined, ...(certificatePath ? { certificatePath } : {}) }
                const ok = await window.pmfOps?.secrets.set(req.serverId, JSON.stringify(secret))
                if (ok === false) {
                  // Unlike the add path there is nothing to roll back to --
                  // the old credential is already gone from our hands. Say so
                  // rather than reporting a success that left the connection
                  // unable to authenticate.
                  toast(t('ai.agentConfig.changedNoCredential', { name: before.name }), 'error')
                  api?.replyConfigWrite?.(id, {
                    ok: false,
                    error: 'OS secure storage is unavailable, so the credential could not be saved.'
                  })
                  return
                }
              }
              toast(t('ai.agentConfig.serverChanged', { name: rest.name ?? before.name }), 'ok', {
                label: t('ai.agentConfig.showIt'),
                run: () => useApp.getState().setActivity('connections')
              })
              if (moving) await saved()
              api?.replyConfigWrite?.(id, { ok: true, id: req.serverId })
              return
            }
            case 'server.remove': {
              const gone = useApp.getState().servers.find((s) => s.id === req.serverId)
              if (!gone) throw new Error('That server no longer exists.')
              useApp.getState().deleteServer(req.serverId)
              // `deleteServer` forgets alerts, metrics and tabs but not the
              // credential -- ConnectionTree does that separately, and a
              // removal that left one behind would be the worst possible
              // half-completion for a tool whose whole purpose is cleanup.
              void window.pmfOps?.secrets.delete(req.serverId)
              void window.pmfOps?.secrets.delete(rdpSecretId(req.serverId))
              toast(t('ai.agentConfig.serverRemoved', { name: gone.name }), 'ok')
              api?.replyConfigWrite?.(id, { ok: true, id: req.serverId })
              return
            }
            case 'tunnel.add': {
              // Checked again here, where the write happens. The bridge checks
              // before asking too, but an approval can wait minutes, and a
              // tunnel with the same name may be added meanwhile.
              const tunnelName = req.name.toLowerCase()
              if (
                useApp
                  .getState()
                  .tunnels.some((x) => x.workspaceId === req.workspaceId && x.name.toLowerCase() === tunnelName)
              ) {
                throw new Error(`A tunnel named "${req.name}" already exists in that workspace.`)
              }
              const tunnelId = useApp.getState().addTunnel({
                name: req.name,
                kind: req.tunnelKind,
                serverId: req.serverId,
                listen: req.listen,
                target: req.target,
                // The carrier's workspace, which main resolved. Without it the
                // tunnel landed in whichever workspace was on screen.
                workspaceId: req.workspaceId
              })
              // Says that it is defined and NOT running. The two are separate
              // approvals on the bridge and conflating them here would make the
              // toast promise something that has not happened.
              toast(t('ai.agentConfig.tunnelDefined', { name: req.name }), 'ok', {
                label: t('ai.agentConfig.showIt'),
                run: () => useApp.getState().setActivity('tunnels')
              })
              api?.replyConfigWrite?.(id, { ok: true, id: tunnelId })
              return
            }
            case 'tunnel.remove': {
              const gone = useApp.getState().tunnels.find((x) => x.id === req.tunnelId)
              if (!gone) throw new Error('That tunnel no longer exists.')
              // Stop before forgetting: a running forward whose record is gone
              // is a listener nothing in the UI can close.
              await window.pmfOps?.tunnel?.stop(req.tunnelId)
              useApp.getState().deleteTunnel(req.tunnelId)
              toast(t('ai.agentConfig.tunnelRemoved', { name: gone.name }), 'ok')
              api?.replyConfigWrite?.(id, { ok: true, id: req.tunnelId })
              return
            }
            case 'database.add': {
              // Same race as tunnel.add: query_database addresses a database by
              // name, so a duplicate would make one of the two unreachable.
              const databaseName = req.fields.name.toLowerCase()
              if (
                useApp
                  .getState()
                  .databases.some((d) => d.workspaceId === req.workspaceId && d.name.toLowerCase() === databaseName)
              ) {
                throw new Error(`A database named "${req.fields.name}" already exists in that workspace.`)
              }
              const databaseId = useApp.getState().addDatabase({
                ...req.fields,
                folderId: null,
                vpnProfileId: null,
                workspaceId: req.workspaceId
              })
              let intoVault = false
              if (req.secret) {
                const put = await databaseSecretFor(req.fields.name, req.fields.username, req.secret)
                intoVault = put.intoVault
                const ok = await window.pmfOps?.secrets.set(databaseId, JSON.stringify(put.stored))
                if (ok === false) {
                  // Same call as the server add: a connection saved without the
                  // credential the agent supplied cannot authenticate, so it is
                  // taken back out rather than reported as added.
                  useApp.getState().deleteDatabase(databaseId)
                  toast(t('ai.agentConfig.databaseNotAdded', { name: req.fields.name }), 'error')
                  api?.replyConfigWrite?.(id, {
                    ok: false,
                    error: 'OS secure storage is unavailable, so the credential could not be saved.'
                  })
                  return
                }
              }
              toast(
                intoVault
                  ? t('ai.agentConfig.databaseAddedVault', { name: req.fields.name })
                  : t('ai.agentConfig.databaseAdded', { name: req.fields.name }),
                'ok',
                { label: t('ai.agentConfig.showIt'), run: () => useApp.getState().setActivity('databases') }
              )
              api?.replyConfigWrite?.(id, { ok: true, id: databaseId })
              return
            }
            case 'database.update': {
              const before = useApp.getState().databases.find((d) => d.id === req.databaseId)
              if (!before) throw new Error('That database no longer exists.')
              // Through the dialog's own save path, which bumps the revision and
              // closes the cached client -- so the next query reaches what the
              // record now names rather than what it used to.
              saveDatabaseEdit(req.databaseId, req.patch)
              if (req.secret) {
                const name = req.patch.name ?? before.name
                const put = await databaseSecretFor(name, req.patch.username ?? before.username, req.secret)
                const ok = await window.pmfOps?.secrets.set(req.databaseId, JSON.stringify(put.stored))
                if (ok === false) {
                  toast(t('ai.agentConfig.changedNoCredential', { name }), 'error')
                  api?.replyConfigWrite?.(id, {
                    ok: false,
                    error: 'OS secure storage is unavailable, so the credential could not be saved.'
                  })
                  return
                }
              }
              toast(t('ai.agentConfig.databaseChanged', { name: req.patch.name ?? before.name }), 'ok', {
                label: t('ai.agentConfig.showIt'),
                run: () => useApp.getState().setActivity('databases')
              })
              api?.replyConfigWrite?.(id, { ok: true, id: req.databaseId })
              return
            }
            case 'database.remove': {
              const gone = useApp.getState().databases.find((d) => d.id === req.databaseId)
              if (!gone) throw new Error('That database no longer exists.')
              // Close before forgetting, as a tunnel is stopped first: a pooled
              // client whose record is gone is a connection nothing can close.
              await window.pmfOps?.db?.close?.(req.databaseId)
              useApp.getState().deleteDatabase(req.databaseId)
              void window.pmfOps?.secrets.delete(req.databaseId)
              toast(t('ai.agentConfig.databaseRemoved', { name: gone.name }), 'ok')
              api?.replyConfigWrite?.(id, { ok: true, id: req.databaseId })
              return
            }
            // A new workspace is in no session, this one's included, until the
            // person grants it under AI & MCP -> Sessions. Never locked, hidden
            // or password-protected: those are the person's to set.
            case 'workspace.add': {
              const name = nameOf(req.name)
              const workspaceId = useApp.getState().addWorkspace(name, undefined, { agentCreated: true })
              toast(t('ai.agentConfig.workspaceAdded', { name }), 'ok')
              await saved()
              api?.replyConfigWrite?.(id, { ok: true, id: workspaceId })
              return
            }
            case 'workspace.rename': {
              const name = nameOf(req.name)
              const before = useApp.getState().workspaces.find((w) => w.id === req.workspaceId)
              if (!before) throw new Error('That workspace no longer exists.')
              checkUnlocked(req.workspaceId)
              useApp.getState().renameWorkspace(req.workspaceId, name)
              toast(t('ai.agentConfig.workspaceRenamed', { from: before.name, name }), 'ok')
              await saved()
              api?.replyConfigWrite?.(id, { ok: true, id: req.workspaceId })
              return
            }
            case 'server.tags': {
              const before = useApp.getState().servers.find((s) => s.id === req.serverId)
              if (!before) throw new Error('That server no longer exists.')
              checkUnlocked(before.workspaceId)
              const tags = normalizeTags(Array.isArray(req.tags) ? req.tags.filter((x) => typeof x === 'string') : [])
              // Not updateServer: that retires every live connection to the
              // server, which is right for a new address and wrong for a label.
              useApp.setState((st) => ({
                servers: st.servers.map((x) => (x.id === req.serverId ? { ...x, tags } : x))
              }))
              toast(t('ai.agentConfig.serverTagged', { name: before.name, tags: tags.join(', ') || t('common.none').toLowerCase() }), 'ok')
              await saved()
              api?.replyConfigWrite?.(id, { ok: true, id: req.serverId })
              return
            }
            case 'monitoring.settings': {
              const before = useApp.getState().settings
              const watched = new Set(before.watchedUnits ?? [])
              for (const k of req.unwatch) watched.delete(k)
              for (const k of req.watch) watched.add(k)
              const patch: Partial<typeof before> = { watchedUnits: [...watched] }
              const p = req.patch
              if (typeof p.resourceAlertsEnabled === 'boolean') patch.resourceAlertsEnabled = p.resourceAlertsEnabled
              if (typeof p.resourceAlertThreshold === 'number') patch.resourceAlertThreshold = p.resourceAlertThreshold
              if (p.unitAlertMode === 'watched' || p.unitAlertMode === 'all') patch.unitAlertMode = p.unitAlertMode
              if (typeof p.fleetSamplingEnabled === 'boolean') patch.fleetSamplingEnabled = p.fleetSamplingEnabled
              if (typeof p.fleetSamplingIntervalMs === 'number') patch.fleetSamplingIntervalMs = p.fleetSamplingIntervalMs
              useApp.getState().setSettings(patch)
              toast(t('ai.agentConfig.monitoringChanged'), 'ok')
              await saved()
              api?.replyConfigWrite?.(id, { ok: true })
              return
            }
            case 'monitorGroup.assign': {
              const srv = useApp.getState().servers.find((s) => s.id === req.serverId)
              if (!srv) throw new Error('That server no longer exists.')
              checkUnlocked(srv.workspaceId)
              const ws = srv.workspaceId
              const groups = useApp.getState().monitorGroups.filter((g) => g.workspaceId === ws)
              let targetId: string | null
              let created: string | null = null
              if (req.newGroupName !== undefined) {
                const name = nameOf(req.newGroupName)
                const existing = groups.find((g) => !g.system && nameKey(g.name) === nameKey(name))
                if (existing) targetId = existing.id
                else {
                  created = `mg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
                  targetId = created
                }
              } else if (req.groupId === null) {
                targetId = groups.find((g) => g.system)?.id ?? null
              } else {
                const g = groups.find((x) => x.id === req.groupId)
                if (!g) throw new Error('That group no longer exists.')
                targetId = g.id
              }
              // The server's own workspace only, by id, so nothing here can
              // reach a group anywhere else.
              useApp.setState((st) => {
                const base = created
                  ? [
                      ...st.monitorGroups,
                      { id: created, workspaceId: ws, name: nameOf(req.newGroupName), collapsed: false, serverIds: [] }
                    ]
                  : st.monitorGroups
                return {
                  monitorGroups: base.map((g) => {
                    if (g.workspaceId !== ws) return g
                    const without = g.serverIds.filter((x) => x !== req.serverId)
                    return g.id === targetId ? { ...g, serverIds: [...without, req.serverId] } : { ...g, serverIds: without }
                  })
                }
              })
              const groupName = useApp.getState().monitorGroups.find((g) => g.id === targetId)
              toast(
                t('ai.agentConfig.serverGrouped', {
                  name: srv.name,
                  group: groupName && !groupName.system ? groupName.name : t('monitor.groups.ungrouped')
                }),
                'ok'
              )
              await saved()
              api?.replyConfigWrite?.(id, { ok: true, id: targetId ?? undefined })
              return
            }
            case 'vault.add': {
              checkUnlocked(req.workspaceId)
              const vault = useVault.getState()
              // Main checked this before anyone was asked, and the vault can
              // lock while the approval is on screen. createEntry refuses a
              // vault that is not open too; this says why in words the agent
              // can pass on.
              //
              // A name already in the vault is NOT refused, here or in main:
              // the refusal would tell the agent which names exist. See
              // create_vault_entry in mcpServer.ts.
              if (vault.stage !== 'open') throw new Error('The vault was locked before the entry could be saved.')
              const name = req.entry.name
              const entryId = await vault.createEntry(req.entry.kind, {
                name,
                workspaceId: req.workspaceId,
                username: req.entry.username,
                password: req.entry.secret,
                url: req.entry.url,
                notes: req.entry.notes,
                ...(req.entry.privateKey ? { privateKey: req.entry.privateKey } : {}),
                // Where it came from, on the entry itself: the toast below is
                // gone in seconds and the question comes up months later.
                tags: ['ai-agent']
              })
              if (!entryId) throw new Error(useVault.getState().error ?? 'The vault did not save the entry.')
              toast(t('ai.agentConfig.vaultEntrySaved', { name }), 'ok', {
                label: t('ai.agentConfig.showIt'),
                run: () => {
                  useApp.getState().setActivity('vault')
                  useVault.getState().select(entryId)
                }
              })
              api?.replyConfigWrite?.(id, { ok: true, id: entryId })
              return
            }
            case 'folder.add': {
              const name = nameOf(req.name)
              if (!useApp.getState().workspaces.some((w) => w.id === req.workspaceId))
                throw new Error('That workspace no longer exists.')
              checkServerFolder(req.workspaceId, req.parentId ?? null)
              checkFolderNameFree(req.workspaceId, req.parentId ?? null, name)
              const folderId = useApp.getState().addFolder(name, req.parentId ?? null, 'server', req.workspaceId)
              toast(t('ai.agentConfig.folderAdded', { name }), 'ok', {
                label: t('ai.agentConfig.showIt'),
                run: () => useApp.getState().setActivity('connections')
              })
              await saved()
              api?.replyConfigWrite?.(id, { ok: true, id: folderId })
              return
            }
            case 'folder.rename': {
              const name = nameOf(req.name)
              const before = useApp.getState().folders.find((f) => f.id === req.folderId)
              if (!before) throw new Error('That folder no longer exists.')
              // Database folders are a separate tree the folder tools do not
              // speak for.
              if ((before.kind ?? 'server') !== 'server') throw new Error('That folder is not a server folder.')
              checkUnlocked(before.workspaceId)
              checkFolderNameFree(before.workspaceId, before.parentId ?? null, name, before.id)
              useApp.getState().renameFolder(req.folderId, name)
              toast(t('ai.agentConfig.folderRenamed', { from: before.name, name }), 'ok')
              await saved()
              api?.replyConfigWrite?.(id, { ok: true, id: req.folderId })
              return
            }
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          toast(t('ai.agentConfig.writeFailed', { reason }), 'error')
          api?.replyConfigWrite?.(id, { ok: false, error: reason })
        }
      })()
    })

    return () => {
      off?.()
      offWrite?.()
    }
  }, [])

  return null
}
