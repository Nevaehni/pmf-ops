import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Star,
  Terminal as TerminalIcon,
  Activity,
  FolderTree,
  Copy,
  Pencil,
  Trash2,
  Route,
  Server as ServerIcon,
  Monitor,
  Plug,
  Plus,
  Cloud,
  Unplug,
  ChevronsDownUp,
  ChevronsUpDown,
  Settings2,
  Eye,
  EyeOff,
  FolderInput,
  X
} from 'lucide-react'
import { useApp, useViewFolders, useViewIds, useViewServers } from '../../store/app'
import { colorVar } from '../layout/WorkspaceSwitcher'
import type { SidebarSection } from '../../store/app'
import { openSettings } from '../../store/nav'
import { useFleet } from '../../store/fleet'
import { disambiguateServerNames } from '../../../../shared/serverNames'
import { rdpSecretId } from '../../../../shared/rdp'
import { clsx } from '../../lib/format'
import { distroIcon } from '../../lib/distroIcon'
import { cloudTargetSubtitle } from '../../../../shared/cloud'
import { toast } from '../../store/toast'
import { confirmHeldRecord, heldSentence, useAddyUi } from '../../store/addy'
import { ContextMenu, MenuEntry } from './ContextMenu'
import { Modal } from '../common/Modal'
import { MoveToFolderDialog, SelectionBar } from '../common/MoveToFolderDialog'
import type { Folder as FolderRecord, Server, ServerStatus } from '../../types'
import { useT } from '../../lib/i18n'
import { setCountDragImage, useMultiSelect } from '../../lib/multiSelect'
import { confirmAction } from '../../store/confirm'
import type { MessageKey } from '../../../../shared/i18n'

/**
 * What each status dot says, for anyone who cannot tell its colour — the dot's
 * shape carries the same distinction (see `.status-dot` in global.css).
 */
const STATUS_LABEL: Record<ServerStatus, MessageKey> = {
  online: 'connections.tree.status.online',
  idle: 'connections.tree.status.idle',
  offline: 'connections.tree.status.offline',
  connecting: 'connections.tree.status.connecting'
}

function StatusDot({ status }: { status: ServerStatus }): React.JSX.Element {
  const t = useT()
  const label = t(STATUS_LABEL[status])
  return <span className={clsx('status-dot', status)} role="img" aria-label={label} title={label} />
}

/**
 * The tag an import puts on every server it adds. It stays on the server, so
 * a search for it still finds them, but it is not drawn on the row: after an
 * import of forty hosts it was the same chip forty times, and it pushed the
 * tags people chose themselves out of the room.
 */
const IMPORT_TAG = 'imported'

/** How many tags a row shows before it says "+N". The row is 28px tall and
 *  the name is the thing being scanned for, so the chips stay a hint. */
const ROW_TAGS = 2

/**
 * A row's tag chips: as many as fit whole, the rest counted in "+N".
 *
 * Chips used to shrink, so inside a folder, where the indent takes the last of
 * the room, "prod", "contabo", "+1" became "pr…", "cont…", "+…" — tags you
 * could no longer read, where "+3" says the same thing honestly. Now a chip
 * never shrinks (see `.tree-row .chip`): the name gives way down to its 6ch,
 * and past that the row overflows, which is measurable where a chip's own
 * sub-pixel ellipsis is not. So: start from ROW_TAGS, and drop one into the
 * count while the row overflows.
 *
 * A component, unlike the row's render functions below, because it holds
 * state; and at module level, so it is one type and never remounts.
 * `display: contents` keeps the chips flex items of the row itself.
 */
function RowTags({ tags }: { tags: string[] }): React.JSX.Element | null {
  const [shown, setShown] = useState(ROW_TAGS)
  const ref = useRef<HTMLSpanElement>(null)
  const tagsKey = tags.join('\n')
  // More room, or different tags, could fit more: start over from the top.
  useLayoutEffect(() => setShown(ROW_TAGS), [tagsKey])
  useEffect(() => {
    const row = ref.current?.parentElement
    if (!row || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setShown(ROW_TAGS))
    ro.observe(row)
    return () => ro.disconnect()
  }, [])
  // Before paint, so a cut chip is never drawn.
  useLayoutEffect(() => {
    const row = ref.current?.parentElement
    if (shown > 0 && row && row.scrollWidth > row.clientWidth) setShown(shown - 1)
  })
  if (tags.length === 0) return null
  const visible = Math.min(shown, tags.length)
  return (
    <span ref={ref} style={{ display: 'contents' }}>
      {tags.slice(0, visible).map((tag, i) => (
        // By position: a tag list saved before normalisation can repeat one.
        <span key={i} className="chip" title={tag} aria-hidden="true">
          {tag}
        </span>
      ))}
      {tags.length > visible && (
        <span className="chip more" title={tags.slice(visible).join(', ')} aria-hidden="true">
          +{tags.length - visible}
        </span>
      )}
    </span>
  )
}

interface Ctx {
  x: number
  y: number
  server: Server
  /** The menu for the whole selection, not the one row. */
  bulk?: boolean
}

type DropPosition = 'before' | 'after' | 'inside'
type RowDragEvent = React.DragEvent<HTMLDivElement>
const CONNECTION_DRAG_TYPE = 'application/x-pmf-ops-connection'

/**
 * What makes a section header fold: a button that says whether it is open.
 *
 * Spread onto the header itself where it holds nothing else, and onto a span
 * inside it where it also holds a button of its own (Connections has New
 * folder), because a button inside a button is not something assistive tech
 * can make sense of.
 */
function foldProps(
  open: boolean,
  toggle: () => void
): React.HTMLAttributes<HTMLElement> & { role: 'button'; tabIndex: number } {
  return {
    role: 'button',
    tabIndex: 0,
    'aria-expanded': open,
    onClick: toggle,
    onKeyDown: (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      toggle()
    }
  }
}

const NO_SECTIONS: SidebarSection[] = []

/** What each section is called in its own header. */
const SECTION_NAME: Record<SidebarSection, MessageKey> = {
  thisMachine: 'connections.tree.thisMachine',
  favorites: 'connections.tree.favorites',
  connections: 'layout.activity.connections',
  recent: 'connections.tree.recent'
}

/** Whether Settings has this sidebar section switched on. Absent shows it. */
function useSectionShown(section: SidebarSection): boolean {
  return useApp((s) => !(s.settings.hiddenSidebarSections ?? []).includes(section))
}

/**
 * The shells on this machine, at the top of the connection list.
 *
 * A local terminal could already be opened three ways — the tab bar's caret
 * menu, the palette, and Ctrl+Shift+T — and a user looking at a list of things
 * to connect to found none of them, because the list was the one place that
 * never mentioned this machine.
 *
 * This is a SECOND mount-time caller of `refreshLocalShells`, which the shell
 * menu's header used to claim sole ownership of. That is fine and deliberate:
 * the call is idempotent and answered from main's cache unless `refresh` is
 * passed, and two independent surfaces both needing the list is a better reason
 * to call it twice than to make one of them depend on the other being mounted.
 * The sidebar is mounted earlier and more often than the tab bar, so in practice
 * this is now what populates the list the palette and the hotkey read.
 */
