import { useMemo, useRef, useState, useEffect } from 'react'
import { useWhatsNew } from '../../store/whatsNew'
import {
  Sparkles,
  Search,
  Server as ServerIcon,
  Network,
  Layers,
  Settings,
  Plus,
  Copy,
  Terminal as TerminalIcon,
  Activity,
  Bot,
  Download,
  Bug,
  CornerDownLeft,
  ListChecks,
  Database,
  Shield,
  SlidersHorizontal
} from 'lucide-react'
import { settingIndex } from '../settings/Settings'
import { findLocalTab, useApp } from '../../store/app'
import { useClickOutside } from '../../hooks/useClickOutside'
import {
  AI_SECTIONS,
  AI_SECTION_LABEL_KEYS,
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_LABEL_KEYS,
  openAi,
  openMonitor,
  openOperations,
  openSettings,
  openTunnels
} from '../../store/nav'
import { ACTIVITY_ITEMS } from '../layout/ActivityBar'
import { MODULES, isOperateModule, moduleEnabled } from '../../../../shared/modules'
import { reportBug } from '../../lib/reportBug'
import { fuzzyScore } from '../../lib/fuzzy'
import { templateTerminalText, type JobTemplate } from '../../../../shared/jobCompose'
import { httpPaletteCommands } from '../http/paletteCommands'
import { useT } from '../../lib/i18n'
import { isContainerMode } from '../../lib/containers'

interface Cmd {
  id: string
  group: string
  title: string
  sub?: string
  /** Words it is found by that are not shown: a setting's description and
   *  aliases, a database's engine. */
  keywords?: string
  /** Only offered once something is typed. Every setting and database in an
   *  empty palette would bury the actions it opens with. */
  searchOnly?: boolean
  icon: React.ReactNode
  run: () => void
}

/** At most this many results per group once something is typed, so one big
 *  group (forty servers) cannot push every other kind of answer off screen. */
const PER_GROUP = 8

/**
 * How well a command answers the query. The title counts double, so a server
 * called "backup" beats the setting whose description mentions backups.
 *
 * Hidden keywords (a setting's description, its aliases) only count as words:
 * every word of the query has to appear in them as typed. Scattered-letter
 * matching over a whole description matched nearly anything, so "pg" found
 * "Install on quit" by way of its description.
 */
