// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { DockerPanel } from '../src/renderer/src/components/docker/DockerPanel'
import { KubernetesPanel } from '../src/renderer/src/components/kubernetes/KubernetesPanel'
import { ContainersHeader } from '../src/renderer/src/components/containers/ContainersHeader'
import { ContainersSidebar } from '../src/renderer/src/components/containers/ContainersSidebar'
import { Sidebar } from '../src/renderer/src/components/layout/Sidebar'
import { useApp } from '../src/renderer/src/store/app'
import { openMonitor, useNav } from '../src/renderer/src/store/nav'
import {
  CONTAINER_PREFS_KEY,
  parseContainerPrefs,
  useContainers
} from '../src/renderer/src/store/containers'
import {
  containersRailTarget,
  dockerExitCode,
  dockerHealthOf,
  dockerStateLabel,
  dockerTone,
  enabledContainerModes,
  filterRows,
  isContainerMode,
  podAge,
  podTone,
  summariseTones
} from '../src/renderer/src/lib/containers'
import { defaultModuleState } from '../src/shared/modules'
import type { Server } from '../src/renderer/src/types'

/**
 * The Containers page: Docker and Kubernetes merged into one destination.
 *
 * What this file pins, because each is a way the merge could quietly break:
 *
 *  1. Every old pointer still lands. The mode IS the monitor tab, so
 *     `openMonitor('docker')` and `openMonitor('kubernetes')` — the palette,
 *     navigation history, the onboarding tips — open Containers in that mode.
 *  2. One colour vocabulary for both runtimes, and a container that finished
 *     its job is not painted as a failure.
 *  3. The host, context and namespace are remembered, survive a bad stored
 *     value, and a remembered host is read without a click when the page is
 *     shown — but a host nobody chose is never dialled on its own.
 */

const server = (id: string, name: string): Server =>
  ({
    id,
    workspaceId: 'ws-default',
    folderId: null,
    name,
    host: `${id}.example.internal`,
    port: 22,
    username: 'ops',
    auth: 'key',
    status: 'online',
    tags: [],
    favorite: false,
    os: 'linux',
    route: [],
    vpnProfileId: null
  }) as Server

const ALPHA = server('srv-alpha', 'alpha')
const BRAVO = server('srv-bravo', 'bravo')

const DOCKER_OK = {
  ok: true,
  version: '27.3.1',
  composeLabels: 'read',
  containers: [
    {
      id: 'a'.repeat(64),
      shortId: 'aaaaaaaaaaaa',
      name: 'api',
      image: 'acme/api:1',
      state: 'running',
      status: 'Up 2 days (healthy)',
      ports: '',
      createdAt: '2026-01-01'
    },
    {
      id: 'b'.repeat(64),
      shortId: 'bbbbbbbbbbbb',
      name: 'migrate',
      image: 'acme/api:1',
      state: 'exited',
      status: 'Exited (0) 2 days ago',
      ports: '',
      createdAt: '2026-01-01'
    },
    {
      id: 'c'.repeat(64),
      shortId: 'cccccccccccc',
      name: 'worker',
      image: 'acme/api:1',
      state: 'running',
      status: 'Up 1 minute (unhealthy)',
      ports: '',
      createdAt: '2026-01-01'
    }
  ]
}

beforeEach(() => {
  useApp.setState((st) => ({
    servers: [ALPHA, BRAVO],
    settings: { ...st.settings, modules: defaultModuleState() }
  }))
})

// ---------------------------------------------------------------------------

