// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { useApp } from '../src/renderer/src/store/app'
import type { VpnProfile } from '../src/renderer/src/types'

// The VPN list can be reordered by dragging, and one profile can be the
// default for new connections. Both live in the store, and both have to keep
// working when the list holds profiles from more than one workspace.

const vpn = (id: string, workspaceId = 'w1'): VpnProfile => ({
  id,
  workspaceId,
  name: id,
  autoStart: false,
  spec: { kind: 'tailscale' }
})

const ids = (): string[] => useApp.getState().vpns.map((v) => v.id)

beforeEach(() => {
  useApp.setState({ vpns: [vpn('a'), vpn('x', 'w2'), vpn('b'), vpn('c')], vpnStatuses: {} })
  useApp.getState().setSettings({ defaultVpnProfileId: undefined })
})

describe('reordering VPN profiles', () => {
  it('puts the moved profiles in the new order', () => {
    useApp.getState().reorderVpnProfiles(['c', 'a', 'b'])
    expect(ids()).toEqual(['c', 'x', 'a', 'b'])
  })

  it('leaves profiles that were not part of the move where they were', () => {
    useApp.getState().reorderVpnProfiles(['b', 'a', 'c'])
    expect(ids()[1]).toBe('x')
  })

  it('changes nothing for the order it already has', () => {
    const before = useApp.getState().vpns
    useApp.getState().reorderVpnProfiles(['a', 'b', 'c'])
    expect(useApp.getState().vpns).toBe(before)
  })
})

describe('the default VPN', () => {
  it('is cleared when its profile is deleted', () => {
    useApp.getState().setSettings({ defaultVpnProfileId: 'b' })
    useApp.getState().removeVpnProfile('b')
    expect(useApp.getState().settings.defaultVpnProfileId).toBeUndefined()
  })

  it('survives deleting a different profile', () => {
    useApp.getState().setSettings({ defaultVpnProfileId: 'b' })
    useApp.getState().removeVpnProfile('c')
    expect(useApp.getState().settings.defaultVpnProfileId).toBe('b')
  })
})
