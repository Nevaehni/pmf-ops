import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useApp } from '../../store/app'
import { useShortcutHint } from '../../hooks/useShortcutHint'
import { useT } from '../../lib/i18n'

/** Pages with no sidebar to hide. */
const NO_SIDEBAR = new Set(['settings', 'ai'])

/**
 * The one sidebar toggle, in the title bar right above the sidebar it hides,
 * where desktop apps keep it. It used to sit alone at the top of the activity
 * rail, above the destinations, and the Chat had a second one of its own.
 *
 * It stays in place on pages without a sidebar, only invisible, so the title
 * bar does not shift from one page to the next.
 */
export function SidebarToggle(): React.JSX.Element {
  const t = useT()
  const activity = useApp((s) => s.activity)
  const collapsed = useApp((s) => s.sidebarCollapsed)
  const toggle = useApp((s) => s.toggleSidebar)
  const keys = useShortcutHint('toggle-sidebar', 'toggle-sidebar-global').join('+')
  const label = t(collapsed ? 'layout.titlebar.showSidebar' : 'layout.titlebar.hideSidebar')
  const shown = !NO_SIDEBAR.has(activity)
  return (
    <button
      type="button"
      className="win-btn sidebar-toggle"
      title={keys ? `${label} (${keys})` : label}
      aria-label={label}
      aria-pressed={!collapsed}
      aria-hidden={shown ? undefined : true}
      tabIndex={shown ? undefined : -1}
      style={shown ? undefined : { visibility: 'hidden' }}
      onClick={toggle}
    >
      {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
    </button>
  )
}
