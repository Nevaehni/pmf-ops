import { useEffect, useState } from 'react'
import { FolderSharesIndicator } from './LocalMounts'
import {
  X,
  Plus,
  Copy,
  Pencil,
  ArrowLeftToLine,
  ArrowRightToLine,
  Terminal as TerminalIcon,
  FolderOpen,
  Activity,
  SplitSquareHorizontal,
  SplitSquareVertical,
  Columns3,
  LayoutGrid,
  Search,
  Server as ServerIcon,
  Monitor as MonitorIcon,
  HardDrive,
  Box,
  Download,
  History,
  PanelTopClose,
  PictureInPicture2,
  Sparkles,
  Bot,
  ChevronDown,
  ClipboardList,
  Link2,
  AtSign
} from 'lucide-react'
import {
  MAX_PANES,
  splitDirectionOf,
  useApp,
  useWorkspaceServers,
  useWorkspaceTabs
} from '../../store/app'
import type { SplitDirection, TabPanes } from '../../store/app'
import { usePaneDrag } from '../../store/paneDrag'
import { ContextMenu, MenuEntry } from '../connections/ContextMenu'
import { clsx } from '../../lib/format'
import { EmptyState } from '../common/EmptyState'
import { TerminalView } from '../terminal/TerminalView'
import { containerTransport, localTransport, sshTransport } from '../../lib/transport'
import { LocalShellMenu } from '../terminal/LocalShellMenu'
import { TabStrip } from './TabStrip'
import { PaneGrid } from './PaneGrid'
import { PaneLayer } from './PaneLayer'
import { SnapOverlay } from './SnapOverlay'
import { MonitorView } from './MonitorView'
import { LOCAL_ID, LOCAL_NAME } from '../../../../shared/execTarget'
import { MonitorStrip } from './MonitorStrip'
import { SftpView } from './SftpView'
import { HistoryView } from './HistoryView'
import { PopoutBar, PopoutStrip } from './PopoutBar'
import { AiCommandBar } from '../terminal/AiCommandBar'
import { useAiCommand } from '../../store/aiCommand'
import { useAgentActivity } from '../../store/agentActivity'
import { usePopout } from '../../store/popout'
import { RdpView } from '../rdp/RdpView'
import type { PanelView, Server, Tab, TabView } from '../../types'
import { useT } from '../../lib/i18n'
import { currentFocusTarget, resolveTarget, useFocusTarget, type FocusTarget } from '../../lib/focusTarget'
import { useShortcutLabel, withKeys } from '../../hooks/useShortcutHint'
import { copyText } from '../../lib/clipboard'
import { serverAddress, sshCommandFor } from '../../lib/sshCommand'
import { ClipboardView } from './ClipboardView'
import type { MessageKey } from '../../../../shared/i18n'

const VIEWS: { id: PanelView; labelKey: MessageKey; icon: React.ReactNode; command?: string }[] = [
  { id: 'terminal', labelKey: 'panel.view.terminal', icon: <TerminalIcon size={14} />, command: 'open-terminal-view' },
  { id: 'monitor', labelKey: 'panel.view.monitor', icon: <Activity size={14} /> },
  { id: 'files', labelKey: 'panel.view.files', icon: <FolderOpen size={14} />, command: 'open-files' },
  { id: 'history', labelKey: 'panel.view.history', icon: <History size={14} />, command: 'open-history' },
  { id: 'clipboard', labelKey: 'panel.view.clipboard', icon: <ClipboardList size={14} /> }
]

