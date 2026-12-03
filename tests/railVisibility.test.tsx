// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import './setup/renderer'
import { ActivityBar } from '../src/renderer/src/components/layout/ActivityBar'
import { useApp } from '../src/renderer/src/store/app'
import { defaultModuleState } from '../src/shared/modules'
import { hiddenRailItems } from '../src/renderer/src/lib/rail'

// The first run's role decides what the rail shows; Settings › Modules changes
// it later. Hiding takes a button off the rail and nothing else.

const label = (name: RegExp): HTMLElement | null => screen.queryByRole('button', { name })

beforeEach(() => {
  useApp.setState({ activity: 'connections' })
  useApp.getState().setSettings({ modules: { ...defaultModuleState(), docker: true }, hiddenRail: [] })
})

describe('the rail', () => {
  it('shows every destination when nothing is hidden', () => {
    render(<ActivityBar />)
    for (const n of [/^Connections/, /^HTTP Client/, /^Monitoring/, /^Operations/, /^Vault/, /^Chat/, /^AI & MCP/]) expect(label(n)).toBeTruthy()
  })

  it('leaves out what is hidden, and keeps Containers when Monitoring is hidden', () => {
    useApp.getState().setSettings({ hiddenRail: ['monitor', 'operations', 'http'] })
    render(<ActivityBar />)
    expect(label(/^Monitoring/)).toBeNull()
    expect(label(/^Operations/)).toBeNull()
    expect(label(/^HTTP Client/)).toBeNull()
    expect(label(/^Connections/)).toBeTruthy()
    expect(label(/^Containers/)).toBeTruthy()
  })

  it('ignores ids it does not know, from another version', () => {
    expect(hiddenRailItems(['http', 'teleport', 3, null])).toEqual(['http'])
    expect(hiddenRailItems('http')).toEqual([])
  })
})