function LocalMachineSection({
  query,
  onSectionMenu
}: {
  query: string
  onSectionMenu: (e: React.MouseEvent) => void
}): React.JSX.Element | null {
  const t = useT()
  const shells = useApp((s) => s.localShells)
  const refreshLocalShells = useApp((s) => s.refreshLocalShells)
  // Focus-or-open, not always-open: a server row in this same tree focuses the
  // tab it already has, and a shell row naming one thing had no business
  // meaning something else. `openLocal` is still what "New local shell" calls.
  const openShell = useApp((s) => s.focusOrOpenLocal)
  // Absence means enabled, matching main's own copy in services/localGate.ts.
  const enabled = useApp((s) => s.settings.localTerminalEnabled !== false)
  const collapsed = useApp((s) => s.settings.localMachineCollapsed === true)
  const setSettings = useApp((s) => s.setSettings)
  const toggle = (): void => setSettings({ localMachineCollapsed: !collapsed })
  const shown = useSectionShown('thisMachine')

  useEffect(() => {
    if (!enabled) return
    // refreshLocalShells swallows a missing bridge and resolves to an empty
    // list, which renders as nothing rather than as an error.
    void refreshLocalShells()
  }, [enabled, refreshLocalShells])

  const q = query.trim().toLowerCase()
  // The default shell first, then discovery order — chosen with `isDefault`
  // rather than by matching the id, which is an opaque path digest.
  const ordered = [...shells]
    .sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault))
    .filter((sh) => !q || sh.label.toLowerCase().includes(q))

  // Nothing to show is not an error state here: the section simply is not a
  // section. The shell menu already owns the "no shells found" message.
  if (!shown || !enabled || ordered.length === 0) return null

  return (
    <div className="tree-section">
      <div className="tree-section-label toggle" {...foldProps(!collapsed, toggle)} onContextMenu={onSectionMenu}>
        <ChevronRight size={11} className={clsx('chev', !collapsed && 'open')} />
        <Monitor size={11} /> {t('connections.tree.thisMachine')}
      </div>
      {!collapsed && ordered.map((sh) => (
        // role/tabIndex/onKeyDown because `.tree-row` is a div with an onClick
        // and nothing else. Buttons rather than rows of the tree below: these
        // are a flat list of actions with no folders to walk.
        <div
          key={sh.id}
          className="tree-row"
          role="button"
          tabIndex={0}
          title={sh.path}
          onClick={() => openShell(sh)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            openShell(sh)
          }}
        >
          <TerminalIcon size={12} />
          <span className="label">{sh.label}</span>
        </div>
      ))}
    </div>
  )
}