// A single tab pane. Every view the user has opened (Terminal / Monitor /
// Files) stays mounted for the tab's lifetime — only visibility toggles — so
// the SSH shell, the SFTP browser (path/state) and the live monitor all
// survive switching views and switching between tabs. Views are mounted
// lazily: a view isn't created until it's first opened.
//
// A tab can hold panes on different servers, so the Monitor, Files and History
// views, and the strip under the terminals, describe the FOCUSED pane's target
// rather than the tab's (lib/focusTarget.ts). Each target gets views of its
// own, kept mounted while a pane on it is in the tab, so moving focus back and
// forth keeps each server's Files path and History search where they were.
function TabPane({
  tab,
  server,
  tp,
  active
}: {
  tab: Tab
  server: Server | undefined
  // The tab's panes. Undefined only for a tab written into the store directly
  // rather than through one of the actions that create one — see Terminals().
  tp: TabPanes | undefined
  // Every tab stays mounted so sessions survive, so background work must be
  // gated on visibility rather than on being rendered.
  active: boolean
}): React.JSX.Element {
  const t = useT()
  const servers = useApp((s) => s.servers)
  const shells = useApp((s) => s.localShells)
  const focus = useFocusTarget(tab)
  // A popped-out tab's strip is in its own window (PopoutStrip); this one is
  // hidden behind the placeholder and must not sample as well.
  const poppedTabId = usePopout((s) => s.tabId)
  // A tab opened straight onto Files starts no shell until Terminal is shown.
  const [terminalSeen, setTerminalSeen] = useState(tab.view === 'terminal')
  useEffect(() => {
    if (tab.view === 'terminal') setTerminalSeen(true)
  }, [tab.view])

  if (tab.kind !== 'local' && !server) {
    return (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.unavailableTitle')}
        message={t('panel.pane.serverGone')}
      />
    )
  }

  // Before the view-by-view rendering below, because an RDP tab has none of
  // those views: no terminal to dock a monitor strip under, and no SFTP
  // channel. It is one surface, and `paneStyle` would only ever hide it.
  if (tab.kind === 'rdp' && server) {
    return <RdpView server={server} visible={active} />
  }

  // Every distinct target in the tab, in pane order, the focused one included.
  const targets = new Map<string, FocusTarget>()
  for (const p of tp?.panes ?? []) {
    const r = resolveTarget(p.target, p.id, servers, shells)
    if (!targets.has(r.key)) targets.set(r.key, r)
  }
  if (focus && !targets.has(focus.key)) targets.set(focus.key, focus)

  // No terminal is started for a files-only account: sshd would refuse the
  // shell, and the refusal is what used to mark the server offline and take
  // the Files view down with it.
  const filesOnly = server?.sftpOnly === true
  const stripServer = focus?.server && focus.kind !== 'rdp' ? focus.server : undefined

  return (
    <>
      {!filesOnly && (terminalSeen || tab.kind === 'local') && (
        <div
          style={{
            display: tab.view === 'terminal' ? 'flex' : 'none',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0
          }}
        >
          <Terminals tab={tab} tp={tp} />
          {/* Docked under the terminal rather than a separate view, so host
              load can be watched while working. It follows the focused pane,
              and is keyed by it so one server's history never runs on into
              another's. */}
          {stripServer && (
            <MonitorStrip key={stripServer.id} server={stripServer} visible={active && poppedTabId !== tab.id} />
          )}
        </div>
      )}
      {/* One list for the whole app, so not per target: see ClipboardView. */}
      {tab.view === 'clipboard' && (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          <ClipboardView tabId={tab.id} />
        </div>
      )}
      {[...targets.values()].map((target) => (
        <TargetViews
          key={target.key}
          tab={tab}
          target={target}
          shown={target.key === focus?.key}
          active={active}
        />
      ))}
    </>
  )
}

/**
 * The Monitor, Files and History views for one target of a tab. Mounted on
 * first use and kept while the tab holds a pane on that target.
 */
function TargetViews({
  tab,
  target,
  shown,
  active
}: {
  tab: Tab
  target: FocusTarget
  // Whether this is the focused pane's target.
  shown: boolean
  active: boolean
}): React.JSX.Element | null {
  const t = useT()
  const view = tab.view
  // Only the views opened while this target was focused.
  const [visited, setVisited] = useState<Set<TabView>>(() => new Set(shown ? [view] : []))
  useEffect(() => {
    if (shown) setVisited((v) => (v.has(view) ? v : new Set(v).add(view)))
  }, [shown, view])

  const paneStyle = (v: PanelView): React.CSSProperties => ({
    display: shown && view === v ? 'flex' : 'none',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0
  })
  const showing = (v: PanelView): boolean => active && shown && view === v

  /**
   * A local target still has no server and must never be handed one out of
   * the store — that is what the tab union exists to prevent, and what the
   * note at the top of shared/execTarget.ts is about: a row in `servers` is
   * persisted and mirrored into the MCP data cache, so writing one there would
   * hand an agent local execution with nobody having added a tool for it.
   *
   * `localHost` is not that. It is built during render, handed to one
   * component and thrown away, and `useServerMetrics` recognises its id and
   * sends the local marker instead of a connection config. Nothing persists
   * it and nothing else can see it.
   */
  if (target.kind === 'local') {
    return (
      <>
        {visited.has('monitor') && (
          <div style={paneStyle('monitor')}>
            <MonitorView server={localHost} visible={showing('monitor')} />
          </div>
        )}
        {visited.has('files') && (
          <div style={paneStyle('files')}>
            <SftpView tabId={tab.id} />
          </div>
        )}
        {visited.has('history') && (
          <div style={paneStyle('history')}>
            <HistoryView tabId={tab.id} target={`local:${target.shellId}`} local visible={showing('history')} />
          </div>
        )}
      </>
    )
  }

  const server = target.server
  if (!server || target.kind === 'rdp') {
    return shown && view !== 'terminal' && view !== 'clipboard' ? (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.unavailableTitle')}
        message={t('panel.pane.serverGone')}
      />
    ) : null
  }
  const filesOnly = server.sftpOnly === true

  return (
    <>
      {!filesOnly && visited.has('monitor') && (
        <div style={paneStyle('monitor')}>
          <MonitorView server={server} visible={showing('monitor')} />
        </div>
      )}
      {visited.has('files') && (
        <div style={paneStyle('files')}>
          <SftpView server={server} tabId={tab.id} />
        </div>
      )}
      {!filesOnly && visited.has('history') && (
        <div style={paneStyle('history')}>
          <HistoryView tabId={tab.id} target={`server:${server.id}`} local={false} visible={showing('history')} />
        </div>
      )}
    </>
  )
}

