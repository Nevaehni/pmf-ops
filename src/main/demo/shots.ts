import type { Page, Shot } from './capture'
import { raiseDemoApproval } from './seed'

/**
 * The site's screenshots, in the order the capture walks them.
 *
 * Everything is found the way a person finds it -- by the words on screen --
 * so a restyle does not break the walk; a renamed button does, and says which.
 */

/** Click an activity-bar section by the start of its label. */
async function section(p: Page, label: string): Promise<void> {
  const ok = await p.js<boolean>(`(() => {
    const b = [...document.querySelectorAll('button.activity-btn')].find((e) => (e.getAttribute('aria-label') || '').startsWith(${JSON.stringify(label)}))
    if (b) b.click()
    return !!b
  })()`)
  if (!ok) throw new Error(`no activity-bar section "${label}"`)
  await p.sleep(900)
}

/**
 * Click the thing that reads `text`. Controls win over prose: "Read containers"
 * is both a button and a bold phrase in the help text beside it, and the help
 * text is the later, deeper match.
 */
async function tap(p: Page, text: string, scope = 'body', startsWith = false): Promise<void> {
  const ok = await p.js<boolean>(`(() => {
    const t = ${JSON.stringify(text)}
    const hit = (e) => { const s = (e.textContent || '').trim(); return ${startsWith} ? s.startsWith(t) : s === t }
    const all = [...document.querySelector(${JSON.stringify(scope)}).querySelectorAll('*')]
      .filter((e) => e.getBoundingClientRect().width > 0 && hit(e))
    const ctl = 'button, a, [role="tab"], [role="treeitem"], [role="option"], li, [tabindex]'
    const el = all.filter((e) => e.closest(ctl)).pop() || all.pop()
    if (el) (el.closest(ctl) || el).click()
    return !!el
  })()`)
  if (!ok) throw new Error(`nothing on screen reads "${text}"`)
  await p.sleep(700)
}

/** Type into whatever has focus, a line at a time, pressing Enter after each. */
async function typeLines(p: Page, lines: string[]): Promise<void> {
  for (const line of lines) {
    await p.text(line)
    await p.key('Return')
    await p.sleep(600)
  }
}


/**
 * Open a Monitoring section by its label: from the sidebar, which is the
 * navigation while it is showing, or else from the strip or behind `More`.
 * Scrolls the page back to the top so every section is framed the same way.
 */
async function monitorTab(p: Page, label: string): Promise<void> {
  // A tab behind More is only in the DOM once the menu has rendered, so the
  // menu is opened in one step and the tab looked for in the next.
  const click = (orMore: boolean): Promise<string> =>
    p.js<string>(`(() => {
      const t = ${JSON.stringify(label)}
      const row = [...document.querySelectorAll('.sidebar nav .tree-row')].find((x) =>
        (x.querySelector('.label')?.textContent || '').trim().startsWith(t)
      )
      if (row) {
        row.click()
        document.querySelector('.content')?.scrollTo(0, 0)
        return 'tab'
      }
      const strip = document.querySelector('.monitor-strip')
      if (!strip) return 'none'
      const b = [...strip.querySelectorAll('button')].find((x) => (x.textContent || '').trim().startsWith(t))
      if (b) {
        b.click()
        document.querySelector('.content')?.scrollTo(0, 0)
        return 'tab'
      }
      if (!${orMore}) return 'none'
      const more = [...strip.querySelectorAll('button')].find((x) => (x.textContent || '').trim().startsWith('More'))
      more?.click()
      return more ? 'more' : 'none'
    })()`)
  let r = await click(true)
  if (r === 'more') {
    await p.sleep(300)
    r = await click(false)
  }
  if (r !== 'tab') throw new Error(`no Monitoring tab "${label}"`)
  await p.sleep(1_200)
}

/** Click a button by its visible text, inside `scope`. */
async function clickText(p: Page, scope: string, text: string): Promise<void> {
  const ok = await p.js<boolean>(`(() => {
    const root = document.querySelector(${JSON.stringify(scope)}) || document
    const b = [...root.querySelectorAll('button, [role=tab]')].find((x) => (x.textContent || '').trim().startsWith(${JSON.stringify(text)}))
    if (b) b.click()
    return !!b
  })()`)
  if (!ok) throw new Error(`no button "${text}"`)
  await p.sleep(900)
}

