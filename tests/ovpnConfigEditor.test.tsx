// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { useApp } from '../src/renderer/src/store/app'
import { VpnProfileForm } from '../src/renderer/src/components/vpn/VpnProfileForm'
import { addRemote, droppedBlocks, remoteLines, removeRemote, setRemote } from '../src/shared/ovpnRemotes'
import type { VpnProfile } from '../src/renderer/src/types'

/**
 * Editing what is inside an OpenVPN profile.
 *
 * The pencil opened a form with an auth select and a read-only server list, so
 * a profile whose server moved had to be deleted and imported again. The edit
 * session in main (services/vpn/edit.ts, pinned by vpnEditSession.test.ts)
 * already kept certificates and keys out of the renderer; nothing used it.
 */

const FILE = ['client', 'dev tun', 'proto udp', 'remote vpn.example.com 1194', '### PMFOPS-KEEP <ca> ###', '### PMFOPS-KEEP <key> ###'].join('\n')

describe('the server rows', () => {
  it('reads every remote line, with what it leaves to the file defaults', () => {
    const text = `${FILE}\nremote backup.example.com`
    expect(remoteLines(text)).toEqual([
      { line: 3, host: 'vpn.example.com', port: '1194', proto: '' },
      { line: 6, host: 'backup.example.com', port: '', proto: '' }
    ])
  })

  it('rewrites only the line it came from', () => {
    const next = setRemote(FILE, 3, { host: 'vpn2.example.com', port: '443', proto: 'tcp' })
    expect(next.split('\n')).toEqual(FILE.split('\n').map((l, i) => (i === 3 ? 'remote vpn2.example.com 443 tcp' : l)))
  })

  it('never writes a protocol where the port belongs', () => {
    expect(setRemote(FILE, 3, { host: 'h', port: '', proto: 'tcp' }).split('\n')[3]).toBe('remote h 1194 tcp')
  })

  it('adds a server after the last one and removes one by its line', () => {
    const added = addRemote(FILE, { host: 'b.example.com', port: '', proto: '' })
    expect(added.split('\n')[4]).toBe('remote b.example.com')
    expect(removeRemote(added, 4)).toBe(FILE)
  })

  it('touches nothing that is not a remote line', () => {
    expect(setRemote(FILE, 0, { host: 'x', port: '', proto: '' })).toBe(FILE)
    expect(removeRemote(FILE, 4)).toBe(FILE)
  })

  it('names a certificate or key whose placeholder was deleted', () => {
    expect(droppedBlocks(FILE, ['ca', 'key'])).toEqual([])
    expect(droppedBlocks(FILE.replace('### PMFOPS-KEEP <key> ###', ''), ['ca', 'key'])).toEqual(['key'])
  })
})

const profile = {
  id: 'p1',
  workspaceId: 'w1',
  name: 'Office',
  autoStart: false,
  spec: {
    kind: 'openvpn',
    configRef: { vaultEntryId: 'old-entry', field: 'configBody' },
    authMode: 'userpass',
    usernameRef: { vaultEntryId: 'old-entry', field: 'username' },
    redirectGateway: false,
    remotes: [{ host: 'vpn.example.com', port: 1194, proto: 'udp' }]
  }
} as unknown as VpnProfile

const editRead = vi.fn()
const editCommit = vi.fn()
const editCancel = vi.fn()
const deleteSecrets = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  editRead.mockResolvedValue({ ok: true, editId: 'e1', text: FILE, blocks: ['ca', 'key'] })
  editCommit.mockResolvedValue({
    ok: true,
    spec: {
      kind: 'openvpn',
      configRef: { vaultEntryId: 'new-entry', field: 'configBody' },
      usernameRef: { vaultEntryId: 'new-entry', field: 'username' },
      authMode: 'userpass',
      redirectGateway: false,
      remotes: [{ host: 'vpn2.example.com', port: 443, proto: 'tcp' }]
    },
    vaultEntryId: 'new-entry',
    replacedVaultEntryId: 'old-entry',
    change: { added: [], removed: [], blocksRemoved: [] },
    stripped: [],
    warnings: []
  })
  deleteSecrets.mockResolvedValue(undefined)
  useApp.setState({ vpns: [profile], workspaces: [{ id: 'w1', name: 'W' }] } as never)
  stubBridge({
    platform: () => Promise.resolve('win32'),
    data: { save: () => Promise.resolve({ ok: true }) },
    vpn: {
      validate: () => Promise.resolve({ ok: true, issues: [] }),
      editRead,
      editCommit,
      editCancel,
      deleteSecrets
    }
  })
})

