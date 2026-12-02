// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { VaultSidebar } from '../src/renderer/src/components/vault/VaultSidebar'
import { useVault } from '../src/renderer/src/store/vault'
import { useApp } from '../src/renderer/src/store/app'

// With several workspaces in view, the vault lists every one's entries under
// its own header, like the Connections tree, instead of "N more elsewhere".

const e = (id: string, name: string, workspaceId?: string) => ({
  id, name, workspaceId, kind: 'login', url: '', username: '', password: '', notes: '', tags: [], fields: [], createdAt: '', updatedAt: ''
})
const ws = (id: string, name: string) => ({ id, name, color: 'green', hidden: false, locked: false, hasPassword: false })

beforeEach(() => {
  stubBridge({})
  useVault.setState({ unlocked: true, stage: 'open', query: '', selectedId: null, entries: [e('a', 'prod-db', 'w1'), e('b', 'stage-db', 'w2'), e('c', 'github'), e('d', 'other-ws', 'w3')] } as never)
  useApp.setState((s) => ({ workspaces: [ws('w1', 'Prod'), ws('w2', 'Staging'), ws('w3', 'Other')], activeWorkspaceId: 'w1', unlockedWorkspaces: [], settings: { ...s.settings, workspaceView: [] } }) as never)
})

describe('the vault sidebar', () => {
  it('shows the active workspace and shared entries, and counts the rest', () => {
    render(<VaultSidebar />)
    expect(screen.getByText('prod-db')).toBeTruthy()
    expect(screen.getByText('github')).toBeTruthy()
    expect(screen.queryByText('stage-db')).toBeNull()
  })

  it('groups every workspace in view under its own header', () => {
    useApp.getState().toggleWorkspaceInView('w2')
    render(<VaultSidebar />)
    for (const name of ['prod-db', 'stage-db', 'github']) expect(screen.getByText(name)).toBeTruthy()
    expect(screen.queryByText('other-ws')).toBeNull()
    const headers = [...document.querySelectorAll('.tree-ws-label .label')].map((x) => x.textContent)
    expect(headers).toEqual(['Shared', 'Prod', 'Staging'])
  })
})