function scoreCmd(query: string, c: Cmd): number {
  const shown = `${c.title} ${c.sub ?? ''}`
  let best = Math.max(fuzzyScore(query, c.title) * 2, fuzzyScore(query, shown))
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const all = ` ${shown} ${c.group} ${c.keywords ?? ''}`.toLowerCase()
  // At the start of a word: "pg" is not in "upgrade".
  const atWord = (w: string): boolean => new RegExp(`[^a-z0-9]${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(all)
  if (words.length > 0 && words.every(atWord)) best = Math.max(best, 9_000 - all.length)
  return best
}

export function CommandPalette(): React.JSX.Element {
  const t = useT()
  const store = useApp()
  const close = (): void => store.togglePalette(false)
  const ref = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useClickOutside(ref, close)

  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Saved job templates live in main, so they arrive a frame after the rest --
  // the one asynchronous group here. Only asked for when Jobs is switched on:
  // templates are part of that module, and a palette that listed them with it
  // off would be advertising a surface this install declined.
  const jobsOn = moduleEnabled(store.settings.modules, 'jobs')
  const [templates, setTemplates] = useState<JobTemplate[]>([])
  useEffect(() => {
    if (!jobsOn) return
    let live = true
    void window.pmfOps?.jobTemplates
      ?.list()
      .then((r) => live && setTemplates(r?.templates ?? []))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [jobsOn])

  const commands = useMemo<Cmd[]>(() => {
    const list: Cmd[] = []
    store.workspaces
      .filter((w) => !w.hidden)
      .forEach((w) =>
        list.push({
          id: `ws-${w.id}`,
          group: t('palette.group.workspaces'),
          title: w.name,
          sub: t('palette.switchWorkspace'),
          icon: <Layers size={16} />,
          run: () => store.setWorkspace(w.id)
        })
      )
    store
      .workspaceServers()
      .forEach((s) =>
        list.push({
          id: `s-${s.id}`,
          group: t('palette.group.servers'),
          title: s.name,
          sub: `${s.username}@${s.host}`,
          icon: <ServerIcon size={16} />,
          run: () => {
            store.setActivity('connections')
            store.openServer(s.id, 'terminal')
          }
        })
      )
    // Shells on this machine. Read straight from the store slice — nothing is
    // fetched here, because a useMemo cannot await and a palette that populated
    // itself asynchronously would render its first frame without these. The
    // slice is filled by the tab bar's shell menu, which is mounted for the life
    // of the workspace panel.
    if (store.settings.localTerminalEnabled !== false) {
      const tabs = store.workspaceTabs()
      const ws = store.activeId()
      store.localShells.forEach((sh) => {
        // Named entries in this palette take you to the thing they name. A
        // server row focuses its open tab rather than dialling a second
        // session; a shell row did the opposite, so "zsh" meant a new tab every
        // time no matter how many were already running. Identity — workspace,
        // shell id, cwd — lives in `findLocalTab` beside the action, which is
        // where the reasoning is written down.
        const open = findLocalTab(tabs, ws, sh.id)
        list.push({
          id: `local-${sh.id}`,
          group: t('palette.group.localShells'),
          title: sh.label,
          // The path, never the id: ids are opaque and mean nothing to a reader.
          sub: open
            ? t('palette.shellOpen', { path: sh.path })
            : sh.isDefault
              ? t('palette.shellDefault', { path: sh.path })
              : sh.path,
          icon: <TerminalIcon size={16} />,
          run: () => {
            store.setActivity('connections')
            store.focusOrOpenLocal(sh)
          }
        })
        // A second zsh is a real thing to want, so focusing must not be the only
        // thing on offer. Same idiom as Duplicate Current Tab above: a separate
        // row, present only while focusing is what the plain row would do, so
        // the deliberate path is one keystroke away rather than behind
        // reopening the palette on the tab you just landed on.
        if (open)
          list.push({
            id: `local-new-${sh.id}`,
            group: t('palette.group.localShells'),
            title: t('palette.newShellSession', { label: sh.label }),
            sub: t('palette.newShellSessionSub'),
            icon: <Plus size={16} />,
            run: () => {
              store.setActivity('connections')
              store.openLocal(sh)
            }
          })
      })
    }
    store.workspaceDatabases().forEach((d) =>
      list.push({
        id: `db-${d.id}`,
        group: t('palette.group.databases'),
        title: d.name,
        sub: [d.kind, d.database || d.host].filter(Boolean).join(' · '),
        keywords: `${d.host} ${d.username} database db sql`,
        searchOnly: true,
        icon: <Database size={16} />,
        run: () => {
          store.setActivity('databases')
          store.openDatabase(d.id)
        }
      })
    )
    store.workspaceVpns().forEach((v) =>
      list.push({
        id: `vpn-${v.id}`,
        group: t('palette.group.vpns'),
        title: v.name,
        keywords: 'vpn wireguard openvpn',
        searchOnly: true,
        icon: <Shield size={16} />,
        run: () => openTunnels()
      })
    )
    store
      .workspaceTunnels()
      .forEach((tn) =>
        list.push({
          id: `t-${tn.id}`,
          group: t('palette.group.tunnels'),
          title: tn.name,
          sub: `${tn.listen} → ${tn.target}`,
          icon: <Network size={16} />,
          // The entry is titled with this tunnel's name, so it has to land on
          // this tunnel. Opening the page and leaving the user to find it again
          // in the list is what a row named after one thing must not do.
          run: () => openTunnels({ kind: 'select', tunnelId: tn.id })
        })
      )

    const current = store.activeTab()
    // "Run in this terminal". It REQUESTS the paste confirmation in the active
    // pane and writes nothing: the pane shows every line, and only its button
    // sends them. One row per template, and only while the active pane is a
    // live session -- not a demo shell, not a dead or dormant one.
    const paneId = current ? (store.panes[current.id]?.activePaneId ?? current.id) : null
    if (current?.view === 'terminal' && paneId && store.pasteTargets[paneId]) {
      templates.forEach((tpl) => {
        const text = templateTerminalText(tpl)
        list.push({
          id: `tpl-${tpl.id}`,
          group: t('palette.group.jobTemplates'),
          title: t('palette.runTemplate', { name: tpl.name }),
          sub: t('palette.runTemplateSub', { count: text.split('\n').length }),
          icon: <ListChecks size={16} />,
          run: () => store.requestTerminalPaste(paneId, text)
        })
      })
    }
    const actions: Cmd[] = [
      // Opening a server from here focuses its existing tab, so duplicating is
      // the way to get a second session on the same box from the palette.
      ...(current
        ? [
            {
              id: 'a-dup',
              group: t('palette.group.actions'),
              title: t('palette.duplicateTab'),
              sub: current.title,
              icon: <Copy size={16} />,
              run: () => store.duplicateTab(current.id)
            }
          ]
        : []),
      { id: 'a-add', group: t('palette.group.actions'), title: t('palette.addServer'), icon: <Plus size={16} />, run: () => store.setModal('add-server') },
      { id: 'a-ws', group: t('palette.group.actions'), title: t('palette.newWorkspace'), icon: <Plus size={16} />, run: () => store.setModal('workspaces') },
      { id: 'a-mon', group: t('palette.group.actions'), title: t('palette.openFleetMonitor'), icon: <Activity size={16} />, run: () => openMonitor('overview') },
      { id: 'a-term', group: t('palette.group.actions'), title: t('palette.openConnections'), icon: <TerminalIcon size={16} />, run: () => store.setActivity('connections') },
      {
        id: 'a-import',
        group: t('palette.group.actions'),
        title: t('palette.importSsh'),
        sub: t('palette.importSshSub'),
        icon: <Download size={16} />,
        run: () => {
          store.setActivity('connections')
          store.setModal('import-ssh')
        }
      },
      {
        id: 'a-import-db',
        group: t('palette.group.actions'),
        title: t('palette.importDatabases'),
        sub: t('palette.importDatabasesSub'),
        icon: <Download size={16} />,
        run: () => {
          store.setActivity('databases')
          store.setModal('import-db')
        }
      },
      // The same one click as the rail's bug button, for the half of this
      // audience that reaches for Ctrl+K before it reaches for a mouse. Both
      // call the one function, so neither can drift into saving or copying
      // without opening, or opening without either.
      {
        id: 'a-bug',
        group: t('palette.group.actions'),
        title: t('palette.reportBug'),
        sub: t('palette.reportBugSub'),
        icon: <Bug size={16} />,
        run: () => void reportBug()
      },
      {
        id: 'a-whatsnew',
        group: t('palette.group.actions'),
        title: t('palette.whatsNew'),
        icon: <Sparkles size={16} />,
        run: () =>
          void window.pmfOps
            ?.getVersion?.()
            .then((v) => v && useWhatsNew.getState().show(null, v))
            .catch(() => {})
      },
      { id: 'a-set', group: t('common.settings'), title: t('palette.openSettings'), icon: <Settings size={16} />, run: () => store.setActivity('settings') }
    ]

    /**
     * Everywhere the app can go.
     *
     * Built from the same registries the chrome is built from -- the activity
     * bar's own list, the module registry, the settings section list -- rather
     * than from a hand-kept copy. The hand-kept copy is why Databases, Vault,
     * the HTTP client, AI & MCP, Operations, twenty monitor modules and
     * fourteen settings pages were all unreachable from Ctrl+K while the
     * walkthrough said it "reaches every server, workspace, tunnel and action
     * in the app".
     */
    const destinations: Cmd[] = ACTIVITY_ITEMS.map((a) => ({
      id: `go-${a.id}`,
      group: t('palette.group.goTo'),
      title: t(a.labelKey),
      icon: a.icon,
      run: () => (a.id === 'monitor' ? openMonitor('overview') : store.setActivity(a.id))
    }))

    // Only the modules this install has switched on. Listing the rest would be
    // advertising through a control that cannot deliver them -- Settings >
    // Modules is where a module is turned on, and it says so.
    const modules: Cmd[] = MODULES.filter((m) => moduleEnabled(store.settings.modules, m.id)).map(
      (m) => ({
        id: `mod-${m.id}`,
        group: t(isOperateModule(m.id) ? 'palette.group.operations' : 'palette.group.monitoring'),
        title: t(m.labelKey),
        // Docker and Kubernetes are the two modes of one page now; the line
        // under the name says which page they open, and "containers" finds both.
        ...(isContainerMode(m.id)
          ? { sub: t('containers.paletteSub'), keywords: t('containers.title') }
          : {}),
        icon: <Activity size={16} />,
        run: () =>
          isOperateModule(m.id) ? openOperations(m.id as never) : openMonitor(m.id as never)
      })
    )

    // The two Operations tabs that are not a module of their own: crontab
    // editing and service installs come with Jobs. Without these, "schedule"
    // in the palette found the read-only Monitoring list and nothing that
    // could change one.
    const operationsTasks: Cmd[] = jobsOn
      ? (['schedule', 'install'] as const).map((tab) => ({
          id: `ops-${tab}`,
          group: t('palette.group.operations'),
          title: t(tab === 'schedule' ? 'operations.open.schedule' : 'operations.open.install'),
          icon: <Activity size={16} />,
          run: () => openOperations(tab)
        }))
      : []

    // Every page of AI & MCP, not just the destination. Without this the
    // palette reached the panel and left you on whichever page it was last on,
    // and Approvals and Active Sessions had no pointer anywhere in the app.
    const aiPages: Cmd[] = AI_SECTIONS.map((id) => ({
      id: `ai-${id}`,
      group: t('palette.group.ai'),
      title: t(AI_SECTION_LABEL_KEYS[id]),
      sub: t('palette.group.ai'),
      icon: <Bot size={16} />,
      run: () => openAi(id)
    }))

    const settingsPages: Cmd[] = SETTINGS_SECTIONS.map((id) => ({
      id: `set-${id}`,
      group: t('common.settings'),
      title: t(SETTINGS_SECTION_LABEL_KEYS[id]),
      sub: t('common.settings'),
      icon: <Settings size={16} />,
      run: () => openSettings(id)
    }))

    // Every indexed setting, by name, landing on its row: "font size" goes
    // to the terminal font size, not to a Settings page to scan.
    const settingRows: Cmd[] = settingIndex().map((e) => ({
      id: `opt-${e.section}-${e.titleKey}`,
      group: t('palette.group.settingOptions'),
      title: e.title,
      sub: t(SETTINGS_SECTION_LABEL_KEYS[e.section]),
      keywords: e.keywords,
      searchOnly: true,
      icon: <SlidersHorizontal size={16} />,
      run: () => openSettings(e.section, e.titleKey)
    }))

    return [
      ...actions,
      ...destinations,
      ...modules,
      ...operationsTasks,
      ...aiPages,
      ...settingsPages,
      ...list,
      ...httpPaletteCommands(store),
      ...settingRows
    ]
  }, [store, templates, t, jobsOn])

  const filtered = useMemo(() => {
    const query = q.trim()
    if (!query) return commands.filter((c) => !c.searchOnly)
    // Scored rather than filtered, so "kbs" finds Keyboard Shortcuts and the
    // best match is the one under the cursor when you press Enter. A palette
    // matched with `includes` makes you type the beginning of a word you would
    // have to already know.
    //
    // Then grouped, best group first: sorted flat, a server, a setting and a
    // server again each got their own heading, and the list read as noise.
    const scored = commands.map((c) => ({ c, score: scoreCmd(query, c) })).filter((r) => r.score > 0)
    // Once anything matches as typed, letters scattered across a long title
    // are noise: "pg" should list pg-primary, not "Download updates
    // automatically" for its p and its g. Without a direct hit they stay, so
    // "kbs" still finds Keyboard Shortcuts.
    const top = Math.max(0, ...scored.map((r) => r.score))
    const floor = top >= 5_000 ? top / 50 : 0
    const byGroup = new Map<string, { c: Cmd; score: number }[]>()
    for (const { c, score } of scored) {
      if (score < floor) continue
      const rows = byGroup.get(c.group) ?? []
      rows.push({ c, score })
      byGroup.set(c.group, rows)
    }
    return [...byGroup.values()]
      .map((rows) => rows.sort((a, b) => b.score - a.score).slice(0, PER_GROUP))
      .sort((a, b) => b[0].score - a[0].score)
      .flatMap((rows) => rows.map((r) => r.c))
  }, [q, commands])

  useEffect(() => setIdx(0), [q])

  const exec = (c?: Cmd): void => {
    if (!c) return
    c.run()
    close()
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIdx((i) => Math.min(filtered.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIdx((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      exec(filtered[idx])
    }
  }

  // group rendering
  let lastGroup = ''

  return (
    <div className="palette-scrim">
      <div className="palette" ref={ref}>
        <div className="palette-input">
          <Search size={18} className="faint" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder={t('palette.placeholder')}
          />
          <span className="kbd">Esc</span>
        </div>
        <div className="palette-list">
          {filtered.length === 0 && <div className="palette-empty">{t('palette.noResults', { query: q })}</div>}
          {filtered.map((c, i) => {
            const showGroup = c.group !== lastGroup
            lastGroup = c.group
            return (
              <div key={c.id}>
                {showGroup && <div className="palette-group">{c.group}</div>}
                <div
                  className={`palette-item${i === idx ? ' active' : ''}`}
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => exec(c)}
                >
                  <span className="p-icon">{c.icon}</span>
                  <span className="p-title">{c.title}</span>
                  {c.sub && <span className="p-sub">{c.sub}</span>}
                  <span className="spacer" />
                  {i === idx && <CornerDownLeft size={14} className="faint" />}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
