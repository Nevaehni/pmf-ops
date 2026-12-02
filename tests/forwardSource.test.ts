import { describe, expect, it } from 'vitest'
import { forwardSourceOf } from '../src/shared/ssh'

describe('where a connection forwards keys from', () => {
  it('is its own choice when it made one', () => {
    expect(forwardSourceOf({ sshAgentForwardSource: 'system', sshAgentForwardSources: { a: 'vault' } }, 'a')).toBe('vault')
    expect(forwardSourceOf({ sshAgentForwardSource: 'vault', sshAgentForwardSources: { a: 'system' } }, 'a')).toBe('system')
  })

  it('is the default from Settings otherwise, and this computer without one', () => {
    expect(forwardSourceOf({ sshAgentForwardSource: 'vault', sshAgentForwardSources: { b: 'system' } }, 'a')).toBe('vault')
    expect(forwardSourceOf({}, 'a')).toBe('system')
  })

  it('ignores saved settings it cannot read', () => {
    expect(forwardSourceOf(null, 'a')).toBe('system')
    expect(forwardSourceOf({ sshAgentForwardSources: { a: 'elsewhere' } }, 'a')).toBe('system')
    expect(forwardSourceOf({ sshAgentForwardSources: 'x', sshAgentForwardSource: 'vault' }, 'a')).toBe('vault')
  })
})
