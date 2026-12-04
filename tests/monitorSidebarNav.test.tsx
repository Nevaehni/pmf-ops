// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { MonitorSidebar } from '../src/renderer/src/components/monitor/MonitorSidebar'
import { useApp } from '../src/renderer/src/store/app'
import { useNav } from '../src/renderer/src/store/nav'
import { defaultModuleState } from '../src/shared/modules'

/**
 * Monitoring's sidebar is its navigation.
 *
 * It used to list the workspace's servers, the same list the page shows as
 * cards, and nobody could tell what it was for. It now lists the page's
 * sections, and while it is showing the page drops its own tab strip, so
 * there is one list of sections rather than the same one twice.
 */

beforeEach(() => {
  stubBridge({})
  useNav.setState({ monitorTab: 'overview', fleetRail: 'monitor', operationsTab: 'overview', monitorNavInSidebar: false })
  useApp.setState((st) => ({ settings: { ...st.settings, modules: defaultModuleState() } }))
})

describe('the Monitoring sidebar', () => {
  it('lists the sections and opens the one pressed', async () => {
    render(<MonitorSidebar />)
    expect(screen.getByText('Overview')).toBeTruthy()
    expect(screen.getByText('Alerts')).toBeTruthy()
    await userEvent.click(screen.getByText('Alerts'))
    expect(useNav.getState().monitorTab).toBe('alerts')
  })

  it('takes over from the strip while it is on screen, and gives it back when it goes', () => {
    const { unmount } = render(<MonitorSidebar />)
    expect(useNav.getState().monitorNavInSidebar).toBe(true)
    unmount()
    expect(useNav.getState().monitorNavInSidebar).toBe(false)
  })

  it('says how many checks are switched off and where to turn them on', async () => {
    render(<MonitorSidebar />)
    const more = screen.getByText(/more checks? available/)
    await userEvent.click(more)
    expect(useApp.getState().activity).toBe('settings')
  })

  it('says what a group is for where groups are made', () => {
    render(<MonitorSidebar />)
    expect(screen.getByText(/grants no access/)).toBeTruthy()
  })

  it('lists the Operations tasks on the Operations rail', async () => {
    useNav.setState({ fleetRail: 'operations' })
    render(<MonitorSidebar />)
    expect(screen.getByTestId('ops-nav-overview')).toBeTruthy()
    expect(screen.queryByText('Alerts')).toBeNull()
  })
})