describe('the profile form', () => {
  it('opens the configuration with its keys held back, and saves an edited server', async () => {
    const onClose = vi.fn()
    render(<VpnProfileForm profile={profile} onClose={onClose} />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit configuration' }))
    const host = await screen.findByRole('textbox', { name: 'Server 1 address' })
    expect((screen.getByRole('textbox', { name: 'Configuration file' }) as HTMLTextAreaElement).value).toContain(
      '### PMFOPS-KEEP <key> ###'
    )
    await userEvent.clear(host)
    await userEvent.type(host, 'vpn2.example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(editCommit).toHaveBeenCalledWith('e1', 'Office', 'w1', expect.stringContaining('remote vpn2.example.com 1194'))
    const saved = useApp.getState().vpns.find((v) => v.id === 'p1')!
    expect(saved.spec).toMatchObject({
      configRef: { vaultEntryId: 'new-entry' },
      usernameRef: { vaultEntryId: 'new-entry' }
    })
    // Only after the profile points away from it.
    await waitFor(() => expect(deleteSecrets).toHaveBeenCalledWith('old-entry'))
  })

  it('adds a server with its address selected, so typing names it', async () => {
    render(<VpnProfileForm profile={profile} onClose={() => undefined} />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit configuration' }))
    await screen.findByRole('textbox', { name: 'Server 1 address' })
    await userEvent.click(screen.getByRole('button', { name: 'Add server' }))
    const second = screen.getByRole('textbox', { name: 'Server 2 address' })
    expect(document.activeElement).toBe(second)
    await userEvent.keyboard('backup.example.com')
    const file = screen.getByRole('textbox', { name: 'Configuration file' }) as HTMLTextAreaElement
    expect(file.value.split('\n')[4]).toBe('remote backup.example.com')
  })

  it('does not commit when the file was opened but not changed', async () => {
    const onClose = vi.fn()
    render(<VpnProfileForm profile={profile} onClose={onClose} />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit configuration' }))
    await screen.findByRole('textbox', { name: 'Configuration file' })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(editCommit).not.toHaveBeenCalled()
    expect(deleteSecrets).not.toHaveBeenCalled()
  })

  it('keeps the form open and says why when the file is refused', async () => {
    editCommit.mockResolvedValue({ ok: false, error: 'The directive "up" runs a program.', errorCode: 'config-rejected' })
    const onClose = vi.fn()
    render(<VpnProfileForm profile={profile} onClose={onClose} />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit configuration' }))
    const file = await screen.findByRole('textbox', { name: 'Configuration file' })
    await userEvent.type(file, '\nup /tmp/x.sh')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toContain('runs a program')
    expect(onClose).not.toHaveBeenCalled()
    expect(deleteSecrets).not.toHaveBeenCalled()
  })

  it('warns before a certificate or key is dropped', async () => {
    render(<VpnProfileForm profile={profile} onClose={() => undefined} />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit configuration' }))
    const file = (await screen.findByRole('textbox', { name: 'Configuration file' })) as HTMLTextAreaElement
    await userEvent.clear(file)
    await userEvent.type(file, 'client')
    expect(screen.getByRole('status').textContent).toContain('<ca>, <key> will be removed')
  })

  it('lets main forget the held keys when the form closes without saving', async () => {
    const { unmount } = render(<VpnProfileForm profile={profile} onClose={() => undefined} />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit configuration' }))
    await screen.findByRole('textbox', { name: 'Configuration file' })
    unmount()
    expect(editCancel).toHaveBeenCalledWith('e1')
  })
})

describe('editing from the vault', () => {
  it('opens the profile form for the profile whose credentials the vault entry holds', async () => {
    const { useVpnEditRequest, vaultEntryIdsOf } = await import('../src/renderer/src/store/vpnEditRequest')
    const { useVpnProfiles } = await import('../src/renderer/src/components/vpn/useVpnProfiles')
    expect(vaultEntryIdsOf(profile.spec)).toEqual(['old-entry'])

    function Pane(): React.JSX.Element {
      return <>{useVpnProfiles().dialogs}</>
    }
    useVpnEditRequest.getState().request('p1')
    render(<Pane />)
    expect(await screen.findByRole('button', { name: 'Edit configuration' })).toBeTruthy()
    expect(useVpnEditRequest.getState().profileId).toBeNull()
  })
})