/**
 * This machine, in the shape the monitor pane takes.
 *
 * A module constant rather than a row: it is never written anywhere, and the
 * fields below exist only because `MonitorView` and `useServerMetrics` are
 * typed against `Server`. `demo: false` is what marks it as a real target, and
 * `id` is what the metrics hook matches to send the local marker.
 */
/**
 * What to call the machine this window is running on.
 *
 * `navigator.userAgent` rather than `navigator.platform`, which is deprecated
 * and frozen in several browsers. Electron's renderer is Chromium, so the
 * strings here are the ones it actually produces; anything unrecognised falls
 * through to a name rather than to a guess about which OS it is.
 */
function localPlatformName(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/Windows/i.test(ua)) return 'windows'
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macos'
  if (/Linux|X11/i.test(ua)) return 'linux'
  return 'this machine'
}

const localHost = {
  id: LOCAL_ID,
  workspaceId: '',
  folderId: null,
  name: LOCAL_NAME,
  host: 'localhost',
  port: 0,
  username: '',
  auth: 'key',
  status: 'online',
  tags: [],
  favorite: false,
  // THE PLATFORM THIS IS ACTUALLY RUNNING ON.
  //
  // Hardcoded 'linux' until now, which was right by accident on one of the
  // three platforms and a flat lie on the other two: the Monitor tab of a local
  // shell on Windows 11 said "OS: linux" directly above a kernel line reading
  // "Microsoft Windows 11 Pro". Read from the renderer's own navigator rather
  // than asked over IPC, because this object is a module-level constant and a
  // promise cannot be one.
  os: localPlatformName(),
  route: [],
  vpnProfileId: null,
  demo: false
} as unknown as Server

// The terminal half of a tab: its panes, or — for a tab that somehow has none —
// the single-pane rendering this file had before panes existed.
//
// The fallback is unreachable through the store, which mints `panes[tab.id]` in
// every action that creates a tab. It exists so that a tab written straight into
// state (a test, or a future session-restore path) still shows a working
// terminal instead of a blank rectangle; it just cannot be split, and its
// session is keyed by the tab id rather than a pane id.
function Terminals({ tab, tp }: { tab: Tab; tp: TabPanes | undefined }): React.JSX.Element {
  const t = useT()
  const servers = useApp((s) => s.servers)
  const localShells = useApp((s) => s.localShells)
  const setServerStatus = useApp((s) => s.setServerStatus)

  if (tp) return <PaneGrid tabId={tab.id} tp={tp} />

  if (tab.kind === 'local') {
    const shell = localShells.find((sh) => sh.id === tab.shellId)
    if (!shell) {
      return (
        <EmptyState
          icon={<TerminalIcon size={26} />}
          title={t('panel.pane.unavailableTitle')}
          message={t('panel.pane.shellGone')}
        />
      )
    }
    return <TerminalView transport={localTransport(shell, tab.cwd)} tabId={tab.id} />
  }
  // An RDP tab never reaches here — TabPane returns RdpView before rendering
  // any terminal — but the narrowing has to say so, because everything below
  // reads fields that only an SSH tab has.
  if (tab.kind === 'rdp') {
    return (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.unavailableTitle')}
        message={t('panel.pane.rdpNoTerminal')}
      />
    )
  }
  const server = servers.find((sv) => sv.id === tab.serverId)
  if (!server) {
    return (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.unavailableTitle')}
        message={t('panel.pane.serverGone')}
      />
    )
  }
  // A demo server has no transport: TerminalView falls through to the
  // simulated shell, which is what `server` is still passed for.
  const transport =
    server.demo === false
      ? tab.containerRef
        ? containerTransport(server, tab.containerRef, setServerStatus, tab.containerSudo === true)
        : sshTransport(server, setServerStatus)
      : undefined
  return <TerminalView transport={transport} server={server} tabId={tab.id} />
}