describe('one status vocabulary for both runtimes', () => {
  it('reads docker health off the status line', () => {
    expect(dockerHealthOf('Up 2 days (healthy)')).toBe('healthy')
    expect(dockerHealthOf('Up 5 seconds (health: starting)')).toBe('starting')
    expect(dockerHealthOf('Up 3 hours (unhealthy)')).toBe('unhealthy')
    expect(dockerHealthOf('Up 3 hours')).toBeNull()
    expect(dockerExitCode('Exited (137) 3 minutes ago')).toBe(137)
    expect(dockerExitCode('Up 3 hours')).toBeNull()
  })

  it('does not paint a container that exited 0 as a failure', () => {
    // The one-shot migration that did its job used to be the reddest row.
    expect(dockerTone({ state: 'exited', status: 'Exited (0) 2 days ago' })).toBe('idle')
    expect(dockerTone({ state: 'exited', status: 'Exited (1) 2 days ago' })).toBe('danger')
    // An exit nobody reported is not success.
    expect(dockerTone({ state: 'exited', status: 'Exited' })).toBe('danger')
  })

  it('colours running containers by their health', () => {
    expect(dockerTone({ state: 'running', status: 'Up 2 days (healthy)' })).toBe('ok')
    expect(dockerTone({ state: 'running', status: 'Up 2 days' })).toBe('ok')
    expect(dockerTone({ state: 'running', status: 'Up 2 days (unhealthy)' })).toBe('danger')
    expect(dockerTone({ state: 'running', status: 'Up 2 s (health: starting)' })).toBe('warn')
    expect(dockerTone({ state: 'restarting', status: 'Restarting (1) 3 s ago' })).toBe('danger')
    expect(dockerTone({ state: 'paused', status: 'Up 2 days (Paused)' })).toBe('warn')
    expect(dockerTone({ state: 'created', status: 'Created' })).toBe('idle')
  })

  it('says unhealthy on the chip rather than running', () => {
    expect(dockerStateLabel({ state: 'running', status: 'Up 1 m (unhealthy)' })).toBe('unhealthy')
    expect(dockerStateLabel({ state: 'running', status: 'Up 1 m (healthy)' })).toBe('running')
  })

  it('colours pods the same way', () => {
    expect(podTone({ status: 'Running', ready: '2/2' })).toBe('ok')
    expect(podTone({ status: 'Running', ready: '1/2' })).toBe('warn')
    expect(podTone({ status: 'Pending', ready: '0/1' })).toBe('warn')
    expect(podTone({ status: 'CrashLoopBackOff', ready: '0/1' })).toBe('danger')
    expect(podTone({ status: 'ImagePullBackOff', ready: '0/1' })).toBe('danger')
    expect(podTone({ status: 'OOMKilled', ready: '0/1' })).toBe('danger')
    expect(podTone({ status: 'Completed', ready: '0/1' })).toBe('idle')
  })

  it('prints a pod age the way kubectl does, not as a timestamp', () => {
    const now = Date.parse('2026-10-01T12:00:00Z')
    expect(podAge('2026-10-01T11:59:20Z', now)).toBe('40s')
    expect(podAge('2026-10-01T11:00:00Z', now)).toBe('60m')
    expect(podAge('2026-10-01T02:00:00Z', now)).toBe('10h')
    expect(podAge('2026-09-27T09:14:02Z', now)).toBe('4d')
    expect(podAge('', now)).toBe('-')
    expect(podAge('5d', now)).toBe('5d')
  })

  it('counts what needs attention and filters to it', () => {
    const tones = DOCKER_OK.containers.map(dockerTone)
    expect(summariseTones(tones)).toEqual({ total: 3, ok: 1, attention: 1, idle: 1 })
    const rows = filterRows(DOCKER_OK.containers, {
      filter: 'attention',
      query: '',
      tone: dockerTone,
      text: (c) => c.name
    })
    expect(rows.map((c) => c.name)).toEqual(['worker'])
  })

  it('matches every search term, in any order', () => {
    const pods = [
      { name: 'api-1', namespace: 'prod' },
      { name: 'api-1', namespace: 'staging' },
      { name: 'web-1', namespace: 'prod' }
    ]
    const hit = filterRows(pods, {
      filter: 'all',
      query: 'PROD api',
      tone: () => 'ok',
      text: (p) => `${p.namespace} ${p.name}`
    })
    expect(hit).toEqual([{ name: 'api-1', namespace: 'prod' }])
  })
})

// ---------------------------------------------------------------------------

