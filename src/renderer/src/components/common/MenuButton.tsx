import { useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { ContextMenu, type MenuEntry } from '../connections/ContextMenu'

export interface MenuButtonProps {
  label: string
  icon?: ReactNode
  entries: MenuEntry[]
  /** The button's look; the menu is the same either way. */
  variant: 'primary' | 'secondary'
  /** Extra `.btn` size class, e.g. `size-28`. */
  size?: string
}

/**
 * One button that opens a short menu of ways to do one thing: Add VPN ▾ with
 * WireGuard, OpenVPN and Tailscale under it. For a header that would otherwise
 * line up three buttons that all start with "Add". SplitButton is for a main
 * action with alternatives beside it; this has no main action.
 */
export function MenuButton({ label, icon, entries, variant, size }: MenuButtonProps): React.JSX.Element {
  const [menu, setMenu] = useState<DOMRect | null>(null)
  // A press while the menu is open closes it through the outside-click handler
  // before the click lands; without this the click would open it again.
  const wasOpen = useRef(false)
  return (
    <>
      <button
        type="button"
        className={`btn ${variant}${size ? ` ${size}` : ''}`}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onPointerDown={() => (wasOpen.current = menu !== null)}
        onClick={(e) => {
          const open = !wasOpen.current && menu === null
          wasOpen.current = false
          setMenu(open ? e.currentTarget.getBoundingClientRect() : null)
        }}
      >
        {icon} {label} <ChevronDown size={13} aria-hidden="true" />
      </button>
      {menu && (
        <ContextMenu
          x={menu.left}
          y={menu.bottom}
          anchor={menu}
          entries={entries}
          ariaLabel={label}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  )
}
