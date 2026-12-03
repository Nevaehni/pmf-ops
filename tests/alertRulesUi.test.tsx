// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { AlertRulesList } from '../src/renderer/src/components/monitor/AlertRulesList'
import { AlertRuleEditor } from '../src/renderer/src/components/monitor/AlertRuleEditor'
import { MoveToGroup } from '../src/renderer/src/components/monitor/MoveToGroup'
import { useApp } from '../src/renderer/src/store/app'
import type { AlertCheckView } from '../src/shared/alertChecks'

// The Monitoring overhaul's three things a person does by hand: read and act
// on a rule in place, write a new one with a sentence that reads it back, and
// put a server in a group without having to discover drag and drop.

const SERVER = (id: string, name: string, tags: string[] = []): Record<string, unknown> => ({
  id,
  workspaceId: 'w1',
  folderId: null,
  name,
  host: `${name}.internal`,
  port: 22,
  username: 'root',
  auth: 'key',
  status: 'online',
  tags,
  favorite: false,
  os: 'Linux',
  route: [],
  vpnProfileId: null
})

const view = (over: Partial<AlertCheckView>): AlertCheckView => ({
  id: 'c1',
  workspaceId: 'w1',
  name: 'Disk filling',
  enabled: true,
  target: { kind: 'all' },
  spec: { type: 'metric', metric: 'disk', op: 'above', value: 80, forChecks: 1 },
  intervalSec: 300,
  createdAt: 0,
  updatedAt: 0,
  author: { kind: 'user' },
  needsReview: false,
  status: 'ok',
  hosts: [],
  summary: 'Alert when disk is at or above 80% on every server.',
  targetLabel: 'every server',
  targetCount: 2,
  ...over
})

let setEnabled: ReturnType<typeof vi.fn>
let remove: ReturnType<typeof vi.fn>
let create: ReturnType<typeof vi.fn>
let testDraft: ReturnType<typeof vi.fn>

beforeEach(() => {
  setEnabled = vi.fn(() => Promise.resolve({ ok: true }))
  remove = vi.fn(() => Promise.resolve(true))
  create = vi.fn((d: { name?: string }) => Promise.resolve({ ok: true, check: { name: d.name || 'new rule' } }))
  testDraft = vi.fn(() =>
    Promise.resolve({
      ok: true,
      summary: 'Would fire on 1 of 2 servers.',
      hosts: [
        { serverId: 's1', serverName: 'web-1', state: 'firing', detail: '3 new lines match', sample: ['upstream timed out'] },
        { serverId: 's2', serverName: 'db-1', state: 'ok', detail: 'no new matching lines' }
      ]
    })
  )
  stubBridge({
    notify: { show: () => {} },
    alertChecks: { list: () => Promise.resolve([]), events: () => Promise.resolve([]), setEnabled, remove, create, update: create, testDraft }
  } as never)
  useApp.setState({
    servers: [SERVER('s1', 'web-1', ['prod']), SERVER('s2', 'db-1', ['prod'])],
    workspaces: [{ id: 'w1', name: 'W', color: 'green' }],
    folders: [],
    monitorGroups: [
      { id: 'g-un', workspaceId: 'w1', name: 'Ungrouped', collapsed: false, serverIds: ['s1', 's2'], system: true },
      { id: 'g-db', workspaceId: 'w1', name: 'Databases', collapsed: false, serverIds: [] }
    ],
    activeWorkspaceId: 'w1'
  } as never)
})

