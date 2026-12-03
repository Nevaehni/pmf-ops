import { create } from 'zustand'

/**
 * "Open this VPN profile's editor", asked from somewhere other than Tunnels.
 *
 * The vault shows a VPN profile's credentials but cannot edit the profile;
 * the profile form lives with the Tunnels › VPN list. The vault sets this and
 * switches there, and the list opens the form and clears it.
 */
interface VpnEditRequest {
  profileId: string | null
  request: (profileId: string) => void
  clear: () => void
}

export const useVpnEditRequest = create<VpnEditRequest>((set) => ({
  profileId: null,
  request: (profileId) => set({ profileId }),
  clear: () => set({ profileId: null })
}))

/** Every vault entry a VPN profile's spec refers to. */
export function vaultEntryIdsOf(spec: unknown): string[] {
  const out = new Set<string>()
  const walk = (v: unknown): void => {
    if (!v || typeof v !== 'object') return
    if (Array.isArray(v)) return v.forEach(walk)
    const o = v as Record<string, unknown>
    if (typeof o.vaultEntryId === 'string') out.add(o.vaultEntryId)
    for (const k of Object.keys(o)) if (k !== 'vaultEntryId') walk(o[k])
  }
  walk(spec)
  return [...out]
}
