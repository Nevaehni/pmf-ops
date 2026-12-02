import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SETTINGS_SECTIONS } from '../src/renderer/src/store/nav'

// Settings, reorganised. Two pages (SFTP, Notifications) held nothing but a
// placeholder, the Connections page held only the sidebar switches, and
// Security held the vault, sync and an importer as well. Each page now has
// one job, and every page renders something of its own.

const src = readFileSync(join(__dirname, '../src/renderer/src/components/settings/Settings.tsx'), 'utf8')

describe('the Settings pages', () => {
  it('are the ones with content, in a fixed order', () => {
    expect(SETTINGS_SECTIONS).toEqual([
      'general',
      'appearance',
      'terminal',
      'ssh',
      'editor',
      'monitoring',
      'modules',
      'vault',
      'security',
      'backup',
      'shortcuts',
      'advanced'
    ])
  })

  it('each renders a panel of its own, and none falls through to a placeholder', () => {
    for (const id of SETTINGS_SECTIONS) expect(src, id).toContain(`section === '${id}'`)
    expect(src).not.toContain('settingsPage.placeholder')
  })

  it('puts startup with General, the sidebar with Appearance, and sync with backups', () => {
    const block = (id: string): string =>
      src
        .split(`{section === '${id}'`)
        .slice(1)
        .map((b) => b.slice(0, b.indexOf('\n          )}')))
        .join('\n')
    expect(block('general')).toContain('<AutoStartSetting />')
    expect(block('general')).toContain('<TraySetting />')
    expect(src).toContain("{section === 'appearance' && <SidebarSettings />}")
    expect(block('backup')).toContain('<AddySetup />')
    expect(block('vault')).toContain('<VaultPinPreference />')
    expect(block('vault')).toContain('<BitwardenImport />')
    expect(block('security')).toContain('<KnownHosts />')
    expect(block('security')).not.toContain('<AddySetup />')
  })
})
