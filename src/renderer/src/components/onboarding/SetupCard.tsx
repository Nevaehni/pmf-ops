import { useEffect, useRef, useState } from 'react'
import { Check, CornerDownLeft } from 'lucide-react'
import { useApp } from '../../store/app'
import { useOnboarding } from '../../store/onboarding'
import { clsx } from '../../lib/format'
import { approvalShowing } from '../../hooks/useClickOutside'
import { useT } from '../../lib/i18n'
import { RAIL_ITEMS } from '../../lib/rail'
import { MODULES, PROMOTED_MODULE_IDS, moduleEnabled } from '../../../../shared/modules'
import { DEFAULT_ROLE, ROLES, applyRole, type Role, type RoleId } from './setupQuestions'

/**
 * The first thing a new install shows: one question, three answers.
 *
 * Software engineer, Network engineer or Default, each a preset over what the
 * left-hand rail shows and which modules are on (ROLES in setupQuestions.ts).
 * Default is selected, and it is what Enter or Escape commits: every rail
 * destination, and nothing that writes to a server.
 *
 * Nothing here is permanent, and the card says where to change it: Settings ›
 * Modules holds both the module switches and what the rail shows.
 */
export function SetupCard(): React.JSX.Element | null {
  const t = useT()
  const open = useOnboarding((s) => s.setupOpen)
  const finishSetup = useOnboarding((s) => s.finishSetup)
  const skipAll = useOnboarding((s) => s.skipAll)
  const setSettings = useApp((s) => s.setSettings)
  const [role, setRole] = useState<RoleId>(DEFAULT_ROLE)
  const headingRef = useRef<HTMLHeadingElement>(null)

  const apply = (id: RoleId): void => {
    const r = ROLES.find((x) => x.id === id) ?? ROLES.find((x) => x.id === DEFAULT_ROLE)!
    const modules = applyRole(useApp.getState().settings.modules, r)
    setSettings({ modules, hiddenRail: [...r.hidden] })
  }
  const commit = (): void => {
    apply(role)
    finishSetup()
  }
  /** Leave now with Default, and no walkthrough after. */
  const skip = (): void => {
    apply(DEFAULT_ROLE)
    skipAll()
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      // The approval layer is above this card; its keys are its own.
      if (approvalShowing()) return
      if (e.key === 'Escape') {
        e.preventDefault()
        commit()
        return
      }
      if (e.key !== 'Enter' || e.repeat) return
      // A focused button fires its own click on Enter.
      if ((e.target as HTMLElement | null)?.closest?.('button, a')) return
      e.preventDefault()
      commit()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    if (open) headingRef.current?.focus()
  }, [open])

  if (!open) return null

  return (
    <div className="setup-scrim" role="dialog" aria-modal="true" aria-labelledby="setup-title">
      <div className="setup-card">
        <header className="setup-head">
          <span className="setup-brand">{t('onboarding.setup.brand')}</span>
          <span className="setup-steps" />
          <button type="button" className="btn ghost sm setup-skip" title={t('onboarding.setup.skipAllTitle')} onClick={skip}>
            {t('onboarding.setup.skipAll')}
          </button>
        </header>

        <div className="setup-step">
          <h1 id="setup-title" className="setup-step-title" ref={headingRef} tabIndex={-1}>
            {t('onboarding.roles.title')}
          </h1>
          <p className="setup-q-detail">{t('onboarding.roles.intro')}</p>
          <div className="setup-persona-row setup-roles" role="radiogroup" aria-labelledby="setup-title">
            {ROLES.map((r) => (
              <RoleCard key={r.id} role={r} on={role === r.id} onChoose={() => setRole(r.id)} />
            ))}
          </div>
          <p className="setup-note">{t('onboarding.roles.notPermanent')}</p>
        </div>

        <footer className="setup-foot">
          <button type="button" className="btn primary" onClick={commit}>
            {t('onboarding.setup.start')}
            <CornerDownLeft size={14} />
          </button>
        </footer>
      </div>
    </div>
  )
}

/** One role, with what it puts on the rail spelled out. */
function RoleCard({ role, on, onChoose }: { role: Role; on: boolean; onChoose: () => void }): React.JSX.Element {
  const t = useT()
  const shown = role.hidden.length === 0 ? null : railFor(role).map((k) => t(k))
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={clsx('setup-persona', on && 'on')}
      onClick={onChoose}
    >
      <span className="setup-persona-title">
        {t(role.labelKey)}
        {on && <Check size={14} aria-hidden className="setup-role-check" />}
      </span>
      <span className="setup-persona-detail">{t(role.detailKey)}</span>
      <span className="setup-role-shows">
        {shown ? shown.join(' · ') : t('onboarding.roles.everything')}
      </span>
    </button>
  )
}

/**
 * The rail a role leaves, in rail order: the fixed destinations it keeps, with
 * the promoted modules it turns on (Containers, Sync) where the rail puts them,
 * after Monitoring and Operations.
 */
function railFor(role: Role): Parameters<ReturnType<typeof useT>>[0][] {
  const modules = applyRole(useApp.getState().settings.modules, role)
  // Docker and Kubernetes share one rail button, Containers, so they are one label.
  const buttons = MODULES.filter((m) => PROMOTED_MODULE_IDS.includes(m.id) && moduleEnabled(modules, m.id)).map((m) =>
    m.id === 'docker' || m.id === 'kubernetes' ? 'containers' : m.id
  )
  const promoted = [...new Set(buttons)].map(
    (id) => `layout.activity.promoted.${id}Rail` as Parameters<ReturnType<typeof useT>>[0]
  )
  const out: Parameters<ReturnType<typeof useT>>[0][] = []
  for (const item of RAIL_ITEMS) {
    if (item.id === 'vault') out.push(...promoted)
    if (!role.hidden.includes(item.id)) out.push(item.labelKey)
  }
  return out
}
