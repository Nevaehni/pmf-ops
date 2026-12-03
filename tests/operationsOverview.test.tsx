// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { useApp } from '../src/renderer/src/store/app'
import { openCronEdit, openMonitor, openOperations, openUnitInstall, useNav } from '../src/renderer/src/store/nav'
import { OperationsView } from '../src/renderer/src/components/operations/OperationsView'
import {
  OPERATIONS_TAB_MODULE,
  OPERATIONS_TASK_TABS,
  isOperationsTab,
  moduleForOperationsTab,
  operationsTabForModule,
  operationsTabsShown,
  resolveOperationsTab
} from '../src/renderer/src/lib/operationsTabs'
import { OPERATE_MODULE_IDS, type ModuleState } from '../src/shared/modules'

// The Operations page as a person meets it.
//
// It was reported as "hard to understand what this is even about" and, more
// precisely, as one-way: a module turned on from this page could not be turned
// off from it, because the list that offered it vanished once anything was on.
// What is pinned here is the fix: an Overview that is always there, says what
// each operation is for, and carries the switch both ways; and tabs named by
// task, so "edit a crontab" is not two levels down under Jobs.

const setModules = (m: ModuleState): void => {
  useApp.setState({ settings: { ...useApp.getState().settings, modules: m } })
}

function View(): React.JSX.Element {
  const modules = useApp((s) => s.settings.modules)
  return <OperationsView servers={[]} modules={modules} hidden={false} />
}

describe('operations tabs, as pure logic', () => {
  it('gives every task tab exactly one operate module', () => {
    for (const tab of OPERATIONS_TASK_TABS) {
      expect(OPERATE_MODULE_IDS).toContain(OPERATIONS_TAB_MODULE[tab])
    }
    // Every operate module but the CI/CD trigger, whose buttons live on the
    // CI/CD page, has at least one tab.
    for (const id of OPERATE_MODULE_IDS.filter((m) => m !== 'cicdTrigger')) {
      expect(Object.values(OPERATIONS_TAB_MODULE)).toContain(id)
    }
  })

  it('always shows the Overview, then one tab per task whose module is on', () => {
    expect(operationsTabsShown({})).toEqual(['overview'])
    expect(operationsTabsShown({ jobs: true })).toEqual(['overview', 'jobs', 'schedule', 'install'])
    expect(operationsTabsShown({ keyRevoke: true, broadcast: true })).toEqual([
      'overview',
      'broadcast',
      'keyRevoke'
    ])
  })

  it('lands a request for a switched-off tab on the Overview, and says which module it wanted', () => {
    expect(resolveOperationsTab('schedule', {})).toBe('overview')
    expect(resolveOperationsTab('schedule', { jobs: true })).toBe('schedule')
    expect(resolveOperationsTab('overview', {})).toBe('overview')
    expect(moduleForOperationsTab('install')).toBe('jobs')
    expect(moduleForOperationsTab('overview')).toBeNull()
  })

  it('sends the CI/CD trigger to the Overview, the only place it has here', () => {
    expect(operationsTabForModule('cicdTrigger')).toBe('overview')
    expect(operationsTabForModule('patch')).toBe('patch')
  })

  it('recognises its own tab ids and nothing else', () => {
    expect(isOperationsTab('schedule')).toBe(true)
    expect(isOperationsTab('overview')).toBe(true)
    expect(isOperationsTab('cron')).toBe(false)
    expect(isOperationsTab('cicdTrigger')).toBe(false)
  })
})

describe('navigation into Operations', () => {
  it('opens on the Overview by default', () => {
    expect(useNav.getState().operationsTab).toBe('overview')
  })

  it('opens the crontab editor and the unit installer on their own tabs', () => {
    openCronEdit({ serverId: 's1', schedule: '0 3 * * *', command: 'true' })
    expect(useNav.getState().operationsTab).toBe('schedule')
    expect(useNav.getState().operationsJump).toMatchObject({ kind: 'cron-edit', serverId: 's1' })
    openUnitInstall('s2')
    expect(useNav.getState().operationsTab).toBe('install')
    expect(useNav.getState().fleetRail).toBe('operations')
  })

  it('sends "Start a build" to the CI/CD page when both modules are on', () => {
    setModules({ cicd: true, cicdTrigger: true })
    openMonitor('cicdTrigger')
    expect(useNav.getState().fleetRail).toBe('monitor')
    expect(useNav.getState().monitorTab).toBe('cicd')
  })

  it('sends it to the Overview, where its switch is, when either is off', () => {
    setModules({ cicd: false, cicdTrigger: true })
    openOperations('cicdTrigger')
    expect(useNav.getState().fleetRail).toBe('operations')
    expect(useNav.getState().operationsTab).toBe('overview')
  })
})

