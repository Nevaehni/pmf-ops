import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getMcpConfig,
  rememberPickedProfile,
  reloadMcpConfigForTests,
  resetMcpAuthForTests,
  setMcpConfig
} from '../src/main/services/mcpAuth'
import { pickedSessionMode } from '../src/shared/mcp'

/**
 * "The AI & MCP profile resets back to Auto after setting Bypass."
 *
 * The Connect-an-agent page and the New session form kept the picked profile in
 * component state, so it was gone the next time either opened, and the next
 * Connect minted an Auto session without anyone choosing Auto.
 */

describe('which profile a picker opens on', () => {
  it('is the one last picked, over the configured default', () => {
    expect(pickedSessionMode({ pickedSessionMode: 'bypass', defaultSessionMode: 'ask' })).toBe('bypass')
  })

  it('falls back to the configured default, then to nothing', () => {
    expect(pickedSessionMode({ defaultSessionMode: 'ask' })).toBe('ask')
    expect(pickedSessionMode({})).toBeNull()
    expect(pickedSessionMode(null)).toBeNull()
  })

  it('ignores a value that is not a profile', () => {
    expect(pickedSessionMode({ pickedSessionMode: 'root' as never, defaultSessionMode: 'ask' })).toBe('ask')
  })
})

describe('remembering it in main', () => {
  beforeEach(() => resetMcpAuthForTests())
  afterEach(() => resetMcpAuthForTests())

  it('survives a restart', () => {
    rememberPickedProfile('bypass')
    reloadMcpConfigForTests()
    expect(getMcpConfig().pickedSessionMode).toBe('bypass')
  })

  it('does not touch the default that pickerless sessions start in', () => {
    // CLI pairing and OAuth start in defaultSessionMode with nobody looking at
    // a picker, which is why making Bypass THAT has its own confirmation.
    rememberPickedProfile('bypass')
    expect(getMcpConfig().defaultSessionMode).toBeUndefined()
  })

  it('refuses something that is not a profile', () => {
    expect(rememberPickedProfile('everything')).toBeNull()
    expect(getMcpConfig().pickedSessionMode).toBeUndefined()
  })
})

describe('a default profile chosen on a fresh install', () => {
  beforeEach(() => resetMcpAuthForTests())
  afterEach(() => resetMcpAuthForTests())

  it('is still the same profile after a restart', () => {
    // The first config ever written carried no schema marker, so the next
    // start read it under 0.53.0's meanings and turned Auto into Custom.
    setMcpConfig({ defaultSessionMode: 'auto' })
    reloadMcpConfigForTests()
    expect(getMcpConfig().defaultSessionMode).toBe('auto')
  })
})