// Two different empty states wearing one set of words.
//
// It used to say, always: "No open sessions. Select a server from the sidebar
// to open a terminal, or add your first connection to get started." On a fresh
// install the sidebar it points at reads `CONNECTIONS 0`, so the first half of
// the sentence describes an action the reader cannot take — and the headline
// names a session problem when the actual state is "there are no servers".
//
// The other half of the defect is what it did NOT offer. This audience
// overwhelmingly already has a ~/.ssh/config; the tour promotes importing it and
// the command palette advertises it as "Bulk-import servers you already have,
// ProxyJump included". Here it appeared only as an unlabelled download arrow in
// the sidebar header, so the fastest path in was the one nobody could see.
//
// The config is probed rather than assumed. `sshConfig.read()` already
// separates "no such file" from "could not read it", and Import is only made
// the primary action when a file was actually found — promoting it on a machine
// with no config would send a first-run user to a dialog that can only tell
// them there is nothing there.
function NoTabs(): React.JSX.Element {
  const t = useT()
  const setModal = useApp((s) => s.setModal)
  const servers = useWorkspaceServers()
  // null while the probe is outstanding: not "no config", which would make the
  // buttons jump once the answer arrives.
  const [config, setConfig] = useState<{ found: boolean; count: number } | null>(null)

  useEffect(() => {
    let live = true
    void window.pmfOps?.sshConfig?.read().then((r) => {
      if (!live) return
      setConfig(r?.ok ? { found: true, count: r.hosts?.length ?? 0 } : { found: false, count: 0 })
    })
    return () => {
      live = false
    }
  }, [])

  // Servers exist, so the original sentence is finally true.
  if (servers.length > 0) {
    return (
      <EmptyState
        icon={<ServerIcon size={26} />}
        title={t('panel.noTabs.noSessionsTitle')}
        message={t('panel.noTabs.noSessionsMessage')}
      />
    )
  }

  const importFirst = config?.found === true
  return (
    <EmptyState
      icon={<ServerIcon size={26} />}
      title={t('panel.noTabs.noServersTitle')}
      message={
        importFirst
          ? t('panel.noTabs.foundHosts', { count: config.count })
          : t('panel.noTabs.noServersMessage')
      }
      action={
        <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
          <button
            className={clsx('btn', importFirst && 'primary')}
            onClick={() => setModal('import-ssh')}
          >
            <Download size={15} /> {t('panel.noTabs.import')}
          </button>
          <button
            className={clsx('btn', !importFirst && 'primary')}
            onClick={() => setModal('add-server')}
          >
            <Plus size={15} /> {t('panel.noTabs.addServer')}
          </button>
        </div>
      }
    />
  )
}

/**
 * What KIND of thing a tab is talking to.
 *
 * With shells on this machine, servers and desktops sharing one strip, the
 * title stops being enough to tell them apart — "web" could be any of them —
 * and the panel is the only other place that says which. A glyph in the tab
 * answers it without switching to find out.
 */
function TabKindIcon({ tab }: { tab: Tab }): React.JSX.Element {
  const size = 13
  if (tab.kind === 'rdp') return <MonitorIcon size={size} className="tab-kind" />
  if (tab.kind === 'local') return <HardDrive size={size} className="tab-kind" />
  // A shell inside a container is still an SSH tab, but it is not a shell on
  // the host and the strip is the only place that difference is visible.
  if (tab.containerRef) return <Box size={size} className="tab-kind" />
  return <TerminalIcon size={size} className="tab-kind" />
}