describe('the Overview', () => {
  it('says what the page is for and lists every operation, even with all of them off', () => {
    stubBridge({})
    setModules({})
    render(<View />)
    expect(screen.getByText(/make changes on your servers/i)).toBeTruthy()
    for (const id of OPERATE_MODULE_IDS) {
      const card = screen.getByTestId(`ops-op-${id}`)
      expect(within(card).getByTestId(`ops-op-state-${id}`).textContent).toBe('Off')
      // Every card has its first action.
      expect(within(card).getByRole('button', { name: /turn on/i })).toBeTruthy()
    }
    // And only the Overview tab, since nothing else is on.
    expect(screen.getAllByRole('tab').map((b) => b.textContent)).toEqual(['Overview'])
  })

  it('turns an operation on AND off again from the same card', async () => {
    stubBridge({})
    setModules({})
    render(<View />)

    await userEvent.click(screen.getByTestId('ops-on-jobs'))
    expect(useApp.getState().settings.modules.jobs).toBe(true)
    const card = screen.getByTestId('ops-op-jobs')
    expect(within(card).getByTestId('ops-op-state-jobs').textContent).toBe('On')
    // Its three tasks are now tabs, named by what they do.
    expect(screen.getAllByRole('tab').map((b) => b.textContent)).toEqual([
      'Overview',
      'Jobs',
      'Schedules',
      'Services'
    ])
    // The off switch is right where the on switch was. This is the report.
    const sw = within(card).getByRole('switch', { name: /turn off jobs/i })
    expect(sw.getAttribute('aria-checked')).toBe('true')
    await userEvent.click(sw)
    expect(useApp.getState().settings.modules.jobs).toBe(false)
    expect(within(card).getByTestId('ops-op-state-jobs').textContent).toBe('Off')
    expect(screen.getAllByRole('tab').map((b) => b.textContent)).toEqual(['Overview'])
    // And the same switch turns it back on.
    await userEvent.click(within(card).getByRole('switch', { name: /turn on jobs/i }))
    expect(useApp.getState().settings.modules.jobs).toBe(true)
  })

  it('opens a task from its card', async () => {
    stubBridge({})
    setModules({ jobs: true })
    render(<View />)
    await userEvent.click(within(screen.getByTestId('ops-op-jobs')).getByRole('button', { name: /change a schedule/i }))
    expect(useNav.getState().operationsTab).toBe('schedule')
    expect(screen.getByTestId('ops-tab-schedule').getAttribute('aria-selected')).toBe('true')
  })

  it('names the operation a pointer asked for when it is off, and turns it on in place', async () => {
    stubBridge({})
    setModules({})
    useNav.setState({ operationsTab: 'schedule' })
    render(<View />)

    const note = screen.getByTestId('ops-tab-off')
    expect(note.textContent).toMatch(/Jobs/)
    expect(screen.getByTestId('ops-op-jobs').className).toMatch(/is-asked/)
    await userEvent.click(within(note).getByRole('button', { name: /turn on/i }))
    expect(useApp.getState().settings.modules.jobs).toBe(true)
    // And it lands where it was sent.
    expect(screen.getByTestId('ops-tab-schedule').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByTestId('ops-tab-off')).toBeNull()
  })

  it('offers to turn CI/CD on when the build buttons would have nowhere to appear', async () => {
    stubBridge({})
    setModules({ cicdTrigger: true, cicd: false })
    render(<View />)
    const card = screen.getByTestId('ops-op-cicdTrigger')
    await userEvent.click(within(card).getByRole('button', { name: /turn on ci\/cd/i }))
    expect(useApp.getState().settings.modules.cicd).toBe(true)
    expect(within(card).getByRole('button', { name: /open ci\/cd/i })).toBeTruthy()
  })
})
