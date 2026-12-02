import { describe, expect, it } from 'vitest'
import {
  COMMANDS_BY_ID,
  SHORTCUT_PRESETS,
  findConflicts,
  presetMatching,
  resolveBindings
} from '../src/renderer/src/lib/shortcuts'

describe('keymap presets', () => {
  it('only bind commands that exist, in the form the recorder stores', () => {
    for (const p of SHORTCUT_PRESETS) {
      for (const [id, keys] of Object.entries(p.bindings)) {
        expect(COMMANDS_BY_ID.has(id), `${p.id}: ${id}`).toBe(true)
        // Ctrl, Alt, Shift in that order, then one key, as comboFrom writes it.
        expect(keys, `${p.id}: ${id}`).toMatch(/^(Ctrl\+)?(Alt\+)?(Shift\+)?[^+]+$/)
        expect(keys).not.toMatch(/Arrow/)
      }
    }
  })

  it('leave no two commands on the same keys', () => {
    for (const p of SHORTCUT_PRESETS) {
      expect([...findConflicts(resolveBindings(p.bindings)).keys()], p.id).toEqual([])
    }
  })

  it('are recognised again from the overrides they produce', () => {
    for (const p of SHORTCUT_PRESETS) expect(presetMatching(p.bindings)).toBe(p.id)
    expect(presetMatching({ palette: 'Ctrl+Shift+Y' })).toBeNull()
  })
})