export function WorkspacePanel(): React.JSX.Element {
  const tr = useT()
  // Tabs shown in the bar: this workspace only.
  const tabs = useWorkspaceTabs()
  // Every tab in every workspace stays mounted, so switching workspace does
  // not tear down a session and kill whatever command is running in it.
  const allTabs = useApp((s) => s.tabs)
  const activeTabId = useApp((s) => s.activeTabId)
  const setActiveTab = useApp((s) => s.setActiveTab)
  const closeTab = useApp((s) => s.closeTab)
  const moveTab = useApp((s) => s.moveTab)
  const requestTerminalFind = useApp((s) => s.requestTerminalFind)
  const setTabView = useApp((s) => s.setTabView)
  const poppedTabId = usePopout((s) => s.tabId)
  const aiOpen = useAiCommand((s) => s.open)
  const agentAt = useAgentActivity((s) => s.byTab)
  const toggleAi = useAiCommand((s) => s.toggle)
  const popWin = usePopout((s) => s.win)
  const popFrame = usePopout((s) => s.frameName)
  const popOut = usePopout((s) => s.popOut)
  const popIn = usePopout((s) => s.popIn)
  // A closed tab cannot stay popped out.
  useEffect(() => {
    if (poppedTabId && !allTabs.some((t) => t.id === poppedTabId)) popIn()
  }, [poppedTabId, allTabs, popIn])
  const canPopOut = (tabId: string): boolean => {
    const tab = tabs.find((t) => t.id === tabId)
    if (!tab || tab.kind === 'rdp') return false
    if (tab.kind === 'ssh') return servers.find((sv) => sv.id === tab.serverId)?.sftpOnly !== true
    return true
  }
  const popOutTab = (tabId: string): void => {
    setTabView(tabId, 'terminal')
    popOut(tabId)
  }
  const setModal = useApp((s) => s.setModal)
  const newSession = useApp((s) => s.newSession)
  const openLocalById = useApp((s) => s.openLocalById)
  const duplicateTab = useApp((s) => s.duplicateTab)
  const renameTab = useApp((s) => s.renameTab)
  const closeOtherTabs = useApp((s) => s.closeOtherTabs)
  const closeTabsToLeft = useApp((s) => s.closeTabsToLeft)
  const closeTabsToRight = useApp((s) => s.closeTabsToRight)
  const closeAllTabs = useApp((s) => s.closeAllTabs)
  const servers = useApp((s) => s.servers)
  const active = tabs.find((t) => t.id === activeTabId) ?? null
  const panes = useApp((s) => s.panes)
  const toggleSplit = useApp((s) => s.toggleSplit)
  const splitPane = useApp((s) => s.splitPane)
  const setPaneLayout = useApp((s) => s.setPaneLayout)
  const detachPane = useApp((s) => s.detachPane)
  const drag = usePaneDrag((s) => s.drag)
  const startDrag = usePaneDrag((s) => s.start)
  const endDrag = usePaneDrag((s) => s.end)
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tabId: string } | null>(null)
  // Which tab the context menu asked to rename. The strip owns the editor.
  const [renaming, setRenaming] = useState<{ id: string; nonce: number } | null>(null)

  // The tab's own server, which decides what the tab can do (a files-only
  // account has no terminal), and the FOCUSED pane's, which is what the bar
  // describes: in a tab holding two servers they differ.
  const tabServer = active?.kind === 'ssh' ? servers.find((s) => s.id === active.serverId) : undefined
  const focus = useFocusTarget(active)
  const server = focus?.server && focus.kind !== 'rdp' ? focus.server : undefined
  const filesOnly = tabServer?.sftpOnly === true
  const keysFor = useShortcutLabel()
  const clipHistoryOn = useApp((s) => s.settings.clipboardHistory !== false)
  const [layoutMenu, setLayoutMenu] = useState<DOMRect | null>(null)
  const [addressMenu, setAddressMenu] = useState<{ x: number; y: number } | null>(null)
  // Null while the tab holds a single pane: `TabPanes.direction` always holds a
  // letter, but there is no split to highlight until there are two panes. This
  // is the replacement for reading `tabSplit[id]`, which is gone.
  const activeSplit = splitDirectionOf(panes, active?.id)
  const activePaneCount = active ? panes[active.id]?.panes.length ?? 1 : 1
  const atPaneCap = activePaneCount >= MAX_PANES
  // Two panes tiled are two panes side by side, and the buttons say so.
  const shownSplit = activeSplit === 'tiles' && activePaneCount < 3 ? 'v' : activeSplit

  // A drag whose source left the page mid-drag (a tab merged away under it)
  // never hears its own dragend. The first plain pointer move after a drag is
  // its end, whatever ended it.
  useEffect(() => {
    if (!drag) return
    const onMove = (e: PointerEvent): void => {
      if (e.buttons === 0) endDrag()
    }
    window.addEventListener('pointermove', onMove)
    return () => window.removeEventListener('pointermove', onMove)
  }, [drag, endDrag])

  // A pane dropped on the strip leaves its tab for one of its own, there.
  const paneOut =
    drag?.kind === 'pane' && (panes[drag.tabId]?.panes.length ?? 0) > 1
      ? (gap: number): void => {
          endDrag()
          detachPane(drag.tabId, drag.paneId, gap)
        }
      : null

  // Another session on the same connection, inside the tab rather than beside it.
  const canSplit = (tabId: string): boolean => {
    const tab = tabs.find((t) => t.id === tabId)
    if (!tab || tab.kind === 'rdp') return false
    if (tab.kind === 'ssh') {
      const srv = servers.find((sv) => sv.id === tab.serverId)
      if (!srv || srv.sftpOnly === true) return false
    }
    return (panes[tabId]?.panes.length ?? MAX_PANES) < MAX_PANES
  }
  const splitFromMenu = (tabId: string, dir: SplitDirection): void => {
    setActiveTab(tabId)
    setTabView(tabId, 'terminal')
    splitPane(tabId, dir)
  }
  // What the viewbar says the tab is talking to. An SSH tab names the account;
  // a local one names the shell it started, which is the only comparable fact
  // and the one the dead-session overlay shows too.
  const activeShellPath = focus?.kind === 'local' ? focus.shell?.path : undefined
  // A new session on whatever the current tab is: another shell on the same
  // server, another shell of the same kind on this machine, or — with no tab
  // at all — the only thing left to offer, which is adding a server.
  const addTab = (): void => {
    if (active?.kind === 'ssh') newSession(active.serverId)
    else if (active?.kind === 'local') openLocalById(active.shellId, active.cwd)
    else setModal('add-server')
  }

  /** Double-click past the last tab: a new terminal on the last tab's
   *  connection, or this computer's default shell when there is none. */
  const openAfterLast = (): void => {
    const last = tabs[tabs.length - 1]
    if (last?.kind === 'ssh') return newSession(last.serverId)
    if (last?.kind === 'local') return openLocalById(last.shellId, last.cwd)
    const st = useApp.getState()
    const shell = st.localShells.find((sh) => sh.isDefault) ?? st.localShells[0]
    if (shell) st.openLocal(shell)
  }

  // Copy what reaches a server: its address as the viewbar shows it, the
  // OpenSSH command for a plain terminal, and the bare host.
  const copyEntries = (srv: Server): MenuEntry[] => {
    const address = serverAddress(srv)
    const command = sshCommandFor(srv)
    const copied = tr('panel.copy.copied')
    return [
      {
        label: tr('panel.copy.address'),
        icon: <AtSign size={14} />,
        detail: address,
        onClick: () => copyText(address, { notify: copied, origin: srv.name })
      },
      {
        label: tr('panel.copy.sshCommand'),
        icon: <TerminalIcon size={14} />,
        detail: command ?? tr('panel.copy.noCommand'),
        disabled: !command,
        onClick: () => command && copyText(command, { notify: copied, origin: srv.name })
      },
      {
        label: tr('panel.copy.host'),
        icon: <Link2 size={14} />,
        detail: srv.host || undefined,
        disabled: !srv.host,
        onClick: () => copyText(srv.host, { notify: copied, origin: srv.name })
      }
    ]
  }

  const tabMenuEntries = (tabId: string): MenuEntry[] => {
    const idx = tabs.findIndex((t) => t.id === tabId)
    // The FOCUSED pane's server: in a tab holding two, that is the one the
    // person is looking at.
    const focused = currentFocusTarget(tabId)
    const copySrv = focused?.server
    return [
      ...(copySrv ? [...copyEntries(copySrv), { separator: true, label: '' }] : []),
      {
        label: tr('panel.tabMenu.rename'),
        icon: <Pencil size={14} />,
        // The strip owns the editor; this only asks for it. A nonce, because
        // asking twice for the same tab must be two events.
        onClick: () => setRenaming({ id: tabId, nonce: Date.now() })
      },
      { label: tr('panel.tabMenu.duplicate'), icon: <Copy size={14} />, onClick: () => duplicateTab(tabId) },
      poppedTabId === tabId
        ? { label: tr('panel.popout.putBack'), icon: <PanelTopClose size={14} />, onClick: popIn }
        : {
            label: tr('panel.popout.popOut'),
            icon: <PictureInPicture2 size={14} />,
            disabled: !canPopOut(tabId),
            onClick: () => popOutTab(tabId)
          },
      {
        label: tr('panel.tabMenu.splitVertical'),
        icon: <SplitSquareHorizontal size={14} />,
        disabled: !canSplit(tabId),
        onClick: () => splitFromMenu(tabId, 'v')
      },
      {
        label: tr('panel.tabMenu.splitHorizontal'),
        icon: <SplitSquareVertical size={14} />,
        disabled: !canSplit(tabId),
        onClick: () => splitFromMenu(tabId, 'h')
      },
      { separator: true, label: '' },
      { label: tr('common.close'), icon: <X size={14} />, onClick: () => closeTab(tabId) },
      {
        label: tr('panel.tabMenu.closeOthers'),
        icon: <X size={14} />,
        disabled: tabs.length < 2,
        onClick: () => closeOtherTabs(tabId)
      },
      {
        label: tr('panel.tabMenu.closeLeft'),
        icon: <ArrowLeftToLine size={14} />,
        disabled: idx <= 0,
        onClick: () => closeTabsToLeft(tabId)
      },
      {
        label: tr('panel.tabMenu.closeRight'),
        icon: <ArrowRightToLine size={14} />,
        disabled: idx === tabs.length - 1,
        onClick: () => closeTabsToRight(tabId)
      },
      { separator: true, label: '' },
      { label: tr('panel.tabMenu.closeAll'), icon: <X size={14} />, danger: true, onClick: () => closeAllTabs() }
    ]
  }

  return (
    <div className="main">
      <TabStrip
        label={tr('panel.tabs.sessionTabs')}
        items={tabs.map((t) => {
          const srv = t.kind === 'ssh' || t.kind === 'rdp' ? servers.find((s) => s.id === t.serverId) : undefined
          return {
            id: t.id,
            title: t.title,
            // The kind, at a glance. With local shells, servers and desktops
            // in one strip the name alone stops being enough: "web" could be
            // any of the three, and the icon is the only thing that says
            // which without reading the panel.
            icon: <TabKindIcon tab={t} />,
            status: srv ? <span className={clsx('status-dot', srv.status)} /> : undefined,
            // The full name plus what it is connected to, because the title
            // itself is ellipsised at 220px and a truncated hostname is the
            // one thing a user hovers a tab to find out.
            tooltip: srv ? tr('panel.tabs.tooltip', { title: t.title, server: srv.name }) : t.title,
            indicator: agentAt[t.id] ? (
              <span
                className="tab-agent"
                title={tr('panel.tabs.agentWorking', { agent: agentAt[t.id].agent })}
                aria-label={tr('panel.tabs.agentWorking', { agent: agentAt[t.id].agent })}
              >
                <Bot size={12} />
              </span>
            ) : undefined
          }
        })}
        activeId={activeTabId}
        onSelect={setActiveTab}
        onClose={closeTab}
        onReorder={moveTab}
        onDragStart={(id) => startDrag({ kind: 'tab', tabId: id })}
        onDragEnd={endDrag}
        onDragHover={setActiveTab}
        externalDrop={paneOut}
        onContextMenu={(tabId, x, y) => setTabMenu({ x, y, tabId })}
        onRename={renameTab}
        renameRequest={renaming ?? undefined}
        onEmptyDoubleClick={openAfterLast}
      >
        {/* A split button: the plus repeats whatever the current tab is, the
            caret opens the list of shells on this machine. */}
        <button className="tab-new" title={tr('panel.tabs.newSession')} onClick={addTab}>
          <Plus size={16} />
        </button>
        <LocalShellMenu />
      </TabStrip>

      {tabMenu && (
        <ContextMenu
          x={tabMenu.x}
          y={tabMenu.y}
          entries={tabMenuEntries(tabMenu.tabId)}
          onClose={() => setTabMenu(null)}
        />
      )}

      {/* The viewbar used to be gated on `active && server`, which left a local
          tab with no viewbar and therefore no split controls. The view segment
          is the only SSH-only half; the split controls belong to any terminal.
          An SSH tab whose server is gone still shows nothing, which is the
          case the old condition was actually covering. */}
      {active && (active.kind === 'local' || tabServer) && (
        <div className="viewbar">
          {/* Terminal and Monitor both run commands, which a files-only
              account cannot do. Offering them and letting them fail is the
              behaviour this flag exists to remove. */}
          <div className="segment">
            {VIEWS.filter((v) => (filesOnly ? v.id === 'files' || v.id === 'clipboard' : true))
              .filter((v) => v.id !== 'clipboard' || clipHistoryOn)
              .map((v) => (
                <button
                  key={v.id}
                  className={clsx('seg-btn', active.view === v.id && 'active')}
                  title={v.command ? withKeys(tr(v.labelKey), keysFor(v.command)) : undefined}
                  onClick={() => setTabView(active.id, v.id)}
                >
                  {v.icon} {tr(v.labelKey)}
                </button>
              ))}
          </div>
          <span className="spacer" />
          {/* What the FOCUSED pane is talking to: with two servers in one tab,
              the tab's own server is only half the answer. A click copies it;
              the right button offers the SSH command and the bare host. */}
          {server ? (
            <button
              className="server-meta mono"
              title={tr('panel.toolbar.addressTitle')}
              onClick={() => copyText(serverAddress(server), { notify: tr('panel.toolbar.addressCopied'), origin: server.name })}
              onContextMenu={(e) => {
                e.preventDefault()
                setAddressMenu({ x: e.clientX, y: e.clientY })
              }}
            >
              {serverAddress(server)}
            </button>
          ) : (
            <div className="server-meta mono">{activeShellPath ?? ''}</div>
          )}
          <div className="viewbar-tools">
            {active.view === 'terminal' && (
              <>
                {/* Sends the request to the ACTIVE pane, since a split tab has
                    more than one terminal and the toolbar sits above all of them. */}
                <button
                  className="icon-btn"
                  title={withKeys(tr('panel.toolbar.find'), keysFor('term-find'))}
                  aria-label={tr('panel.toolbar.find')}
                  onClick={() => requestTerminalFind(panes[active.id]?.activePaneId ?? active.id)}
                >
                  <Search size={15} />
                </button>
                <button
                  className={clsx('icon-btn', aiOpen && 'active')}
                  title={withKeys(tr('terminal.aiCommand.buttonTitle'), keysFor('term-ai-command'))}
                  aria-label={tr('terminal.aiCommand.label')}
                  onClick={() => {
                    if (active.view !== 'terminal') setTabView(active.id, 'terminal')
                    toggleAi()
                  }}
                >
                  <Sparkles size={15} />
                </button>
                {/* Split, tiles and another pane, under one button: five icons
                    for one idea (how this tab is laid out) was most of the bar. */}
                <button
                  className={clsx('icon-btn viewbar-menu-btn', activeSplit && 'active')}
                  title={tr('panel.toolbar.layout')}
                  aria-label={tr('panel.toolbar.layout')}
                  aria-haspopup="menu"
                  onClick={(e) => setLayoutMenu(e.currentTarget.getBoundingClientRect())}
                >
                  {shownSplit === 'h' ? (
                    <SplitSquareVertical size={15} />
                  ) : shownSplit === 'tiles' ? (
                    <LayoutGrid size={15} />
                  ) : (
                    <SplitSquareHorizontal size={15} />
                  )}
                  <ChevronDown size={11} aria-hidden />
                </button>
                <button
                  className={clsx('icon-btn', poppedTabId === active.id && 'active')}
                  title={
                    poppedTabId === active.id
                      ? tr('panel.popout.putBack')
                      : withKeys(tr('panel.popout.popOutTitle'), keysFor('pop-out-terminal'))
                  }
                  aria-label={poppedTabId === active.id ? tr('panel.popout.putBack') : tr('panel.popout.popOut')}
                  disabled={!canPopOut(active.id)}
                  onClick={() => (poppedTabId === active.id ? popIn() : popOutTab(active.id))}
                >
                  <PictureInPicture2 size={15} />
                </button>
              </>
            )}
            {/* Folder shares ride the session, so their state belongs where the
                session is, whichever view the tab is on. A files-only account
                cannot run sshfs, so it gets no indicator. */}
            {server && server.sftpOnly !== true && !server.rdpOnly && <FolderSharesIndicator server={server} />}
          </div>
        </div>
      )}

      {layoutMenu && active && (
        <ContextMenu
          x={layoutMenu.left}
          y={layoutMenu.bottom}
          anchor={layoutMenu}
          ariaLabel={tr('panel.toolbar.layout')}
          onClose={() => setLayoutMenu(null)}
          entries={[
            {
              label: tr('panel.toolbar.splitVertical'),
              icon: <SplitSquareHorizontal size={14} />,
              checked: shownSplit === 'v',
              shortcut: keysFor('split-v'),
              detail: shownSplit === 'v' ? tr('panel.toolbar.unsplitDetail') : undefined,
              onClick: () => toggleSplit(active.id, 'v')
            },
            {
              label: tr('panel.toolbar.splitHorizontal'),
              icon: <SplitSquareVertical size={14} />,
              checked: shownSplit === 'h',
              shortcut: keysFor('split-h'),
              detail: shownSplit === 'h' ? tr('panel.toolbar.unsplitDetail') : undefined,
              onClick: () => toggleSplit(active.id, 'h')
            },
            {
              label: tr('panel.toolbar.tiles'),
              icon: <LayoutGrid size={14} />,
              checked: shownSplit === 'tiles',
              disabled: activePaneCount < 3,
              detail: activePaneCount < 3 ? tr('panel.toolbar.tilesDetail') : undefined,
              onClick: () => setPaneLayout(active.id, 'tiles')
            },
            { separator: true, label: '' },
            {
              // Panes three and four are reachable only from here, and the cap
              // is shown as a disabled entry rather than enforced silently.
              label: atPaneCap ? tr('panel.toolbar.paneCap', { max: MAX_PANES }) : tr('panel.toolbar.addPane'),
              icon: <Columns3 size={14} />,
              disabled: atPaneCap,
              onClick: () => splitPane(active.id, activeSplit ?? 'v')
            }
          ]}
        />
      )}

      {addressMenu && server && (
        <ContextMenu
          x={addressMenu.x}
          y={addressMenu.y}
          onClose={() => setAddressMenu(null)}
          entries={copyEntries(server)}
        />
      )}

      <div className="panel-body">
        {/* Rendered inline rather than as an early return: returning early
            would unmount every pane, killing sessions in other workspaces. */}
        {tabs.length === 0 && <NoTabs />}
        {allTabs.map((t) => (
          <div
            key={t.id}
            className="tab-pane"
            style={{ display: t.id === activeTabId ? 'flex' : 'none' }}
          >
            <TabPane
              tab={t}
              // A local tab has no server and must never be handed one. An RDP
              // tab has the same server an SSH tab does — it is the same saved
              // machine — so it is looked up the same way; what differs is the
              // session, not the target.
              server={
                t.kind === 'local' ? undefined : servers.find((s) => s.id === t.serverId)
              }
              tp={panes[t.id]}
              active={t.id === activeTabId}
            />
          </div>
        ))}
        {poppedTabId && poppedTabId === activeTabId && (
          <div className="popout-placeholder">
          <EmptyState
            icon={<PictureInPicture2 size={26} />}
            title={tr('panel.popout.outTitle')}
            message={tr('panel.popout.outBody')}
            action={
              <button className="btn primary" onClick={popIn}>
                {tr('panel.popout.putBack')}
              </button>
            }
          />
          </div>
        )}
        {popWin && <PopoutBar win={popWin} frameName={popFrame} popIn={popIn} />}
        {popWin && <PopoutStrip win={popWin} />}
        {active && active.view === 'terminal' && poppedTabId !== active.id && (
          <AiCommandBar tab={active} />
        )}
        {/* Every terminal, rendered once whichever tab holds it. See PaneLayer. */}
        <PaneLayer />
        {active && <SnapOverlay targetTabId={active.id} />}
      </div>
    </div>
  )
}