describe('one rail button, two modes', () => {
  it('treats exactly the two module ids as modes', () => {
    expect(isContainerMode('docker')).toBe(true)
    expect(isContainerMode('kubernetes')).toBe(true)
    expect(isContainerMode('cicd')).toBe(false)
    expect(isContainerMode('containers')).toBe(false)
  })

  it('stays on the mode on screen, else the one last used, else the first one on', () => {
    expect(containersRailTarget('kubernetes', 'docker', ['docker', 'kubernetes'])).toBe('kubernetes')
    expect(containersRailTarget('overview', 'kubernetes', ['docker', 'kubernetes'])).toBe('kubernetes')
    expect(containersRailTarget('overview', null, ['docker', 'kubernetes'])).toBe('docker')
    // A remembered mode whose module was since switched off is not a target.
    expect(containersRailTarget('overview', 'docker', ['kubernetes'])).toBe('kubernetes')
    expect(containersRailTarget('docker', 'docker', ['kubernetes'])).toBe('kubernetes')
    expect(containersRailTarget('overview', 'docker', [])).toBeNull()
  })

  it('offers only the modes whose module is on', () => {
    expect(enabledContainerModes({ docker: true, kubernetes: false })).toEqual(['docker'])
    expect(enabledContainerModes(undefined)).toEqual([])
  })

  it('still lands old pointers on the right mode', () => {
    // The palette's "Docker" and "Kubernetes" entries, navigation history and
    // the onboarding tips all call this with the old page id.
    openMonitor('kubernetes')
    expect(useNav.getState().monitorTab).toBe('kubernetes')
    expect(useNav.getState().fleetRail).toBe('monitor')
    expect(useApp.getState().activity).toBe('monitor')
  })
})

describe('the page header', () => {
  it('names the page, says what it is for, and switches mode by navigating', async () => {
    useNav.setState({ monitorTab: 'docker', fleetRail: 'monitor' })
    render(<ContainersHeader mode="docker" />)
    expect(screen.getByRole('heading', { name: 'Containers' })).toBeTruthy()
    expect(screen.getByText(/Docker and Kubernetes/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Docker/ }).getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(screen.getByRole('button', { name: /Kubernetes/ }))
    expect(useNav.getState().monitorTab).toBe('kubernetes')
  })

  it('remembers the mode on screen for the rail button', () => {
    render(<ContainersHeader mode="kubernetes" />)
    expect(useContainers.getState().mode).toBe('kubernetes')
  })

  it('turns a switched-off mode on from the page itself', async () => {
    useApp.setState((st) => ({
      settings: { ...st.settings, modules: { ...st.settings.modules, kubernetes: false } }
    }))
    render(<ContainersHeader mode="docker" />)
    expect(screen.queryByRole('button', { name: /^Kubernetes/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Turn on Kubernetes/ }))
    expect(useApp.getState().settings.modules?.kubernetes).toBe(true)
    expect(useNav.getState().monitorTab).toBe('kubernetes')
  })
})

describe('the sidebar on the Containers page', () => {
  it('is titled Containers in either mode, and lists hosts rather than leaving the page', async () => {
    useApp.setState({ activity: 'monitor', sidebarCollapsed: false })
    useNav.setState({ monitorTab: 'kubernetes', fleetRail: 'monitor' })
    render(<Sidebar />)
    expect(screen.getByText('Containers')).toBeTruthy()
    await userEvent.click(screen.getByRole('option', { name: /bravo/ }))
    expect(useContainers.getState().k8sHost).toBe('srv-bravo')
    // Still here: choosing a host is not a trip to its terminal.
    expect(useApp.getState().activity).toBe('monitor')
  })

  it('highlights the host the panel resolves to', () => {
    render(<ContainersSidebar mode="docker" />)
    // Nothing stored: the panels' default, which is the first saved server.
    expect(screen.getByRole('option', { name: /alpha/ }).getAttribute('aria-selected')).toBe('true')
  })
})

// ---------------------------------------------------------------------------

