// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { defaults, type HttpTabState } from '../src/shared/apiModel'
import { useApi } from '../src/renderer/src/store/api'
import { useApp } from '../src/renderer/src/store/app'
import { useHttp } from '../src/renderer/src/store/http'
import { stubBridge } from './setup/renderer'
import { HttpSidebar } from '../src/renderer/src/components/http/HttpSidebar'
import { VariablesPopover, referencedVariables } from '../src/renderer/src/components/http/env/VariablesPopover'

describe('HttpSidebar', () => {
  it('shows New and Import, an empty state, and makes a collection ready to rename', async () => {
    render(<HttpSidebar />)
    expect(screen.getByRole('button', { name: 'Import' })).toBeTruthy()
    expect(screen.getByText('No collections yet')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'New collection' }))
    expect(useApi.getState().collections.map((c) => c.name)).toEqual(['New collection'])
    expect(document.activeElement).toBe(screen.getByLabelText('Rename New collection'))
  })

  it('switches to History, which reads main', async () => {
    const list = vi.fn(async () => [])
    stubBridge({ httpHistory: { list } })
    render(<HttpSidebar />)
    await userEvent.click(screen.getByRole('tab', { name: 'History' }))
    expect(useHttp.getState().sidebarTab).toBe('history')
    expect(await screen.findByText(/History stays on this device/)).toBeTruthy()
    expect(list).toHaveBeenCalled()
  })

  it('opens a scratch tab from + New', async () => {
    render(<HttpSidebar />)
    await userEvent.click(screen.getByRole('button', { name: 'New' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'New WebSocket' }))
    expect(useHttp.getState().tabs[0].draft?.kind).toBe('ws')
  })

  it('asks the workbench to open Import', async () => {
    render(<HttpSidebar />)
    await userEvent.click(screen.getByRole('button', { name: 'Import' }))
    expect([useHttp.getState().overlay, useHttp.getState().importTarget]).toEqual(['import', null])
  })

  it('opens Import with a file dropped on it', async () => {
    const { container } = render(<HttpSidebar />)
    const file = new File(['{"info":{"name":"x"},"item":[]}'], 'x.postman_collection.json')
    fireEvent.drop(container.firstElementChild!, { dataTransfer: { types: ['Files'], files: [file] } })
    await waitFor(() => expect(useHttp.getState().overlay).toBe('import'))
  })

  it('sorts and filters the tree from Sort and filter, and remembers the sort', async () => {
    const ws = useApp.getState().activeWorkspaceId
    const req = (id: string, name: string, method: string) => ({ ...defaults.http(), id, name, method })
    useApi.setState({
      collections: [{ ...defaults.collection(ws, 'Shop'), id: 'col_s', items: [req('r_b', 'Beta', 'POST'), req('r_a', 'Alpha', 'GET')] }]
    })
    useHttp.setState({ expanded: ['col_s'] })
    render(<HttpSidebar />)
    const names = (): string[] => screen.getAllByRole('treeitem').map((t) => t.textContent ?? '')
    expect(names()).toEqual(['Shop', 'POSTBeta', 'GETAlpha'])
    await userEvent.click(screen.getByRole('button', { name: 'Sort and filter' }))
    await userEvent.click(screen.getByRole('menuitemradio', { name: /Name/ }))
    expect(names()).toEqual(['Shop', 'GETAlpha', 'POSTBeta'])
    expect(localStorage.getItem('pmf-ops.http.treeSort')).toBe('name')
    await userEvent.click(screen.getByRole('button', { name: 'Sort and filter' }))
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: /POST/ }))
    expect(names()).toEqual(['Shop', 'POSTBeta'])
    // The filter shows as a chip that removes it.
    await userEvent.click(screen.getByRole('button', { name: 'Stop showing only POST' }))
    expect(names()).toEqual(['Shop', 'GETAlpha', 'POSTBeta'])
    localStorage.removeItem('pmf-ops.http.treeSort')
  })
})

describe('VariablesPopover', () => {
  it('lists each variable a request uses, where it resolves, and where to add a missing one', async () => {
    const ws = useApp.getState().activeWorkspaceId
    expect(referencedVariables({ url: '{{baseUrl}}/x/{{ id }}', h: '{{baseUrl}}' })).toEqual(['baseUrl', 'id'])
    useApi.getState().setGlobals(ws, [{ id: 'var_1', key: 'baseUrl', value: 'https://g.example', enabled: true }])
    // scopeChain is stream A's; stand in for it with the same layering.
    useApi.setState({
      scopeChainFor: (tab: HttpTabState) => ({
        layers: [{ scope: 'global', name: 'Globals', variables: useApi.getState().workspace.globals[tab.workspaceId] ?? [] }]
      })
    } as never)
    const tabId = useHttp.getState().openScratch('http', { ...defaults.http(), url: '{{baseUrl}}/{{token}}' })
    render(<VariablesPopover tabId={tabId} anchor={new DOMRect(0, 0, 10, 10)} onClose={() => {}} />)
    expect((screen.getByLabelText('Value of baseUrl, from global') as HTMLInputElement).value).toBe('https://g.example')
    expect(screen.getByText('Not defined. Add to:')).toBeTruthy()
    // A scratch tab has no collection to add to.
    expect(screen.queryByRole('button', { name: 'collection' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'global' }))
    expect(useApi.getState().workspace.globals[ws].map((v) => v.key)).toEqual(['baseUrl', 'token'])
  })
})

describe('Recover old data (M7)', () => {
  it('is offered only while there is pre-upgrade data, and recovers into new collections', async () => {
    const { unmount } = render(<HttpSidebar />)
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    unmount()
    const recoverLegacy = vi.fn(() => ['col_r'])
    useApi.setState({ legacy: { apiCollections: [] }, recoverLegacy } as never)
    render(<HttpSidebar />)
    await userEvent.click(screen.getByRole('button', { name: 'More' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Recover old data…' }))
    expect(recoverLegacy).toHaveBeenCalledOnce()
  })
})