export function ConnectionTree(): React.JSX.Element {
  const t = useT()
  // Every workspace on screen: the active one, plus any shown with it. With
  // more than one, the Connections tree groups by workspace.
  const folders = useViewFolders()
  const servers = useViewServers()
  const viewIds = useViewIds()
  const workspaces = useApp((s) => s.workspaces)
  const activeWsId = useApp((s) => s.activeId())
  const setWorkspace = useApp((s) => s.setWorkspace)
  const multi = viewIds.length > 1
  /** Acting on a row of another workspace makes that workspace the active
   *  one (the view stays), so tabs and dialogs open where the row lives. */
  const enter = (workspaceId: string): void => {
    if (workspaceId !== useApp.getState().activeId()) setWorkspace(workspaceId)
  }
  // Two servers with the same name render identically here and everywhere the
  // sidebar sends you. The suffix is added ONLY where a name actually collides,
  // so an estate of unique names is untouched — see shared/serverNames.ts.
  const labels = useMemo(() => disambiguateServerNames(servers), [servers])
  const openServer = useApp((s) => s.openServer)
  const newSession = useApp((s) => s.newSession)
  const openRdp = useApp((s) => s.openRdp)
  const disconnectServer = useApp((s) => s.disconnectServer)
  const toggleFavorite = useApp((s) => s.toggleFavorite)
  const toggleFolderFavorite = useApp((s) => s.toggleFolderFavorite)
  // Favorite folders open and close on their own in Favorites, apart from the
  // same folder in Connections.
  const [favFolderOpen, setFavFolderOpen] = useState<Set<string>>(() => new Set())
  const openRouteEditor = useApp((s) => s.openRouteEditor)
  const openServerEditor = useApp((s) => s.openServerEditor)
  const addServer = useApp((s) => s.addServer)
  const deleteServer = useApp((s) => s.deleteServer)
  const addFolder = useApp((s) => s.addFolder)
  const renameFolder = useApp((s) => s.renameFolder)
  const deleteFolder = useApp((s) => s.deleteFolder)
  const moveServerToFolder = useApp((s) => s.moveServerToFolder)
  const moveServerBeside = useApp((s) => s.moveServerBeside)
  const openAddServer = useApp((s) => s.openAddServer)
  // Kept in settings, so a folded Recent stays folded across restarts.
  const recentCollapsed = useApp((s) => s.settings.recentCollapsed === true)
  const setSettings = useApp((s) => s.setSettings)
  const toggleRecent = (): void => setSettings({ recentCollapsed: !recentCollapsed })
  // Favorites and Connections fold the same way, and so do folders now: they
  // used to be the tree's own state, so every restart and every trip to another
  // activity opened every folder again.
  const favoritesCollapsed = useApp((s) => s.settings.favoritesCollapsed === true)
  const connectionsCollapsed = useApp((s) => s.settings.connectionsCollapsed === true)
  const toggleFavorites = (): void => setSettings({ favoritesCollapsed: !favoritesCollapsed })
  const toggleConnections = (): void => setSettings({ connectionsCollapsed: !connectionsCollapsed })
  const collapsedFolders = useApp((s) => s.settings.collapsedFolders)
  const collapsed = useMemo(() => new Set(collapsedFolders ?? []), [collapsedFolders])
  const writeCollapsed = (next: Set<string>): void => {
    // Pruned to folders that still exist, so deleted ones do not pile up.
    const st = useApp.getState()
    const known = new Set([...st.folders.map((f) => f.id), ...st.workspaces.map((w) => `ws:${w.id}`)])
    setSettings({ collapsedFolders: [...next].filter((id) => known.has(id)) })
  }
  const setFolderCollapsed = (id: string, fold: boolean): void => {
    const next = new Set(collapsed)
    if (fold) next.add(id)
    else next.delete(id)
    writeCollapsed(next)
  }
  const showFavorites = useSectionShown('favorites')
  const showConnections = useSectionShown('connections')
  const showRecent = useSectionShown('recent')
  const showMachine = useSectionShown('thisMachine')
  const activeTab = useApp((s) => s.activeTab())
  // The distribution each host reported, from the hourly facts sweep. Absent
  // until that has run, and then the row simply has no icon.
  const fleetFacts = useFleet((s) => s.facts)
  // Servers another device changed, held here until confirmed. See store/addy.
  const held = useAddyUi((s) => s.held)

  const [query, setQuery] = useState('')
  const [ctx, setCtx] = useState<Ctx | null>(null)
  const [sectionCtx, setSectionCtx] = useState<{ x: number; y: number; section?: SidebarSection } | null>(null)
  // Hidden from a section's own right-click menu, shown again from the same
  // menu on any other section, or from the hint at the top of the sidebar.
  // The same setting the Sidebar page of Settings switches.
  const hiddenSections = useApp((s) => s.settings.hiddenSidebarSections) ?? NO_SECTIONS
  const [hiddenMenu, setHiddenMenu] = useState<DOMRect | null>(null)
  const setSectionHidden = (section: SidebarSection, hide: boolean): void =>
    setSettings({
      hiddenSidebarSections: hide
        ? [...new Set([...hiddenSections, section])]
        : hiddenSections.filter((h) => h !== section)
    })
  const sectionMenu =
    (section: SidebarSection) =>
    (e: React.MouseEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      setSectionCtx({ x: e.clientX, y: e.clientY, section })
    }
  const showHiddenEntries = (): MenuEntry[] =>
    hiddenSections.map((h, i) => ({
      label: t('connections.tree.showSection', { name: t(SECTION_NAME[h]) }),
      icon: <Eye size={14} />,
      section: i === 0 ? t('connections.tree.hiddenSections') : undefined,
      onClick: () => setSectionHidden(h, false)
    }))
  const [folderCtx, setFolderCtx] = useState<{ x: number; y: number; id: string } | null>(null)
  /**
   * The server waiting to be deleted.
   *
   * Deleting one took a single click of a menu item and removed three things:
   * the server, its credential from the OS keychain, and the desktop password
   * stored under its own id. None of that comes back, and nothing anywhere said
   * so -- the only feedback was a toast reading "<name> deleted", after the
   * fact. Elsewhere in this app removing a container makes you type its name.
   */
  const [pendingDelete, setPendingDelete] = useState<Server | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  // The servers being dragged: the selection when the drag starts on a selected
  // row, otherwise just the row.
  const draggedServers = useRef<Server[]>([])
  const [dropHint, setDropHint] = useState<{ key: string; position: DropPosition } | null>(null)
  // Several servers at once, for the actions that make sense on many. Picked
  // into a folder from its own dialog when there are too many folders for a menu.
  const [movePicker, setMovePicker] = useState<Server[] | null>(null)

  const finishDrag = (): void => {
    draggedServers.current = []
    setDropHint(null)
  }

  const dropTarget = <Position extends DropPosition>(
    key: string,
    positionFor: (e: RowDragEvent) => Position,
    move: (servers: Server[], position: Position) => void,
    workspaceId: string,
    targetServerId?: string
  ): Pick<React.HTMLAttributes<HTMLDivElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'> => {
    const source = (e: RowDragEvent): Server[] | null => {
      const dragged = draggedServers.current
      return dragged.length > 0 &&
        !dragged.some((d) => d.id === targetServerId) &&
        // Moves stay inside a workspace: dropping across groups does nothing.
        dragged.every((d) => d.workspaceId === workspaceId) &&
        e.dataTransfer.types.includes(CONNECTION_DRAG_TYPE)
        ? dragged
        : null
    }
    return {
      onDragOver: (e) => {
        if (!source(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const position = positionFor(e)
        setDropHint((hint) => (hint?.key === key && hint.position === position ? hint : { key, position }))
      },
      onDragLeave: (e) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        setDropHint((hint) => (hint?.key === key ? null : hint))
      },
      onDrop: (e) => {
        const dragged = source(e)
        if (!dragged) return
        e.preventDefault()
        finishDrag()
        move(dragged, positionFor(e))
      }
    }
  }

  const folderDropTarget = (folder?: FolderRecord, rootOf: string = activeWsId): ReturnType<typeof dropTarget> =>
    dropTarget(
      folder ? `folder:${folder.id}` : multi ? `root:${rootOf}` : 'root',
      () => 'inside',
      (moving) => moveServersTo(moving, folder ?? null),
      folder?.workspaceId ?? rootOf
    )

  const moveServersTo = (moving: Server[], folder: FolderRecord | null): void => {
    for (const m of moving) moveServerToFolder(m.id, folder?.id ?? null)
    if (moving.length > 1)
      toast(
        folder
          ? t('connections.bulk.movedTo', { count: moving.length, name: folder.name })
          : t('connections.bulk.movedToTop', { count: moving.length })
      )
    else if (folder) toast(t('connections.tree.movedTo', { name: folder.name }))
  }

  /**
   * Keyboard operation, as a WAI-ARIA tree with a roving tabindex.
   *
   * Every row was a div with an onClick and nothing else, so none of this list
   * could be reached without a mouse. Now exactly one row is a tab stop — the
   * one last focused — and the arrow keys move between rows the way they do in
   * any file tree. Rows are found in the DOM rather than from a second copy of
   * the render order below: what is on screen, in the order it is on screen,
   * is the definition of "next", and a parallel list would drift from it.
   *
   * A key is `fav:`, `srv:` or `folder:` plus the id, because a favourite is
   * drawn twice — once in Favorites, once in its folder — and those are two
   * rows to move between.
   */
  const treeRef = useRef<HTMLDivElement>(null)
  const sel = useMultiSelect(treeRef)
  const { clear: clearSelection, set: setSelection, selected: selectedIds } = sel
  // A search starts a new selection: rows it hides must not stay selected
  // where a bulk delete would take them without them being on screen.
  useEffect(() => clearSelection(), [query, clearSelection])
  // Deleted or moved out of view by something else: dropped from the selection.
  useEffect(() => {
    const known = new Set(servers.map((x) => x.id))
    if ([...selectedIds].some((id) => !known.has(id))) setSelection([...selectedIds].filter((id) => known.has(id)))
  }, [servers, selectedIds, setSelection])
  const selectedServers = (): Server[] =>
    sel
      .ordered()
      .map((id) => servers.find((x) => x.id === id))
      .filter((x): x is Server => x !== undefined)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  // The rows as of the last pass, so a row that has gone can be replaced by
  // its neighbour rather than by the top of the list.
  const lastKeys = useRef<string[]>([])
  useEffect(() => {
    // The tab stop has to exist. First render, and a delete, move, collapse or
    // search that removed the focused row, all leave none.
    const items = [...(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])]
    const keys = items.map((el) => el.dataset.key ?? '')
    if (items.length > 0 && (focusKey === null || !keys.includes(focusKey))) {
      // The next row that still exists, else the nearest one above it.
      const prev = lastKeys.current
      const at = focusKey === null ? -1 : prev.indexOf(focusKey)
      const survivor =
        at < 0 ? undefined : [...prev.slice(at + 1), ...prev.slice(0, at).reverse()].find((k) => keys.includes(k))
      const target = items[survivor ? keys.indexOf(survivor) : 0]
      // A focused row that is removed takes DOM focus with it, to the page
      // body. If the tree held focus, it keeps it.
      const held = focusKey !== null && document.activeElement === document.body
      setFocusKey(target.dataset.key ?? null)
      if (held) target.focus()
    }
    lastKeys.current = keys
    // Everything that decides which rows exist.
  }, [focusKey, query, collapsed, recentCollapsed, favoritesCollapsed, connectionsCollapsed, servers, folders, viewIds])

  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const el = e.target as HTMLElement
    // A folder being renamed is an input inside its row, and its arrow keys
    // move a caret, not the tree.
    if (el.getAttribute('role') !== 'treeitem') return
    // Select every server row on screen, as in any list.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      sel.selectAll()
      return
    }
    // Ctrl/Cmd/Alt chords belong to the app's shortcuts, not to the tree.
    // Shift is left alone: Shift+F10 is the menu.
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'Escape' && sel.selected.size > 0) {
      e.preventDefault()
      sel.clear()
      return
    }
    if (e.key === 'Delete') {
      e.preventDefault()
      if (sel.selected.size > 1) void deleteMany(selectedServers())
      else {
        const one = servers.find((x) => x.id === el.dataset.selectId)
        if (one) setPendingDelete(one)
      }
      return
    }
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    const i = items.indexOf(el)
    const level = (it: HTMLElement | undefined): number => Number(it?.getAttribute('aria-level') ?? 0)
    const expanded = el.getAttribute('aria-expanded')
    const folderId = el.dataset.folder
    let next: HTMLElement | undefined
    if (e.key === 'ArrowDown') next = items[i + 1]
    else if (e.key === 'ArrowUp') next = items[i - 1]
    else if (e.key === 'Home') next = items[0]
    else if (e.key === 'End') next = items[items.length - 1]
    else if (e.key === 'ArrowRight') {
      if (expanded === 'false' && folderId) setFolderCollapsed(folderId, false)
      else if (expanded === 'true' && level(items[i + 1]) > level(el)) next = items[i + 1]
    } else if (e.key === 'ArrowLeft') {
      if (expanded === 'true' && folderId) setFolderCollapsed(folderId, true)
      else next = items.slice(0, i).reverse().find((it) => level(it) < level(el))
    } else if (e.key === 'Enter') {
      // Exactly what a click does, by being one: `detail` is 0, so a server
      // row opens rather than starting a second session.
      el.click()
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      // Through the row's own contextmenu handler, so the keyboard gets the
      // same menu a right-click does, anchored under the row.
      const r = el.getBoundingClientRect()
      el.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 16, clientY: r.bottom })
      )
    } else return
    e.preventDefault()
    next?.focus()
  }

  // Every folder in this workspace, folded or opened at once.
  const foldAll = (fold: boolean): void => {
    const mine = new Set(folders.map((f) => f.id))
    writeCollapsed(fold ? new Set([...collapsed, ...mine]) : new Set([...collapsed].filter((id) => !mine.has(id))))
  }
  const foldAllEntries: MenuEntry[] = [
    { label: t('connections.tree.collapseAll'), icon: <ChevronsDownUp size={14} />, onClick: () => foldAll(true) },
    { label: t('connections.tree.expandAll'), icon: <ChevronsUpDown size={14} />, onClick: () => foldAll(false) }
  ]

  const folderMenu = (id: string, name: string): MenuEntry[] =>
    inWorkspace(folders.find((f) => f.id === id)?.workspaceId, folderMenuEntries(id, name))

  /** A menu's actions, each first entering the workspace its row belongs to. */
  const inWorkspace = (workspaceId: string | undefined, list: MenuEntry[]): MenuEntry[] =>
    !workspaceId
      ? list
      : list.map((e) =>
          e.onClick
            ? {
                ...e,
                onClick: () => {
                  enter(workspaceId)
                  e.onClick!()
                }
              }
            : e
        )

  const folderMenuEntries = (id: string, name: string): MenuEntry[] => [
    { label: t('connections.tree.addHere'), icon: <Plus size={14} />, onClick: () => openAddServer(id) },
    {
      label: folders.find((f) => f.id === id)?.favorite ? t('connections.tree.removeFavorite') : t('connections.tree.addFavorite'),
      icon: <Star size={14} />,
      onClick: () => toggleFolderFavorite(id)
    },
    { label: t('connections.tree.rename'), icon: <Route size={14} />, onClick: () => setRenaming(id) },
    {
      label: t('connections.tree.newSubfolder'),
      icon: <FolderPlus size={14} />,
      onClick: () => addFolder(t('layout.sidebar.newFolderName'), id)
    },
    { separator: true, label: '' },
    ...foldAllEntries,
    { separator: true, label: '' },
    {
      label: t('connections.tree.deleteFolder', { name }),
      icon: <Trash2 size={14} />,
      danger: true,
      onClick: () =>
        void confirmAction({
          title: t('connections.tree.deleteFolderTitle', { name }),
          message: t('connections.tree.deleteFolderBody'),
          confirmLabel: t('common.delete')
        }).then((ok) => {
          if (ok) deleteFolder(id)
        })
    }
  ]

  // Called as a function, not rendered as <FolderLabel />: a component defined
  // inside this one is a new type on every render, so React remounted the
  // rename input — and threw away what was typed — whenever anything re-rendered.
  const folderLabel = (id: string, name: string): React.JSX.Element =>
    renaming === id ? (
      <input
        className="input"
        autoFocus
        style={{ height: 22, padding: '0 6px', flex: 1 }}
        defaultValue={name}
        onClick={(e) => e.stopPropagation()}
        // Not the row's menu: opening it takes focus, and the blur below would
        // commit a name that was still being typed.
        onContextMenu={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            renameFolder(id, (e.target as HTMLInputElement).value.trim() || name)
            setRenaming(null)
          }
          if (e.key === 'Escape') setRenaming(null)
        }}
        onBlur={(e) => {
          renameFolder(id, e.target.value.trim() || name)
          setRenaming(null)
        }}
      />
    ) : (
      <span className="label">{name}</span>
    )

  // The editor, opened with this folder already chosen. A pointer shortcut,
  // hidden from assistive tech: a tree may hold only rows, and the row's own
  // menu (right-click, Shift+F10) carries the same entry for the keyboard.
  const addHereButton = (id: string, workspaceId: string): React.JSX.Element => (
    <span
      className="icon-btn xs tree-add"
      aria-hidden="true"
      title={t('connections.tree.addHere')}
      onClick={(e) => {
        e.stopPropagation()
        enter(workspaceId)
        openAddServer(id)
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Plus size={12} />
    </span>
  )

  const q = query.trim().toLowerCase()
  const match = (s: Server): boolean =>
    !q || s.name.toLowerCase().includes(q) || s.host.includes(q) || s.tags.some((tag) => tag.includes(q))

  const favorites = servers.filter((s) => s.favorite && match(s))
  // A favorite folder lists every server under it, subfolders included.
  const serversUnder = (folderId: string): Server[] => {
    const ids = new Set([folderId])
    for (let grew = true; grew; ) {
      grew = false
      for (const f of folders) {
        if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
          ids.add(f.id)
          grew = true
        }
      }
    }
    return servers.filter((s) => s.folderId !== null && ids.has(s.folderId) && match(s))
  }
  const favoriteFolders = folders.filter((f) => f.favorite && (!q || serversUnder(f.id).length > 0))

  // A folder id names one workspace already; the root is per workspace.
  const serversIn = (folderId: string | null, workspaceId?: string): Server[] =>
    servers.filter(
      (s) => s.folderId === folderId && (!workspaceId || s.workspaceId === workspaceId) && match(s)
    )

  // While searching, a folder with nothing matching in it is not an answer:
  // "Production 0" and "Staging 0" were listed under every query. One being
  // renamed stays, or a new folder would vanish from under its own input.
  const shows = (folderId: string, count: number): boolean => !q || count > 0 || renaming === folderId
  const childFoldersOf = (id: string): FolderRecord[] =>
    folders.filter((cf) => cf.parentId === id && shows(cf.id, serversIn(cf.id).length))
  const rootFoldersOf = (workspaceId: string): FolderRecord[] =>
    folders.filter(
      (f) =>
        f.workspaceId === workspaceId &&
        f.parentId === null &&
        shows(f.id, serversIn(f.id).length + childFoldersOf(f.id).length)
    )

  // Servers actually opened, most recent first, and searched like the rest.
  const recentIds = useApp((s) => s.recentServerIds)
  const recent = recentIds
    .map((id) => servers.find((s) => s.id === id))
    .filter((s): s is Server => s !== undefined && match(s))
    .slice(0, 3)

  // Read when the menu is built, not subscribed to: the menu is a snapshot
  // taken at the right-click, and the tree has no other use for the tab list.
  const isConnected = (s: Server): boolean => {
    if (s.status !== 'offline') return true
    const { tabs, panes } = useApp.getState()
    return tabs.some(
      (tab) =>
        (tab.kind !== 'local' && tab.serverId === s.id) ||
        (panes[tab.id]?.panes ?? []).some((p) => p.target.kind !== 'local' && p.target.serverId === s.id)
    )
  }

  const entries = (s: Server): MenuEntry[] => inWorkspace(s.workspaceId, serverEntries(s))

  const serverEntries = (s: Server): MenuEntry[] => [
    { label: t('connections.tree.connect'), icon: <Plug size={14} />, onClick: () => openServer(s.id, 'terminal') },
    { label: t('connections.tree.newSession'), icon: <TerminalIcon size={14} />, onClick: () => newSession(s.id) },
    { label: t('connections.tree.openMonitor'), icon: <Activity size={14} />, onClick: () => openServer(s.id, 'monitor') },
    // Only for a server that has RDP settings. Listed rather than always shown
    // and disabled: on a fleet of Linux hosts a permanently greyed entry is
    // three quarters of this menu's dead weight.
    ...(s.rdp
      ? [
          {
            label: t('connections.tree.openRdp'),
            icon: <Monitor size={14} />,
            onClick: () => openRdp(s.id)
          }
        ]
      : []),
    // Only while there is something to hang up: a dot that is not offline, or
    // a tab or pane still open on the server. Closing the last tab used to
    // leave the dot green with no way to say "I am done with this one".
    ...(isConnected(s)
      ? [
          {
            label: t('connections.tree.disconnect'),
            icon: <Unplug size={14} />,
            onClick: () => {
              disconnectServer(s.id)
              toast(t('connections.tree.disconnected', { name: labels.get(s.id) ?? s.name }))
            }
          }
        ]
      : []),
    { separator: true, label: '' },
    { label: t('connections.tree.editServer'), icon: <Pencil size={14} />, onClick: () => openServerEditor(s.id) },
    { label: t('connections.tree.editRoute'), icon: <Route size={14} />, onClick: () => openRouteEditor(s.id) },
    {
      label: s.favorite ? t('connections.tree.removeFavorite') : t('connections.tree.addFavorite'),
      icon: <Star size={14} />,
      onClick: () => toggleFavorite(s.id)
    },
    {
      label: t('connections.tree.duplicate'),
      icon: <Copy size={14} />,
      onClick: () => {
        const copyName = t('connections.tree.copyName', { name: s.name })
        const id = addServer({ ...s, name: copyName })
        // A credential is held in the OS keychain under the server's own id,
        // so the copy starts without one. Saying so here beats an
        // authentication failure later that reads as the original having
        // broken. SSH-agent servers carry no stored credential either way.
        if (s.auth === 'agent') toast(t('connections.tree.copyAdded', { name: copyName }), 'ok')
        else
          toast(t('connections.tree.copyNoCredential', { name: copyName }), 'info', {
            label: t('connections.tree.addOne'),
            run: () => openServerEditor(id)
          })
      }
    },
    { separator: true, label: '' },
    {
      label: t('common.delete'),
      icon: <Trash2 size={14} />,
      danger: true,
      onClick: () => setPendingDelete(s)
    }
  ]

  /** Delete several servers, with their stored credentials, after one question. */
  const deleteMany = async (list: Server[]): Promise<void> => {
    if (list.length === 0) return
    const ok = await confirmAction({
      title: t('connections.bulk.deleteTitle', { count: list.length }),
      message: t('connections.tree.deleteBody'),
      items: list.map((x) => labels.get(x.id) ?? x.name),
      confirmLabel: t('connections.bulk.delete', { count: list.length })
    })
    if (!ok) return
    for (const x of list) {
      deleteServer(x.id)
      void window.pmfOps?.secrets.delete(x.id)
      void window.pmfOps?.secrets.delete(rdpSecretId(x.id))
    }
    sel.clear()
    toast(t('connections.bulk.deleted', { count: list.length }))
  }

  /**
   * The menu for a selection of several servers: only what means the same
   * thing for each of them. Editing a server or its route, a new session, the
   * monitor and RDP are about one machine and stay on the single-row menu.
   */
  const bulkEntries = (): MenuEntry[] => {
    const list = selectedServers()
    const connected = list.filter(isConnected)
    const allFavorite = list.every((x) => x.favorite)
    const workspaces = new Set(list.map((x) => x.workspaceId))
    return [
      {
        label: t('connections.bulk.connect', { count: list.length }),
        icon: <Plug size={14} />,
        section: t('connections.bulk.selected', { count: list.length }),
        onClick: () => {
          const go = (): void => {
            for (const x of list) {
              enter(x.workspaceId)
              openServer(x.id, 'terminal')
            }
          }
          // A tab each: past a handful that is worth a second look.
          if (list.length <= 8) go()
          else
            void confirmAction({
              title: t('connections.bulk.connectTitle', { count: list.length }),
              message: t('connections.bulk.connectBody'),
              confirmLabel: t('connections.bulk.connect', { count: list.length }),
              destructive: false
            }).then((ok) => ok && go())
        }
      },
      {
        label: t('connections.bulk.disconnect', { count: connected.length }),
        icon: <Unplug size={14} />,
        disabled: connected.length === 0,
        onClick: () => {
          for (const x of connected) disconnectServer(x.id)
          toast(t('connections.bulk.disconnected', { count: connected.length }))
        }
      },
      { separator: true, label: '' },
      {
        label: allFavorite ? t('connections.tree.removeFavorite') : t('connections.tree.addFavorite'),
        icon: <Star size={14} />,
        onClick: () => {
          for (const x of list) if (allFavorite || !x.favorite) toggleFavorite(x.id)
        }
      },
      {
        label: t('connections.bulk.moveTo'),
        icon: <FolderInput size={14} />,
        // A folder belongs to one workspace, so servers from two cannot share one.
        disabled: workspaces.size > 1,
        detail: workspaces.size > 1 ? t('connections.bulk.moveAcross') : undefined,
        onClick: () => setMovePicker(list)
      },
      { separator: true, label: '' },
      {
        label: t('connections.bulk.delete', { count: list.length }),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: () => void deleteMany(list)
      },
      { label: t('connections.bulk.clear'), icon: <X size={14} />, onClick: () => sel.clear() }
    ]
  }

  // What a screen reader calls a server row: the name, the state its dot
  // shows, the distribution its icon shows, then every tag (the row draws two).
  const rowName = (s: Server): string => {
    const distro = distroIcon(fleetFacts[s.id]?.facts?.distroId)
    return [
      labels.get(s.id) ?? s.name,
      t(STATUS_LABEL[s.status]),
      distro?.label,
      s.tags.length > 0 ? t('connections.tree.tagsAria', { tags: s.tags.join(', ') }) : undefined
    ]
      .filter(Boolean)
      .join(', ')
  }

  // A render function for the same reason as `folderLabel`: as a component it
  // remounted on every render, which would drop keyboard focus from the row the
  // moment focusing it re-rendered the tree.
  const serverRow = (s: Server, key: string, level: number): React.JSX.Element => {
    const active = activeTab?.kind === 'ssh' && activeTab.serverId === s.id
    const selected = sel.selected.has(s.id)
    const distro = distroIcon(fleetFacts[s.id]?.facts?.distroId)
    const inConnections = key === `srv:${s.id}`
    return (
      <div
        key={key}
        role="treeitem"
        // Said, not assembled from the row's text: that ran the name into its
        // tag chips — "api-01apiprod".
        aria-label={rowName(s)}
        aria-level={level}
        aria-selected={active || selected}
        data-key={key}
        data-select-id={s.id}
        tabIndex={focusKey === key ? 0 : -1}
        className={clsx(
          'tree-row',
          active && 'active',
          selected && 'selected',
          dropHint?.key === key && `drop-${dropHint.position}`
        )}
        style={level > 1 ? undefined : { paddingLeft: 8 }}
        draggable
        onDragStart={(e) => {
          const many = selected && sel.selected.size > 1 ? selectedServers() : [s]
          draggedServers.current = many
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData(CONNECTION_DRAG_TYPE, 'move')
          if (many.length > 1) setCountDragImage(e, t('connections.bulk.dragging', { count: many.length }))
        }}
        onDragEnd={finishDrag}
        {...(inConnections &&
          dropTarget(
            key,
            (e) => {
              const row = e.currentTarget.getBoundingClientRect()
              return e.clientY < row.top + row.height / 2 ? 'before' : 'after'
            },
            (moving, position) => {
              // Each lands next to the target in turn; placing "after" in
              // reverse keeps them in the order they were in.
              const order = position === 'after' ? [...moving].reverse() : moving
              for (const m of order) moveServerBeside(m.id, s.id, position)
            },
            s.workspaceId,
            s.id
          ))}
        // Handled on mousedown via the click counter: the click handler swaps
        // the active tab, which re-renders this row, and a dblclick event that
        // lands on a replaced node never fires.
        onMouseDown={(e) => {
          // Shift+click selects rows, not the text across them.
          if (e.shiftKey) e.preventDefault()
          if (e.detail >= 2 && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
            e.preventDefault()
            enter(s.workspaceId)
            newSession(s.id)
          }
        }}
        onClick={(e) => {
          if (sel.click(s.id, e)) return
          if (e.detail >= 2) return
          enter(s.workspaceId)
          openServer(s.id)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          // Right-click inside a selection acts on all of it; outside one, on
          // that row alone, and the selection is let go.
          const bulk = selected && sel.selected.size > 1
          if (!bulk) sel.clear()
          setCtx({ x: e.clientX, y: e.clientY, server: s, bulk })
        }}
        // A cloud server has no address to describe itself with: `host` is empty
        // by construction, so the ordinary user@host:port tooltip would read
        // "@:22". What identifies it is the provider and where the machine sits.
        title={t('connections.tree.rowTitle', {
          target: s.cloud ? cloudTargetSubtitle(s.cloud) : `${s.username}@${s.host}:${s.port}`
        })}
      >
        <StatusDot status={s.status} />
        {distro && (
          <span className="distro faint" role="img" aria-label={distro.label} title={distro.label}>
            <distro.Icon size={12} aria-hidden />
          </span>
        )}
        <span className="label">{labels.get(s.id) ?? s.name}</span>
        {s.cloud && <Cloud size={12} className="faint" />}
        {s.route.length > 0 && <Route size={12} className="faint" />}
        {(() => {
          const h = held.find((r) => r.kind === 'server' && r.id === s.id)
          if (!h) return null
          // Its own button, kept out of the row's click and double-click: those
          // open and connect, and this is a question to answer first.
          return (
            <button
              className="chip warn"
              title={t('connections.tree.heldTitle', { sentence: heldSentence(h) })}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                void confirmHeldRecord(h)
              }}
            >
              {t('connections.tree.heldConfirm')}
            </button>
          )
        })()}
        <RowTags tags={s.tags.filter((tag) => tag !== IMPORT_TAG)} />
        <span className="spacer" />
        {/* Always the same slot, star or not, so the tags before it line up
            down the list instead of stepping left on starred rows. */}
        <span className="fav-slot">{s.favorite && <Star size={12} className="fav" fill="currentColor" />}</span>
      </div>
    )
  }

  // One workspace's folders and servers, as a tree of its own. Called as a
  // function for the reason `folderLabel` gives.
  const workspaceTree = (workspaceId: string, label: string): React.JSX.Element | null => {
    const rootFolders = rootFoldersOf(workspaceId)
    const rootServers = serversIn(null, workspaceId)
    if (rootFolders.length === 0 && rootServers.length === 0) return null
    return (
    <div role="tree" aria-label={label}>
      {rootFolders.map((f) => {
        // A search opens every folder it found something in: a match
        // inside a folded folder is a search that shows nothing.
        const open = q !== '' || !collapsed.has(f.id)
        const childFolders = childFoldersOf(f.id)
        const direct = serversIn(f.id)
        return (
          <div key={f.id}>
            <div
              role="treeitem"
              aria-level={1}
              aria-expanded={open}
              data-key={`folder:${f.id}`}
              data-folder={f.id}
              tabIndex={focusKey === `folder:${f.id}` ? 0 : -1}
              className={clsx('tree-row', dropHint?.key === `folder:${f.id}` && 'dragover')}
              onClick={() => renaming !== f.id && q === '' && setFolderCollapsed(f.id, open)}
              onDoubleClick={() => setRenaming(f.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                setFolderCtx({ x: e.clientX, y: e.clientY, id: f.id })
              }}
              {...folderDropTarget(f)}
            >
              <ChevronRight size={14} className={clsx('chev', open && 'open')} />
              {open ? (
                <FolderOpen size={15} className="folder-icon" />
              ) : (
                <Folder size={15} className="folder-icon" />
              )}
              {folderLabel(f.id, f.name)}
              <span className="spacer" />
              {addHereButton(f.id, f.workspaceId)}
              <span className="faint" style={{ fontSize: 11 }}>
                {direct.length + childFolders.reduce((n, c) => n + serversIn(c.id).length, 0)}
              </span>
            </div>
            {open && (
              <div className="tree-children" role="group">
                {childFolders.map((cf) => {
                  const copen = q !== '' || !collapsed.has(cf.id)
                  return (
                    <div key={cf.id}>
                      <div
                        role="treeitem"
                        aria-level={2}
                        aria-expanded={copen}
                        data-key={`folder:${cf.id}`}
                        data-folder={cf.id}
                        tabIndex={focusKey === `folder:${cf.id}` ? 0 : -1}
                        className={clsx('tree-row', dropHint?.key === `folder:${cf.id}` && 'dragover')}
                        onClick={() => renaming !== cf.id && q === '' && setFolderCollapsed(cf.id, copen)}
                        onDoubleClick={() => setRenaming(cf.id)}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          setFolderCtx({ x: e.clientX, y: e.clientY, id: cf.id })
                        }}
                        {...folderDropTarget(cf)}
                      >
                        <ChevronRight size={14} className={clsx('chev', copen && 'open')} />
                        {copen ? (
                          <FolderOpen size={15} className="folder-icon" />
                        ) : (
                          <Folder size={15} className="folder-icon" />
                        )}
                        {folderLabel(cf.id, cf.name)}
                        <span className="spacer" />
                        {addHereButton(cf.id, cf.workspaceId)}
                      </div>
                      {copen && (
                        <div className="tree-children" role="group">
                          {serversIn(cf.id).map((s) => serverRow(s, `srv:${s.id}`, 3))}
                        </div>
                      )}
                    </div>
                  )
                })}
                {direct.map((s) => serverRow(s, `srv:${s.id}`, 2))}
              </div>
            )}
          </div>
        )
      })}

      {rootServers.map((s) => serverRow(s, `srv:${s.id}`, 1))}
    </div>
    )
  }

  return (
    <>
      <div className="sidebar-search">
        <input
          className="input"
          style={{ height: 30, width: '100%' }}
          placeholder={t('connections.tree.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {hiddenSections.length > 0 && (
        <button
          className="tree-hidden-hint"
          aria-haspopup="menu"
          onClick={(e) => setHiddenMenu(e.currentTarget.getBoundingClientRect())}
        >
          <EyeOff size={12} />
          {t('connections.tree.hiddenCount', { count: hiddenSections.length })}
          <span className="spacer" />
          {t('connections.tree.showHidden')}
        </button>
      )}
      {hiddenMenu && (
        <ContextMenu
          x={hiddenMenu.left}
          y={hiddenMenu.bottom}
          anchor={hiddenMenu}
          entries={[
            ...showHiddenEntries(),
            ...(hiddenSections.length > 1
              ? [
                  { separator: true, label: '' },
                  {
                    label: t('connections.tree.showAll'),
                    icon: <Eye size={14} />,
                    onClick: () => setSettings({ hiddenSidebarSections: [] })
                  }
                ]
              : [])
          ]}
          onClose={() => setHiddenMenu(null)}
        />
      )}

      {/* Above Favorites: this machine is the one target that is always there,
          needs no credential and cannot fail to resolve. */}
      <LocalMachineSection query={query} onSectionMenu={sectionMenu('thisMachine')} />

      {/* Three trees — Favorites, Connections, Recent — under ONE keyboard
          handler, so the arrows walk straight from one list into the next. The
          section headers sit between them rather than inside: a tree may hold
          only its rows, and the Connections header is a drop target with a
          button in it. */}
      <div
        ref={treeRef}
        onKeyDown={onTreeKeyDown}
        onFocus={(e) => {
          const key = (e.target as HTMLElement).dataset.key
          if (key) setFocusKey(key)
        }}
      >
        {showFavorites && favorites.length + favoriteFolders.length > 0 && (
          <div className="tree-section">
            <div
              className="tree-section-label toggle"
              {...foldProps(!favoritesCollapsed, toggleFavorites)}
              onContextMenu={sectionMenu('favorites')}
            >
              <ChevronRight size={11} className={clsx('chev', !favoritesCollapsed && 'open')} />
              <Star size={11} /> {t('connections.tree.favorites')}
              <span className="count">{favorites.length + favoriteFolders.length}</span>
            </div>
            {!favoritesCollapsed && (
              <div role="tree" aria-label={t('connections.tree.favorites')}>
                {favoriteFolders.map((f) => {
                  const open = q !== '' || favFolderOpen.has(f.id)
                  const inside = serversUnder(f.id)
                  return (
                    <div key={`favfolder:${f.id}`}>
                      <div
                        role="treeitem"
                        aria-level={1}
                        aria-expanded={open}
                        data-key={`favfolder:${f.id}`}
                        tabIndex={focusKey === `favfolder:${f.id}` ? 0 : -1}
                        className="tree-row"
                        onClick={() =>
                          setFavFolderOpen((prev) => {
                            const next = new Set(prev)
                            if (next.has(f.id)) next.delete(f.id)
                            else next.add(f.id)
                            return next
                          })
                        }
                        onContextMenu={(e) => {
                          e.preventDefault()
                          setFolderCtx({ x: e.clientX, y: e.clientY, id: f.id })
                        }}
                      >
                        <ChevronRight size={14} className={clsx('chev', open && 'open')} />
                        {open ? <FolderOpen size={15} className="folder-icon" /> : <Folder size={15} className="folder-icon" />}
                        <span className="name">{f.name}</span>
                        <Star size={12} className="fav" fill="currentColor" />
                        <span className="spacer" />
                        <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                          {inside.length}
                        </span>
                      </div>
                      {open && (
                        <div className="tree-children" role="group">
                          {inside.map((s) => serverRow(s, `favin:${f.id}:${s.id}`, 2))}
                        </div>
                      )}
                    </div>
                  )
                })}
                {favorites.map((s) => serverRow(s, `fav:${s.id}`, 1))}
              </div>
            )}
          </div>
        )}

        {showConnections && (
        <div className="tree-section">
          <div
            className={clsx('tree-section-label', dropHint?.key === 'root' && 'dragover')}
            {...folderDropTarget()}
            onContextMenu={sectionMenu('connections')}
          >
            <span
              className="tree-section-fold"
              {...foldProps(!connectionsCollapsed, toggleConnections)}
            >
              <ChevronRight size={11} className={clsx('chev', !connectionsCollapsed && 'open')} />
              {/* "Servers", not the panel's own title again right under it. */}
              <FolderTree size={11} /> {t('connections.tree.serversSection')}
            </span>{' '}
            <span className="count">{servers.length}</span>
            <button
              className="icon-btn xs"
              title={t('layout.sidebar.newFolder')}
              onClick={(e) => {
                e.stopPropagation()
                setRenaming(addFolder(t('layout.sidebar.newFolderName'), null))
              }}
            >
              <FolderPlus size={13} />
            </button>
          </div>

          {!connectionsCollapsed &&
            (multi
              ? viewIds.map((wsId) => {
                  const ws = workspaces.find((w) => w.id === wsId)
                  if (!ws) return null
                  const key = `ws:${wsId}`
                  const open = q !== '' || !collapsed.has(key)
                  const count = servers.filter((sv) => sv.workspaceId === wsId && match(sv)).length
                  return (
                    <div key={wsId} className="tree-ws-group">
                      <div
                        className={clsx(
                          'tree-ws-label',
                          wsId === activeWsId && 'active',
                          dropHint?.key === `root:${wsId}` && 'dragover'
                        )}
                        {...folderDropTarget(undefined, wsId)}
                      >
                        <span
                          className="tree-section-fold"
                          {...foldProps(open, () => q === '' && setFolderCollapsed(key, open))}
                        >
                          <ChevronRight size={11} className={clsx('chev', open && 'open')} />
                          <span className="ws-dot" style={{ background: colorVar[ws.color], color: colorVar[ws.color] }} />
                          <span className="label">{ws.name}</span>
                        </span>
                        <span className="count">{count}</span>
                        <button
                          className="icon-btn xs"
                          title={t('connections.tree.newFolderIn', { name: ws.name })}
                          onClick={(e) => {
                            e.stopPropagation()
                            setRenaming(addFolder(t('layout.sidebar.newFolderName'), null, 'server', wsId))
                          }}
                        >
                          <FolderPlus size={13} />
                        </button>
                      </div>
                      {open && workspaceTree(wsId, ws.name)}
                    </div>
                  )
                })
              : workspaceTree(activeWsId, t('layout.activity.connections')))}
        </div>
        )}

        {/* No header over nothing: until a server has been opened there is no
            Recent, rather than a heading with an empty list under it. */}
        {showRecent && recent.length > 0 && (
          <div className="tree-section">
            {/* Folds like a folder does. A button rather than a treeitem: it
                sits between the trees, not in one. */}
            <div
              className="tree-section-label toggle"
              {...foldProps(!recentCollapsed, toggleRecent)}
              onContextMenu={sectionMenu('recent')}
            >
              <ChevronRight size={11} className={clsx('chev', !recentCollapsed && 'open')} />
              <ServerIcon size={11} /> {t('connections.tree.recent')}
            </div>
            {!recentCollapsed && (
              <div role="tree" aria-label={t('connections.tree.recent')}>
                {recent.map((s) => {
                  const key = `recent:${s.id}`
                  return (
                    <div
                      key={key}
                      role="treeitem"
                      aria-label={rowName(s)}
                      aria-level={1}
                      data-key={key}
                      tabIndex={focusKey === key ? 0 : -1}
                      className="tree-row"
                      onClick={() => {
                        enter(s.workspaceId)
                        openServer(s.id)
                      }}
                      // The same menu as the server's row in the tree, which is
                      // also what Shift+F10 on this row opens.
                      onContextMenu={(e) => {
                        e.preventDefault()
                        setCtx({ x: e.clientX, y: e.clientY, server: s })
                      }}
                    >
                      <StatusDot status={s.status} />
                      <span className="label">{labels.get(s.id) ?? s.name}</span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <SelectionBar
        count={sel.selected.size}
        onActions={(r) => {
          const first = selectedServers()[0]
          if (first) setCtx({ x: r.left, y: r.top, server: first, bulk: true })
        }}
        onClear={sel.clear}
      />

      {!showMachine && !showFavorites && !showConnections && !showRecent && (
        <div className="sidebar-empty-hint">
          <p className="s-desc">{t('connections.tree.allHidden')}</p>
          <button className="btn sm" onClick={() => openSettings('appearance')}>
            <Settings2 size={13} /> {t('connections.tree.showSections')}
          </button>
        </div>
      )}

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          entries={ctx.bulk ? bulkEntries() : entries(ctx.server)}
          onClose={() => setCtx(null)}
        />
      )}
      {sectionCtx && (
        <ContextMenu
          x={sectionCtx.x}
          y={sectionCtx.y}
          entries={[
            ...(sectionCtx.section === 'connections' ? [...foldAllEntries, { separator: true, label: '' }] : []),
            ...(sectionCtx.section
              ? [
                  {
                    label: t('connections.tree.hideSection', { name: t(SECTION_NAME[sectionCtx.section]) }),
                    icon: <EyeOff size={14} />,
                    detail: t('connections.tree.hideSectionDetail'),
                    onClick: () => sectionCtx.section && setSectionHidden(sectionCtx.section, true)
                  }
                ]
              : []),
            ...showHiddenEntries(),
            { separator: true, label: '' },
            {
              label: t('connections.tree.sidebarSettings'),
              icon: <Settings2 size={14} />,
              onClick: () => openSettings('appearance')
            }
          ]}
          onClose={() => setSectionCtx(null)}
        />
      )}
      {folderCtx && (
        <ContextMenu
          x={folderCtx.x}
          y={folderCtx.y}
          entries={folderMenu(folderCtx.id, folders.find((f) => f.id === folderCtx.id)?.name ?? '')}
          onClose={() => setFolderCtx(null)}
        />
      )}
      {movePicker && (
        <MoveToFolderDialog
          count={movePicker.length}
          folders={folders.filter((f) => f.workspaceId === movePicker[0]?.workspaceId)}
          onClose={() => setMovePicker(null)}
          onMove={(folder) => {
            moveServersTo(movePicker, folder)
            setMovePicker(null)
            sel.clear()
          }}
        />
      )}
      {pendingDelete && (
        <Modal
          title={t('connections.tree.deleteTitle', { name: pendingDelete.name })}
          onClose={() => setPendingDelete(null)}
          confirm={{
            label: t('common.delete'),
            destructive: true,
            onClick: () => {
              const s = pendingDelete
              setPendingDelete(null)
              deleteServer(s.id)
              void window.pmfOps?.secrets.delete(s.id)
              // The desktop's password lives under its own id, so deleting the
              // server's alone would leave it behind in the OS keychain — a
              // credential for a machine the app no longer knows about.
              void window.pmfOps?.secrets.delete(rdpSecretId(s.id))
              toast(t('connections.tree.deleted', { name: s.name }))
            }
          }}
        >
          {/* Naming what else goes, because that is the part nobody expects:
              the entry disappearing from a list reads as reversible, and the
              credential it takes with it is not. */}
          <p className="s-desc">{t('connections.tree.deleteBody')}</p>
          <p className="s-desc">
            {pendingDelete.host
              ? t('connections.tree.deleteUntouched', { host: pendingDelete.host })
              : t('connections.tree.deleteUntouchedServer')}
          </p>
        </Modal>
      )}
    </>
  )
}