describe('the rule list', () => {
  it('puts every action on the rule, in its row', async () => {
    const onEdit = vi.fn()
    render(<AlertRulesList checks={[view({})]} onEdit={onEdit} onNew={() => {}} />)
    const row = screen.getByTestId('alert-rule-row')
    expect(within(row).getByText('OK')).toBeTruthy()
    expect(within(row).getByText(/every 5 minutes/)).toBeTruthy()

    await userEvent.click(within(row).getByRole('button', { name: 'Pause Disk filling' }))
    expect(setEnabled).toHaveBeenCalledWith('c1', false)

    await userEvent.click(within(row).getByRole('button', { name: 'Edit Disk filling' }))
    expect(onEdit).toHaveBeenCalled()

    // Deleting asks once, in place.
    await userEvent.click(within(row).getByRole('button', { name: 'Delete Disk filling' }))
    expect(remove).not.toHaveBeenCalled()
    await userEvent.click(within(row).getByRole('button', { name: 'Delete rule' }))
    expect(remove).toHaveBeenCalledWith('c1')
  })

  it('holds an agent proposal for a person, and says whose it is', async () => {
    const proposal = view({
      enabled: false,
      needsReview: true,
      status: 'review',
      author: { kind: 'agent', name: 'Claude Code' },
      spec: { type: 'command', command: 'pg_isready -q', condition: { kind: 'exit-nonzero' }, timeoutSec: 20 }
    })
    render(<AlertRulesList checks={[proposal]} onEdit={() => {}} onNew={() => {}} />)
    expect(screen.getByText('Needs review')).toBeTruthy()
    expect(screen.getByText(/Proposed by Claude Code/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Resume Disk filling' }))
    expect(screen.getByRole('button', { name: 'Resume Disk filling' }).textContent).toBe('Approve and start')
    expect(setEnabled).toHaveBeenCalledWith('c1', true)
  })

  it('starts from three examples when there are no rules', async () => {
    const onNew = vi.fn()
    render(<AlertRulesList checks={[]} onEdit={() => {}} onNew={onNew} />)
    await userEvent.click(screen.getByText('A log file shows an error'))
    expect(onNew).toHaveBeenCalledWith('log')
  })
})

describe('writing a rule', () => {
  it('reads nothing back until the rule is whole, then reads it as a sentence', async () => {
    render(<AlertRuleEditor onClose={() => {}} />)
    await userEvent.click(screen.getByRole('radio', { name: /Log match/ }))
    expect(screen.getByText(/Fill in what to watch for/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Create rule' }) as HTMLButtonElement).disabled).toBe(true)

    await userEvent.type(screen.getByLabelText('Log file path or unit name'), '/var/log/nginx/error.log')
    await userEvent.type(screen.getByLabelText('Text or regex to look for'), 'upstream timed out')
    expect(screen.getByText(/\/var\/log\/nginx\/error\.log/, { selector: '.ar-preview span' })).toBeTruthy()
    expect(screen.queryByText(/Fill in what to watch for/)).toBeNull()
  })

  it('tests a draft without saving it, and saves what the sentence said', async () => {
    const onClose = vi.fn()
    render(<AlertRuleEditor onClose={onClose} preset={{ type: 'log' }} />)
    await userEvent.type(screen.getByLabelText('Log file path or unit name'), '/var/log/nginx/error.log')
    await userEvent.type(screen.getByLabelText('Text or regex to look for'), 'upstream timed out')
    await userEvent.click(screen.getByRole('radio', { name: 'Tag' }))
    await userEvent.type(screen.getByPlaceholderText('prod'), 'prod')

    await userEvent.click(screen.getByRole('button', { name: /Test now/ }))
    await waitFor(() => expect(screen.getByText('Would fire on 1 of 2 servers.')).toBeTruthy())
    expect(create).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Create rule' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const draft = create.mock.calls[0][0]
    expect(draft.target).toEqual({ kind: 'tag', tag: 'prod' })
    expect(draft.spec).toMatchObject({ type: 'log', source: 'file', target: '/var/log/nginx/error.log' })
    expect(draft.spec.match.pattern).toBe('upstream timed out')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})

describe('Move to group', () => {
  it('moves the card out of Ungrouped and into the group chosen', async () => {
    render(<MoveToGroup serverId="s1" serverName="web-1" />)
    await userEvent.click(screen.getByRole('button', { name: 'Move web-1 to a group' }))
    await userEvent.click(await screen.findByRole('button', { name: /Databases/ }))
    const groups = useApp.getState().monitorGroups
    expect(groups.find((g) => g.id === 'g-db')?.serverIds).toEqual(['s1'])
    expect(groups.find((g) => g.id === 'g-un')?.serverIds).not.toContain('s1')
  })

  it('makes a new group with the card already in it', async () => {
    render(<MoveToGroup serverId="s2" serverName="db-1" />)
    await userEvent.click(screen.getByRole('button', { name: 'Move db-1 to a group' }))
    await userEvent.type(await screen.findByLabelText('Name of a new group'), 'Primaries')
    await userEvent.click(screen.getByRole('button', { name: 'Create' }))
    const made = useApp.getState().monitorGroups.find((g) => g.name === 'Primaries')
    expect(made?.serverIds).toEqual(['s2'])
  })
})