/** One shot per Monitoring tab, so a change to the destination can be seen whole. */
const MONITOR_TABS: [string, string][] = [
  ['monitor-alerts', 'Alerts'],
  ['monitor-logs', 'Live log tailing'],
  ['monitor-checks', 'Service checks'],
  ['monitor-search', 'Fleet-wide search'],
  ['monitor-inventory', 'Inventory'],
  ['monitor-capacity', 'Capacity'],
  ['monitor-drift', 'Configuration drift'],
  ['monitor-access', 'Fleet keys'],
  ['monitor-cron', 'Scheduled jobs'],
  ['monitor-services', 'Server services'],
  ['monitor-changelog', 'Change log'],
  ['monitor-net', 'Network tools'],
  ['monitor-overview', 'Overview']
]

const MONITOR_SHOTS: Shot[] = [
  ...MONITOR_TABS.map(([name, label]): Shot => ({
    name,
    async run(p) {
      await section(p, 'Monitoring')
      await monitorTab(p, label)
    }
  })),
  {
    name: 'monitor-alert-rules',
    async run(p) {
      await section(p, 'Monitoring')
      await monitorTab(p, 'Alerts')
      await clickText(p, '.content', 'Alert rules')
    }
  },
  {
    name: 'monitor-alert-editor',
    async run(p) {
      await section(p, 'Monitoring')
      await monitorTab(p, 'Alerts')
      await clickText(p, '.content', 'New alert rule')
      await clickText(p, '.modal', 'Log match')
    }
  },
  {
    name: 'monitor-automations',
    async run(p) {
      // The editor shot leaves its dialog open.
      await p.js<boolean>(`(() => {
        const x = document.querySelector('.modal .close')
        if (x) x.click()
        return !!x
      })()`)
      await p.sleep(300)
      await section(p, 'Monitoring')
      await monitorTab(p, 'Alerts')
      await clickText(p, '.content', 'Automations')
    }
  },
  {
    name: 'monitor-move-group',
    async run(p) {
      await section(p, 'Monitoring')
      await monitorTab(p, 'Overview')
      const ok = await p.js<boolean>(`(() => {
        const b = document.querySelector('.mg-move')
        if (b) b.click()
        return !!b
      })()`)
      if (!ok) throw new Error('no Move to group button')
      await p.sleep(700)
    }
  }
]