describe('remembered choices', () => {
  it('parses what was stored and ignores what it does not recognise', () => {
    expect(parseContainerPrefs(null)).toEqual({
      mode: null,
      dockerHost: '',
      k8sHost: '',
      k8sContext: '',
      k8sNamespace: ''
    })
    expect(parseContainerPrefs('{not json').dockerHost).toBe('')
    expect(parseContainerPrefs('"a string"').dockerHost).toBe('')
    expect(
      parseContainerPrefs(
        JSON.stringify({ mode: 'containers', dockerHost: 'srv-a', k8sHost: 3, k8sContext: 'prod', extra: 1 })
      )
    ).toEqual({ mode: null, dockerHost: 'srv-a', k8sHost: '', k8sContext: 'prod', k8sNamespace: '' })
  })

  it('writes every change through to storage', () => {
    useContainers.getState().setDockerHost('srv-bravo')
    useContainers.getState().setK8sHost('srv-alpha')
    useContainers.getState().setK8sContext('prod')
    useContainers.getState().setK8sNamespace('acme')
    expect(parseContainerPrefs(localStorage.getItem(CONTAINER_PREFS_KEY))).toMatchObject({
      dockerHost: 'srv-bravo',
      k8sHost: 'srv-alpha',
      k8sContext: 'prod',
      k8sNamespace: 'acme'
    })
  })

  it('forgets the context and namespace with the host they belong to', () => {
    useContainers.setState({ k8sHost: 'srv-alpha', k8sContext: 'prod', k8sNamespace: 'acme' })
    useContainers.getState().setK8sContext('staging')
    expect(useContainers.getState().k8sNamespace).toBe('')
    useContainers.setState({ k8sNamespace: 'acme' })
    useContainers.getState().setK8sHost('srv-bravo')
    expect(useContainers.getState()).toMatchObject({ k8sContext: '', k8sNamespace: '' })
  })
})

