import { useApp } from '../../store/app'
import { useCodexChat } from '../../store/codexChat'
import { useT } from '../../lib/i18n'

/**
 * The model the command helper or improve-prompt asks, from the models Codex
 * offers (read when the Chat starts). Before Codex has said, only the default
 * and a model already chosen are listed: Settings does not start Codex.
 */
export function CodexModelSetting({ field }: { field: 'aiHelperModel' | 'aiImproveModel' }): React.JSX.Element {
  const t = useT()
  const value = useApp((s) => s.settings[field])
  const setSettings = useApp((s) => s.setSettings)
  const models = useCodexChat((s) => s.models)
  const ids = models.map((m) => m.id)
  const label = field === 'aiHelperModel' ? t('settingsPage.terminal.helperModel.title') : t('settingsPage.terminal.improveModel.title')
  return (
    <select
      className="select"
      style={{ width: 220 }}
      aria-label={label}
      value={value ?? ''}
      onChange={(e) => setSettings({ [field]: e.target.value || undefined })}
    >
      <option value="">
        {field === 'aiHelperModel' ? t('settingsPage.terminal.helperModel.default') : t('settingsPage.terminal.improveModel.default')}
      </option>
      {value && !ids.includes(value) && <option value={value}>{value}</option>}
      {models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </select>
  )
}
