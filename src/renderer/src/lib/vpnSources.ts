import { useApp } from '../store/app'
import type { VpnKind, VpnSourceHint } from '../../../shared/vpn'

/** How many import sources are remembered; the oldest go first. */
const MAX_SOURCES = 50

/**
 * Remember the file a VPN profile was imported from.
 *
 * The scan for profiles already on this computer walks the usual folders only.
 * A profile imported from somewhere else, the Desktop or a download, would not
 * be found again after it was deleted, and the file picker would be the only
 * way back. Remembered, the scan reads that file again too, and offers it
 * while no profile in PMF Ops was made from it. Paths only: nothing of the
 * file is kept here.
 */
export function rememberVpnSource(path: string | undefined, kind: VpnKind): void {
  if (!path || (kind !== 'openvpn' && kind !== 'wireguard')) return
  const st = useApp.getState()
  const before = st.settings.vpnImportSources ?? []
  const rest = before.filter((h) => h.path.toLowerCase() !== path.toLowerCase())
  st.setSettings({ vpnImportSources: [{ path, kind }, ...rest].slice(0, MAX_SOURCES) })
}

/** The remembered import sources, newest first, for the scan to read again. */
export function vpnSourceHints(): VpnSourceHint[] {
  return useApp.getState().settings.vpnImportSources ?? []
}

/** The source files of every VPN profile PMF Ops holds, which the scan leaves out. */
export function importedVpnSources(): string[] {
  return useApp
    .getState()
    .vpns.map((p) => (p.spec as { sourcePath?: string } | undefined)?.sourcePath)
    .filter((path): path is string => !!path)
}