export const SHOTS: Shot[] = [
  {
    name: 'fleet',
    async run(p) {
      await section(p, 'Monitoring')
      // Long enough for every card's sparkline to fill with a real history.
      await p.sleep(45_000)
    }
  },
  {
    name: 'posture',
    async run(p) {
      await section(p, 'Monitoring')
      await monitorTab(p, 'Security posture')
      await tap(p, 'Check now')
      await p.sleep(8_000)
    }
  },
  ...MONITOR_SHOTS,
  {
    name: 'terminal',
    async run(p) {
      await section(p, 'Connections')
      await tap(p, 'api-01', '.sidebar')
      await p.sleep(2_500)
      await p.js(`document.querySelector('.xterm-helper-textarea')?.focus()`)
      await typeLines(p, ['uptime', 'docker ps', 'systemctl status nginx --no-pager'])
    }
  },
  {
    name: 'files',
    async run(p) {
      await tap(p, 'Files')
      await p.sleep(2_000)
    }
  },
  {
    name: 'database',
    async run(p) {
      await section(p, 'Databases')
      await tap(p, 'orders (primary)', '.sidebar')
      await p.sleep(2_000)
      await tap(p, 'orders')
      await p.sleep(1_000)
      await tap(p, 'Run', 'body', true)
      await p.sleep(2_000)
    }
  },
  {
    name: 'docker',
    async run(p) {
      await section(p, 'Containers')
      await tap(p, 'Docker', '.ct-mode')
      // Choosing a host is reading it: no Read button to press after.
      await tap(p, 'api-01', '.sidebar')
      await p.sleep(3_000)
    }
  },
  {
    name: 'kubernetes',
    async run(p) {
      await section(p, 'Containers')
      await tap(p, 'Kubernetes', '.ct-mode')
      await tap(p, 'k8s-control', '.sidebar')
      await p.sleep(4_000)
    }
  },
  {
    name: 'http',
    async run(p) {
      await section(p, 'HTTP Client')
      // The URL bar is a code editor, not an <input>: focus it, then type.
      await tap(p, 'Paste a URL or a curl command')
      await p.text('https://api.example.com/v1/health')
      await tap(p, 'Send')
      await p.sleep(2_000)
    }
  },
  {
    name: 'http-collection',
    async run(p) {
      await section(p, 'HTTP Client')
      await tap(p, 'Orders API', '.sidebar')
      await tap(p, 'Orders', '.sidebar')
      await tap(p, 'Create order', '.sidebar')
      await tap(p, 'Send')
      await p.sleep(2_000)
    }
  },
  {
    name: 'http-import',
    focus: '.modal',
    async run(p) {
      await section(p, 'HTTP Client')
      await tap(p, 'Import', '.sidebar')
      await p.sleep(1_000)
    }
  },
  {
    name: 'http-import-postman',
    focus: '.modal',
    async run(p) {
      await section(p, 'HTTP Client')
      await tap(p, 'Import', '.sidebar')
      await tap(p, 'Postman', '.modal')
      await p.sleep(1_000)
    }
  },
  {
    name: 'vault',
    async run(p) {
      await section(p, 'Vault')
      await tap(p, 'Grafana')
      await p.sleep(1_500)
    }
  },
  {
    name: 'workspaces',
    focus: '.modal',
    async run(p) {
      await p.click('.ws-trigger')
      await tap(p, 'Manage workspaces')
      await p.sleep(1_000)
    }
  },
  {
    name: 'access',
    async run(p) {
      await p.key('Escape')
      await section(p, 'AI & MCP')
      await tap(p, 'Access Groups')
      await tap(p, 'Contractors')
      await p.sleep(800)
      // The per-capability grid is a collapsed section under the cards: open
      // it and bring it to the top of the frame.
      await p.js(`(() => {
        const d = [...document.querySelectorAll('details')].find((e) =>
          (e.querySelector('summary')?.textContent || '').trim().startsWith('Capabilities'))
        if (!d) return
        d.open = true
        d.scrollIntoView({ block: 'start' })
      })()`)
      await p.sleep(800)
    }
  },
  {
    name: 'audit',
    async run(p) {
      await tap(p, 'Audit Log')
      await p.sleep(2_000)
    }
  },
  // The bug report panel, in the three recording states. The fields must be in
  // the same place in all three: comparing these shots is how that is checked.
  {
    name: 'bug-report',
    focus: '.bug-panel',
    async run(p) {
      await p.click('.status-bug')
      await p.waitFor('.bug-panel textarea')
      // A DOM click does not focus a textarea; focus it, then type.
      await p.js(`document.querySelector('.bug-panel textarea')?.focus()`)
      await p.text('The tunnel list stays empty after unlocking the vault')
    }
  },
  {
    name: 'bug-report-recording',
    focus: '.bug-panel',
    async run(p) {
      await tap(p, 'Start recording', '.bug-panel', true)
      await section(p, 'Tunnels')
      await p.sleep(2_500)
    }
  },
  {
    name: 'bug-report-recorded',
    focus: '.bug-panel',
    async run(p) {
      await tap(p, 'Stop', '.bug-panel', true)
      await p.sleep(1_000)
    }
  },
  {
    // A message just sent in a new chat, before Codex has echoed it back: it
    // has to be on screen already, marked as sending. Without a Codex on PATH
    // the tab shows its install page instead, and so do this shot and the next.
    name: 'chat',
    async run(p) {
      await section(p, 'Chat')
      await p.sleep(1_500)
      await p.js(`document.querySelector('textarea.chat-input')?.focus()`)
      await p.text('How full is the disk on db-02?')
      await p.key('Return')
      await p.sleep(300)
    }
  },
  {
    name: 'chat-commands',
    async run(p) {
      await p.sleep(5_000)
      await p.js(`document.querySelector('textarea.chat-input')?.focus()`)
      await p.text('/')
      await p.sleep(500)
    }
  },
  {
    name: 'approval',
    focus: '.modal',
    async run(p) {
      await p.js(`document.querySelector('.bug-panel button[aria-label="Close"]')?.click()`)
      raiseDemoApproval()
      await p.sleep(3_000)
    }
  },
  {
    name: 'operations',
    async run(p) {
      await section(p, 'Operations')
      // Two operations on, so the Overview shows both states and the strip
      // shows the tabs they bring.
      await p.click('[data-testid="ops-on-broadcast"]')
      await p.click('[data-testid="ops-on-jobs"]')
    }
  }
]
