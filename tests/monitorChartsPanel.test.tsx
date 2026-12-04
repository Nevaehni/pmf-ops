// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { MonitorCharts, axisMax } from '../src/renderer/src/components/monitor/MonitorCharts'
import { useApp } from '../src/renderer/src/store/app'
import type { Server } from '../src/renderer/src/types'
import type { ChartData } from '../src/shared/monitorCharts'

/**
 * The Charts block on the Monitoring overview: a person picks servers, a metric
 * and a range, the chart is saved, and it is drawn from the history read.
 */

const server = (id: string, name: string): Server =>
  ({
    id,
    workspaceId: 'ws-default',
    folderId: null,
    name,
    host: `${name}.test`,
    port: 22,
    username: 'root',
    auth: 'key',
    status: 'online',
    tags: [],
    favorite: false,
    os: 'Linux',
    route: [],
    vpnProfileId: null
  }) as Server

const SERVERS = [server('a', 'web-1'), server('b', 'db-1')]
const asked: unknown[][] = []

beforeEach(() => {
  asked.length = 0
  const now = Date.now()
  stubBridge({
    monitorCharts: {
      series: (ids: string[], metric: string, range: string): Promise<ChartData> => {
        asked.push([ids, metric, range])
        return Promise.resolve({
          from: now - 3_600_000,
          to: now,
          lines: ids.map((serverId) => ({
            serverId,
            points: [
              { ts: now - 1_200_000, v: 20, max: 25 },
              { ts: now - 600_000, v: 40, max: 45 }
            ]
          }))
        })
      },
      exportCsv: () => Promise.resolve({ saved: true, rows: 3 })
    }
  } as never)
  useApp.setState((st) => ({ activeWorkspaceId: 'ws-default', settings: { ...st.settings, monitorCharts: [] } }))
})

describe('building a chart', () => {
  it('says what a chart is for before there is one', () => {
    render(<MonitorCharts servers={SERVERS} />)
    expect(screen.getByText(/pick servers, a metric and a time range/)).toBeTruthy()
  })

  it('saves what was picked, and draws a line per server', async () => {
    const { container } = render(<MonitorCharts servers={SERVERS} />)
    await userEvent.click(screen.getByText('Add chart'))
    await userEvent.selectOptions(screen.getByRole('combobox'), 'memPct')
    await userEvent.click(screen.getByText('Save'))
    const saved = useApp.getState().settings.monitorCharts ?? []
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ metric: 'memPct', range: '24h', serverIds: ['a', 'b'], workspaceId: 'ws-default' })
    await waitFor(() => expect(container.querySelectorAll('.mc-plot path')).toHaveLength(2))
    expect(asked[0]).toEqual([['a', 'b'], 'memPct', '24h'])
    // Two servers, so a legend names them: identity is never colour alone.
    expect(screen.getByText('web-1')).toBeTruthy()
    expect(screen.getByText('db-1')).toBeTruthy()
  })

  it('shows only the charts of the workspace on screen', () => {
    useApp.setState((st) => ({
      settings: {
        ...st.settings,
        monitorCharts: [{ id: 'x', workspaceId: 'other', title: 'Elsewhere', metric: 'cpu', range: '1h', serverIds: ['z'] }]
      }
    }))
    render(<MonitorCharts servers={SERVERS} />)
    expect(screen.queryByText('Elsewhere')).toBeNull()
  })
})

describe('the y axis', () => {
  it('stops percentages at 100 and rounds rates to a readable top', () => {
    expect(axisMax('cpu', 37)).toBe(40)
    expect(axisMax('cpu', 99.5)).toBe(100)
    expect(axisMax('netRx', 3_400)).toBe(5_000)
    expect(axisMax('netRx', 0)).toBe(1024)
  })
})
