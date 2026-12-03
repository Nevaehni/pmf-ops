import { useEffect } from 'react'
import { Container, Ship, Plus } from 'lucide-react'
import { useApp } from '../../store/app'
import { openMonitor } from '../../store/nav'
import { useContainers } from '../../store/containers'
import { clsx } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { CONTAINER_MODES, enabledContainerModes, type ContainerMode } from '../../lib/containers'
import type { MessageKey } from '../../../../shared/i18n'
import './containers.css'

const MODE_LABEL: Record<ContainerMode, MessageKey> = {
  docker: 'containers.mode.docker',
  kubernetes: 'containers.mode.kubernetes'
}

const MODE_ICON: Record<ContainerMode, React.ReactNode> = {
  docker: <Container size={14} />,
  kubernetes: <Ship size={14} />
}

/**
 * The Containers page header: what the page is for, and which runtime it shows.
 *
 * The switch is the monitor tab itself (see lib/containers.ts), so pressing a
 * mode is `openMonitor(mode)` — the one call every other pointer into this page
 * already makes, and the one navigation history already records.
 *
 * A mode whose module is switched off is offered as "Turn on" right here, rather
 * than as a pointer into Settings: something switched off on this page can be
 * switched on from this page. Turning it off again stays in Settings > Modules,
 * beside the other twenty switches, where the cost of each is explained.
 */
export function ContainersHeader({ mode }: { mode: ContainerMode }): React.JSX.Element {
  const t = useT()
  const modules = useApp((s) => s.settings.modules)
  const setSettings = useApp((s) => s.setSettings)
  const setMode = useContainers((s) => s.setMode)
  const enabled = enabledContainerModes(modules)

  // Remembered for the rail button: coming back to Containers lands on the
  // runtime that was on screen, whichever route left it.
  useEffect(() => {
    setMode(mode)
  }, [mode, setMode])

  return (
    <div className="content-header ct-header">
      <div className="ct-header-text">
        <h1 className="ui-page-title">{t('containers.title')}</h1>
        <div className="sub ui-note">{t('containers.purpose')}</div>
      </div>
      <span className="spacer" />
      <div className="segment ct-mode" role="group" aria-label={t('containers.modeLabel')}>
        {CONTAINER_MODES.filter((m) => enabled.includes(m)).map((m) => (
          <button
            key={m}
            aria-pressed={m === mode}
            className={clsx('seg-btn', m === mode && 'active')}
            onClick={() => openMonitor(m)}
          >
            {MODE_ICON[m]} {t(MODE_LABEL[m])}
          </button>
        ))}
      </div>
      {CONTAINER_MODES.filter((m) => !enabled.includes(m)).map((m) => (
        <button
          key={m}
          className="btn ghost sm"
          title={t('containers.turnOnTitle', { mode: t(MODE_LABEL[m]) })}
          onClick={() => {
            setSettings({ modules: { ...modules, [m]: true } })
            openMonitor(m)
          }}
        >
          <Plus size={13} /> {t('containers.turnOn', { mode: t(MODE_LABEL[m]) })}
        </button>
      ))}
    </div>
  )
}