describe('Docker: fewer clicks to the list', () => {
  const stub = (): ReturnType<typeof vi.fn> => {
    const list = vi.fn(async () => DOCKER_OK)
    stubBridge({ docker: { list } })
    return list
  }

  it('reads a remembered host as soon as the page is shown', async () => {
    const list = stub()
    useContainers.setState({ dockerHost: 'srv-bravo' })
    render(<DockerPanel servers={[ALPHA, BRAVO]} active />)
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    expect(list.mock.calls[0][0]).toMatchObject({ serverId: 'srv-bravo' })
    await screen.findByText('worker')
  })

  it('does not dial a host nobody chose', () => {
    const list = stub()
    render(<DockerPanel servers={[ALPHA, BRAVO]} active />)
    expect(list).not.toHaveBeenCalled()
    expect(screen.getByText(/Nothing has been read yet/)).toBeTruthy()
  })

  it('does not read while the page is not on screen', () => {
    const list = stub()
    useContainers.setState({ dockerHost: 'srv-bravo' })
    render(<DockerPanel servers={[ALPHA, BRAVO]} />)
    expect(list).not.toHaveBeenCalled()
  })

  it('remembers the host it read, and reads once', async () => {
    const list = stub()
    render(<DockerPanel servers={[ALPHA, BRAVO]} />)
    await userEvent.click(screen.getByRole('button', { name: /Read containers/ }))
    await screen.findByText('worker')
    expect(useContainers.getState().dockerHost).toBe('srv-alpha')
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('reads the host picked in the sidebar, in one click', async () => {
    const list = stub()
    render(
      <>
        <ContainersSidebar mode="docker" />
        <DockerPanel servers={[ALPHA, BRAVO]} />
      </>
    )
    const hosts = screen.getByRole('listbox', { name: 'Hosts' })
    await userEvent.click(within(hosts).getByRole('option', { name: /bravo/ }))
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    expect(list.mock.calls[0][0]).toMatchObject({ serverId: 'srv-bravo' })
  })

  it('shows status at a glance and filters to what needs attention', async () => {
    stub()
    render(<DockerPanel servers={[ALPHA]} />)
    await userEvent.click(screen.getByRole('button', { name: /Read containers/ }))
    await screen.findByText('worker')
    expect(screen.getByText('1 healthy · 1 stopped or finished')).toBeTruthy()
    // The unhealthy container says so on its chip, not "running".
    expect(screen.getByText('unhealthy').className).toContain('danger')
    expect(screen.getByText('exited').className).not.toContain('danger')
    await userEvent.click(screen.getByRole('radio', { name: /Needs attention/ }))
    expect(screen.queryByText('api')).toBeNull()
    expect(screen.getByText('worker')).toBeTruthy()
  })

  it('puts logs, shell and restart on every running row, in that order', async () => {
    stub()
    render(<DockerPanel servers={[ALPHA]} />)
    await userEvent.click(screen.getByRole('button', { name: /Read containers/ }))
    const name = await screen.findByText('worker')
    const actions = [...name.closest('.ct-row')!.querySelectorAll('.ct-actions button')].map(
      (b) => b.getAttribute('title') ?? ''
    )
    expect(actions[0]).toMatch(/^Logs for worker/)
    expect(actions[1]).toMatch(/^Open a shell in worker/)
    expect(actions[2]).toMatch(/^Restart worker/)
  })

  it('says what to do when the host has no Docker', async () => {
    stubBridge({
      docker: {
        list: vi.fn(async () => ({ ok: false, reason: 'not-installed', detail: 'sh: docker: not found' })),
        canSudo: vi.fn(async () => false)
      }
    })
    render(<DockerPanel servers={[ALPHA]} />)
    await userEvent.click(screen.getByRole('button', { name: /Read containers/ }))
    await screen.findByText('No Docker on alpha')
    expect(screen.getByText(/Install Docker Engine on that host/)).toBeTruthy()
    expect(screen.getByText('sh: docker: not found')).toBeTruthy()
  })
})

describe('Kubernetes: remembered context and namespace', () => {
  const OK = {
    ok: true,
    version: 'v1.31.2',
    contexts: [
      { name: 'prod', current: true },
      { name: 'staging', current: false }
    ],
    currentContext: 'prod',
    namespaces: ['acme', 'kube-system'],
    pods: [
      { namespace: 'acme', name: 'api-0', ready: '1/1', status: 'Running', restarts: 0, age: '2d', node: 'n1' },
      { namespace: 'acme', name: 'reports-0', ready: '0/1', status: 'CrashLoopBackOff', restarts: 7, age: '2d', node: 'n1' }
    ],
    allNamespaces: true,
    scopedTo: null
  }

  it('reads the remembered host on its remembered context and namespace', async () => {
    const read = vi.fn(async (_cfg: unknown, _context?: string, _namespace?: string) => OK)
    stubBridge({ k8s: { read } })
    useContainers.setState({ k8sHost: 'srv-alpha', k8sContext: 'staging', k8sNamespace: 'acme' })
    render(<KubernetesPanel servers={[ALPHA, BRAVO]} active />)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    expect(read.mock.calls[0][1]).toBe('staging')
    expect(read.mock.calls[0][2]).toBe('acme')
    await screen.findByText('reports-0')
  })

  it('forgets a remembered context the kubeconfig no longer has, and reads the current one', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        reason: 'unknown',
        detail: 'error: context "gone" does not exist',
        contexts: OK.contexts,
        currentContext: 'prod'
      })
      .mockResolvedValueOnce(OK)
    stubBridge({ k8s: { read } })
    useContainers.setState({ k8sHost: 'srv-alpha', k8sContext: 'gone' })
    render(<KubernetesPanel servers={[ALPHA]} active />)
    await screen.findByText('api-0')
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[1][1]).toBeUndefined()
    expect(useContainers.getState().k8sContext).toBe('')
  })

  it('says what to do when the host has no kube context', async () => {
    stubBridge({
      k8s: {
        read: vi.fn(async () => ({ ok: false, reason: 'no-kubeconfig', detail: 'no configuration has been provided' }))
      }
    })
    render(<KubernetesPanel servers={[ALPHA]} />)
    await userEvent.click(screen.getByRole('button', { name: /Read cluster/ }))
    await screen.findByText('No kube context on alpha')
    // The fix, not only the diagnosis.
    expect(screen.getByText(/for the account PMF Ops signs in as/)).toBeTruthy()
  })

  it('filters pods to the ones that need attention', async () => {
    stubBridge({ k8s: { read: vi.fn(async () => OK) } })
    render(<KubernetesPanel servers={[ALPHA]} />)
    await userEvent.click(screen.getByRole('button', { name: /Read cluster/ }))
    await screen.findByText('api-0')
    await userEvent.click(screen.getByRole('radio', { name: /Needs attention/ }))
    expect(screen.queryByText('api-0')).toBeNull()
    expect(screen.getByText('reports-0')).toBeTruthy()
  })
})
