// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { AgentPanel } from '../src/renderer/src/components/sshAgent/AgentPanel'
import { AgentApprovalWatcher } from '../src/renderer/src/components/sshAgent/AgentApprovalWatcher'
import { useApp } from '../src/renderer/src/store/app'
import { stubBridge } from './setup/renderer'
import type { AgentApprovalRequest, AgentRule } from '../src/shared/sshAgentHost'

/**
 * What the user sees of "Always": the list in Settings, SSH, and the two
 * buttons in the key prompt.
 */

const GITHUB = 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU'
const rule: AgentRule = {
  id: 'r1',
  entryId: 'v-1',
  keyName: 'Github PMSeba',
  keyFingerprint: 'SHA256:key',
  destination: GITHUB,
  destinationName: 'github.com',
  forwarded: true,
  via: { id: 'api-01.internal:22', label: 'deploy@api-01.internal' },
  decision: 'allow',
  createdAt: 0
}

const removeRule = vi.fn(async () => [])
const resolve = vi.fn(async () => true)

function bridge(pending: AgentApprovalRequest[] = []): void {
  stubBridge({
    sshAgent: {
      status: async () => ({ running: false, identities: 0 }),
      identities: async () => [],
      rules: async () => [rule],
      grants: async () => [{ entryId: 'v-2', keyName: 'Deploy key', scope: 'session' }],
      removeRule,
      revokeGrant: async () => [],
      resolve,
      pending: async () => pending,
      onApprovalEvent: () => () => {}
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  useApp.setState({
    settings: { sshAgent: { enabled: false } },
    servers: [{ id: 's1', name: 'api-01', host: 'api-01.internal', port: 22 }]
  } as never)
})

describe('Settings, SSH: what was answered Always', () => {
  it('lists each rule with its key, host and server, and removes one', async () => {
    bridge()
    render(<AgentPanel />)
    expect(await screen.findByText('Github PMSeba')).toBeTruthy()
    expect(screen.getByText(/to github\.com from api-01/)).toBeTruthy()
    expect(screen.getByText('Deploy key')).toBeTruthy()
    expect(screen.getByText(/until the vault locks/)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0])
    await waitFor(() => expect(removeRule).toHaveBeenCalledWith('r1'))
  })
})

describe('the key prompt', () => {
  const forwarded: AgentApprovalRequest = {
    id: 'p1',
    identity: { entryId: 'v-1', name: 'Github PMSeba', publicKeyBase64: '', keyType: 'ssh-ed25519', fingerprint: 'SHA256:key' },
    destination: { hostKeyFingerprint: GITHUB, forwarded: true },
    destinationName: 'github.com',
    via: { id: 'api-01.internal:22', label: 'deploy@api-01.internal' },
    canAlwaysAllow: true,
    requestedAt: 0
  }

  it('names the host and the server, and drops answers a forwarded request cannot keep', async () => {
    bridge([forwarded])
    render(<AgentApprovalWatcher />)
    expect(await screen.findByText('github.com')).toBeTruthy()
    expect(screen.getByText('api-01')).toBeTruthy()
    expect(screen.queryByText('Allow for a while')).toBeNull()
    expect(screen.queryByText('Allow until the vault locks')).toBeNull()
    expect(screen.getByText('Always allow')).toBeTruthy()
  })

  it('sends Always refuse as a refusal to remember', async () => {
    bridge([forwarded])
    render(<AgentApprovalWatcher />)
    fireEvent.click(await screen.findByText('Always refuse'))
    expect(resolve).toHaveBeenCalledWith('p1', { allow: false, always: true })
  })

  it('cannot offer Always allow where main says it cannot be kept', async () => {
    bridge([{ ...forwarded, via: undefined, canAlwaysAllow: false }])
    render(<AgentApprovalWatcher />)
    const btn = (await screen.findByText('Always allow')).closest('button')!
    expect(btn.disabled).toBe(true)
  })
})
