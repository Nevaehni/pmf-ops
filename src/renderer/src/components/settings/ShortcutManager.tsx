import { useEffect, useMemo, useState } from 'react'
import { RotateCcw, Download, Upload, AlertTriangle, X, Search, MoreHorizontal, Info } from 'lucide-react'
import { ContextMenu } from '../connections/ContextMenu'
import { clsx } from '../../lib/format'
import { useApp } from '../../store/app'
import { toast } from '../../store/toast'
import {
  COMMANDS,
  COMMANDS_BY_ID,
  comboFrom,
  defaultKeys,
  displayCombo,
  findConflicts,
  findShadowed,
  resolveBindings,
  presetMatching,
  SHORTCUT_PRESETS,
  type PresetId,
  type Scope
} from '../../lib/shortcuts'
import { approvalShowing } from '../../hooks/useClickOutside'
import { useT } from '../../lib/i18n'
import type { MessageKey } from '../../../../shared/i18n'

const SCOPE_LABEL: Record<Scope, MessageKey> = {
  app: 'settings.shortcuts.scope.app',
  global: 'settings.shortcuts.scope.global',
  terminal: 'settings.shortcuts.scope.terminal',
  http: 'settings.shortcuts.scope.http'
}

export function ShortcutManager(): React.JSX.Element {
  const t = useT()
  const overrides = useApp((s) => s.settings.shortcuts)
  const setShortcut = useApp((s) => s.setShortcut)
  const resetShortcuts = useApp((s) => s.resetShortcuts)
  const [recording, setRecording] = useState<string | null>(null)
  // The command a conflict badge has just jumped to, highlighted for a moment
  // so the eye lands on the right row in a list this long.
  const [jumpedTo, setJumpedTo] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'changed' | 'conflicts' | 'unbound'>('all')
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  const bindings = useMemo(() => resolveBindings(overrides), [overrides])
  const conflicts = useMemo(() => findConflicts(bindings), [bindings])
  // Not a conflict: an HTTP-client binding wins there and the app one everywhere else.
  const shadowed = useMemo(() => findShadowed(bindings), [bindings])

  // While recording, every key press belongs to the recorder — captured on the
  // way down so the app's own shortcuts cannot swallow the combo being bound.
  useEffect(() => {
    if (!recording) return
    const handler = (e: KeyboardEvent): void => {
      // Except while an approval is up: it paints above this page, and a
      // recorder that swallowed Tab, Enter and Escape would leave the question
      // on screen unanswerable from the keyboard. See useClickOutside.
      if (approvalShowing()) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') return setRecording(null)
      // Backspace clears the binding; the command then has no key at all.
      if (e.key === 'Backspace' || e.key === 'Delete') {
        setShortcut(recording, '')
        return setRecording(null)
      }
      const combo = comboFrom(e)
      if (!combo) return
      setShortcut(recording, combo)
      setRecording(null)
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [recording, setShortcut])

  const exportJson = async (): Promise<void> => {
    const ok = await window.opsmaxx?.dialog.saveJson(
      'opsmaxx-shortcuts.json',
      JSON.stringify({ shortcuts: overrides }, null, 2)
    )
    if (ok) toast(t('settings.shortcuts.exported'), 'ok')
  }

  const importJson = async (): Promise<void> => {
    const raw = await window.opsmaxx?.dialog.openJson()
    if (!raw) return
    const parsed = parseShortcutFile(raw)
    if (!parsed) {
      return toast(t('settings.shortcuts.notAnExport'), 'error', {
        label: t('settings.shortcuts.chooseAnother'),
        run: () => void importJson()
      })
    }
    const count = Object.keys(parsed).length
    if (count === 0) {
      // Importing it would silently reset every shortcut to its default, which
      // is not what "import" means to anybody.
      return toast(t('settings.shortcuts.emptyExport'), 'error', {
        label: t('settings.shortcuts.chooseAnother'),
        run: () => void importJson()
      })
    }
    resetShortcuts()
    for (const [id, keys] of Object.entries(parsed)) setShortcut(id, keys)
    toast(t('settings.shortcuts.imported', { count }), 'ok')
  }

  // A conflict badge that only says "conflict" leaves the user to scan the
  // whole list for the other command holding the same keys. Name it, and take
  // them to it.
  const jumpTo = (id: string): void => {
    document.getElementById(`sc-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setJumpedTo(id)
    setTimeout(() => setJumpedTo((cur) => (cur === id ? null : cur)), 2000)
  }

  const groups = useMemo(() => {
    // By name, in first-seen order: one group per name however the commands
    // are ordered, so a group is never split in two (and never keyed twice).
    const out = new Map<string, string[]>()
    for (const c of COMMANDS) out.set(c.group, [...(out.get(c.group) ?? []), c.id])
    return [...out].map(([group, ids]) => ({ group, ids }))
  }, [])

  const preset = presetMatching(overrides)
  const applyPreset = (id: PresetId): void => {
    const p = SHORTCUT_PRESETS.find((x) => x.id === id)
    if (!p) return
    const name = t(p.nameKey)
    if (Object.keys(overrides).length > 0 && !window.confirm(t('settings.shortcuts.presetConfirm', { name }))) return
    resetShortcuts()
    for (const [cmdId, keys] of Object.entries(p.bindings)) setShortcut(cmdId, keys)
    toast(t('settings.shortcuts.presetApplied', { name }), 'ok')
  }

  const conflictIds = useMemo(() => new Set([...conflicts.values()].flat()), [conflicts])
  const needle = query.trim().toLowerCase().replace(/[\s+]+/g, '')
  const shown = (id: string): boolean => {
    const cmd = COMMANDS_BY_ID.get(id)
    if (!cmd) return false
    const keys = cmd.fixed ? cmd.keys : (bindings.get(id) ?? '')
    if (filter === 'changed' && overrides[id] === undefined) return false
    if (filter === 'conflicts' && !conflictIds.has(id)) return false
    if (filter === 'unbound' && (cmd.fixed || keys)) return false
    if (!needle) return true
    const name = cmd.name.toLowerCase().replace(/\s+/g, '')
    const combo = displayCombo(keys).join('').toLowerCase()
    return name.includes(needle) || (!!combo && combo.includes(needle))
  }
  const visible = groups.map((g) => ({ ...g, ids: g.ids.filter(shown) })).filter((g) => g.ids.length > 0)

  const FILTERS: { id: typeof filter; label: string }[] = [
    { id: 'all', label: t('settings.shortcuts.filterAll') },
    { id: 'changed', label: t('settings.shortcuts.filterChanged') },
    {
      id: 'conflicts',
      label: conflictIds.size
        ? t('settings.shortcuts.conflictCount', { count: conflictIds.size })
        : t('settings.shortcuts.filterConflicts')
    },
    { id: 'unbound', label: t('settings.shortcuts.filterUnbound') }
  ]

  return (
    <div className="sc-page">
      <div className="sc-toolbar">
        <div className="sc-search">
          <Search size={14} aria-hidden />
          <input
            className="input"
            placeholder={t('settings.shortcuts.search')}
            aria-label={t('settings.shortcuts.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <label className="sc-preset" title={t('settings.shortcuts.presetTitle')}>
          <span className="faint">{t('settings.shortcuts.preset')}</span>
          <select
            className="select"
            value={preset ?? 'custom'}
            onChange={(e) => applyPreset(e.target.value as PresetId)}
          >
            {preset === null && <option value="custom">{t('settings.shortcuts.presetCustom')}</option>}
            {SHORTCUT_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {t(p.nameKey)}
              </option>
            ))}
          </select>
        </label>
        <button
          className="icon-btn"
          title={t('settings.shortcuts.more')}
          aria-label={t('settings.shortcuts.more')}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setMenu({ x: r.right - 180, y: r.bottom + 4 })
          }}
        >
          <MoreHorizontal size={16} />
        </button>
      </div>

      <div className="sc-filters">
        <div className="segment" role="radiogroup" aria-label={t('settings.shortcuts.filterAll')}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              role="radio"
              aria-checked={filter === f.id}
              className={clsx('seg-btn', filter === f.id && 'active', f.id === 'conflicts' && conflictIds.size > 0 && 'danger')}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <span className="field-info" title={t('settings.shortcuts.hint')} aria-label={t('settings.shortcuts.hint')}>
          <Info size={14} />
        </span>
      </div>

      {visible.length === 0 && <div className="faint sc-empty">{t('settings.shortcuts.noMatch')}</div>}

      {visible.map(({ group, ids }) => (
        <section className="sc-group" key={group}>
          <h4 className="sc-group-title">{group}</h4>
          {ids.map((id) => {
            const cmd = COMMANDS_BY_ID.get(id)
            if (!cmd) return null
            const keys = cmd.fixed ? cmd.keys : (bindings.get(id) ?? '')
            const clash = !cmd.fixed && keys ? conflicts.get(keys)?.includes(id) : false
            const other = clash ? (conflicts.get(keys) ?? []).find((x) => x !== id) : undefined
            const otherName = other ? COMMANDS_BY_ID.get(other)?.name : undefined
            const overridden = !cmd.fixed && overrides[id] !== undefined
            const shadows = shadowed.get(id)?.map((x) => COMMANDS_BY_ID.get(x)?.name).filter(Boolean)
            const shadowedBy = [...shadowed].find(([, apps]) => apps.includes(id))?.[0]
            const shadowNote = shadows?.length
              ? t('settings.shortcuts.replacesInHttp', { names: shadows.join(', ') })
              : shadowedBy
                ? t('settings.shortcuts.shadowedInHttp', {
                    name: String(COMMANDS_BY_ID.get(shadowedBy)?.name)
                  })
                : null
            // The scope and any notes live in the tooltip: the row is for the
            // name and the keys.
            const tip = [t(SCOPE_LABEL[cmd.scope]), cmd.hint, shadowNote].filter(Boolean).join('. ')
            return (
              <div className={clsx('sc-row', jumpedTo === id && 'jumped')} key={id} id={`sc-${id}`}>
                <span className="sc-name" title={tip}>
                  {cmd.name}
                  {cmd.scope !== 'app' && <span className="sc-scope">{t(SCOPE_LABEL[cmd.scope])}</span>}
                </span>
                {clash &&
                  (other && otherName ? (
                    <button
                      className="sc-conflict linklike"
                      title={t('settings.shortcuts.conflictGoTo', { name: otherName })}
                      onClick={() => jumpTo(other)}
                    >
                      <AlertTriangle size={12} /> {t('settings.shortcuts.sameKeysAs', { name: otherName })}
                    </button>
                  ) : (
                    <span className="sc-conflict">
                      <AlertTriangle size={12} /> {t('settings.shortcuts.conflict')}
                    </span>
                  ))}
                {overridden && (
                  <button
                    className="icon-btn"
                    title={t('settings.shortcuts.restoreDefault', {
                      keys: displayCombo(defaultKeys(cmd)).join(' ')
                    })}
                    aria-label={t('settings.shortcuts.restoreDefault', {
                      keys: displayCombo(defaultKeys(cmd)).join(' ')
                    })}
                    onClick={() => setShortcut(id, null)}
                  >
                    <RotateCcw size={12} />
                  </button>
                )}
                <button
                  className={clsx('sc-record', recording === id && 'recording', clash && 'clash')}
                  disabled={cmd.fixed}
                  title={cmd.fixed ? t('settings.shortcuts.fixed') : t('settings.shortcuts.recordTitle')}
                  onClick={() => !cmd.fixed && setRecording(id)}
                >
                  {recording === id ? (
                    t('settings.shortcuts.pressKeys')
                  ) : keys ? (
                    displayCombo(keys).map((k, i) => (
                      <span className="kbd" key={i}>
                        {k}
                      </span>
                    ))
                  ) : (
                    <span className="faint">
                      <X size={12} /> {t('settings.shortcuts.unbound')}
                    </span>
                  )}
                </button>
              </div>
            )
          })}
        </section>
      ))}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          entries={[
            {
              label: t('common.reset'),
              icon: <RotateCcw size={14} />,
              onClick: () => {
                resetShortcuts()
                toast(t('settings.shortcuts.resetDone'), 'ok')
              }
            },
            { label: t('settings.shortcuts.export'), icon: <Download size={14} />, onClick: () => void exportJson() },
            { label: t('settings.shortcuts.import'), icon: <Upload size={14} />, onClick: () => void importJson() }
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}

// An exported file is only trusted as far as its shape: a flat map of known
// command ids to strings. Unknown ids are dropped rather than stored, so an
// old export cannot resurrect a command that no longer exists.
function parseShortcutFile(raw: string): Record<string, string> | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  const shortcuts = (data as { shortcuts?: unknown })?.shortcuts
  if (!shortcuts || typeof shortcuts !== 'object' || Array.isArray(shortcuts)) return null
  const out: Record<string, string> = {}
  for (const [id, keys] of Object.entries(shortcuts as Record<string, unknown>)) {
    if (typeof keys === 'string' && COMMANDS_BY_ID.has(id)) out[id] = keys
  }
  return out
}
