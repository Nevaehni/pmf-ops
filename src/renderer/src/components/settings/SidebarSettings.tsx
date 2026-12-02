import { SIDEBAR_SECTIONS, useApp } from '../../store/app'
import type { SidebarSection } from '../../store/app'
import type { MessageKey } from '../../../../shared/i18n'
import { Switch } from '../common/Switch'
import { useT } from '../../lib/i18n'

const NONE: SidebarSection[] = []

/** The row each section gets, by the words the sidebar itself uses. */
export const SIDEBAR_SECTION_ROWS: Record<SidebarSection, { titleKey: MessageKey; descKey: MessageKey }> = {
  thisMachine: { titleKey: 'settingsPage.sidebar.thisMachine.title', descKey: 'settingsPage.sidebar.thisMachine.desc' },
  favorites: { titleKey: 'settingsPage.sidebar.favorites.title', descKey: 'settingsPage.sidebar.favorites.desc' },
  connections: { titleKey: 'settingsPage.sidebar.connections.title', descKey: 'settingsPage.sidebar.connections.desc' },
  recent: { titleKey: 'settingsPage.sidebar.recent.title', descKey: 'settingsPage.sidebar.recent.desc' }
}

/**
 * Which sections the Connections sidebar shows.
 *
 * Switched off, a section is gone from the sidebar and nothing else changes:
 * its servers, favourites and shells are all still there and still reachable
 * from the palette. Stored as the list of HIDDEN sections, so a section added
 * later shows up for everyone rather than starting hidden.
 */
export function SidebarSettings(): React.JSX.Element {
  const t = useT()
  // Defaulted outside the selector: a fresh `[]` from inside it is a new
  // snapshot on every read, which React takes as a change and renders forever.
  const hidden = useApp((s) => s.settings.hiddenSidebarSections) ?? NONE
  const setSettings = useApp((s) => s.setSettings)

  const set = (section: SidebarSection, show: boolean): void => {
    const next = show ? hidden.filter((h) => h !== section) : [...new Set([...hidden, section])]
    setSettings({ hiddenSidebarSections: next })
  }

  return (
    <div className="settings-section">
      <h2>{t('settingsPage.sidebar.heading')}</h2>
      <div className="sub">{t('settingsPage.sidebar.sub')}</div>
      {SIDEBAR_SECTIONS.map((section) => {
        const row = SIDEBAR_SECTION_ROWS[section]
        const label = t(row.titleKey)
        return (
          <div className="setting-row" key={section}>
            <div className="s-info">
              <div className="s-title">{label}</div>
              <div className="s-desc">{t(row.descKey)}</div>
            </div>
            <Switch checked={!hidden.includes(section)} label={label} onChange={(show) => set(section, show)} />
          </div>
        )
      })}
    </div>
  )
}
