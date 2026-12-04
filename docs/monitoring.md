# Monitoring and fleet operations

Watching a fleet, and running the same change across it safely.

[← Back to the README](../README.md)

---

## Monitoring overview


Press <kbd>Ctrl</kbd>+<kbd>M</kbd> for a live wall of every server in the workspace —
CPU, memory, disk and network for each, with the estate totalled across the top.

![PMF Ops Monitoring showing servers grouped into Databases, Application and Edge & bastions, each card with live CPU, memory and network](images/fleet-monitor.png)

Cards can be **grouped**, so databases, application servers and bastions stay visually
separate rather than becoming one long list, and so one alert rule can watch a whole group.
Make a group with **New group** in the top right or under **Groups** in the sidebar, then use **Move to group** on a card (the
folder icon that appears when you point at it) or drag the card onto the group. Move to group
can also create the group on the spot. Until you have a group the wall is one plain list; once
you do, anything not placed yet collects in **Ungrouped**. Groups collapse when you want them
out of the way. A group is a label on this page and a target for alert rules: it grants and
restricts nothing.

The sidebar is the page's navigation: **Overview**, **Alerts** (with the number firing), then
the checks you have switched on, and **N more checks available** to choose more in Settings →
Modules. Under **Groups** it lists your groups; pressing one scrolls the Overview to it. With the
sidebar collapsed the same sections appear as tabs across the top of the page. Operations works
the same way, with its tasks in the sidebar. Each section says what it is for in one line under
its title.

The header totals what you actually have: servers reporting, vCPU across the fleet, and
RAM and disk as used-against-capacity. Every figure comes from metrics already being
sampled — for open sessions, and for the whole workspace if **Check servers in the
background** is on — so opening this view adds no extra SSH load. With neither, a server
you have not opened has nothing to show.

### Charts and exporting the data

**Charts** on the Overview are your own. **Add chart**, pick up to eight servers, a metric (CPU,
memory, disk, inodes, network in or network out) and a time range (the last hour, 24 hours, 7,
30 or 90 days), and the chart is saved on the page for that workspace. Point at a chart to read
each server's value at that moment; the range buttons on a chart switch it without editing.
Lines are drawn from the history PMF Ops already keeps, so a chart costs no extra checks.
That history is written only while **Check servers in the background** is on (Settings →
Monitoring), which is off until you turn it on; the Charts block says so while it is off. A break in a line is a stretch where nothing was recorded. Network charts
show bytes per second.

**Export data** writes the same history to a CSV file: every recorded sample of the chosen
metrics, for every server in the workspace, over the chosen range. The last 7 days are individual
samples; older rows are hourly averages with their minimum, maximum and sample count. History is
kept for 90 days.

### Failed services and disks: watch, ignore, fix, or ask an agent

A failed service counts as a problem, and alerts, only once you **watch** it. A server you have
just added often has failed units nobody cares about (a stale `logrotate` run, an `apache2` that
is not used), so they are listed under the server as *failed services you do not watch*, each
with **Watch** (on that server, or on every server). To have every failed service count, as
before, choose **Every failed service** under Settings → Monitoring → Failed services.

Server health lists each watched failed unit with **Logs** and, where it is safe, **Restart**.
Two more actions sit beside them:

- **Ignore** stops counting a unit as a problem, on that server or on every server. The unit
  stays failed on the host; PMF Ops only stops listing it, counting it in the header and
  alerting about it. **N ignored services** at the bottom of the panel lists them, each with
  **Stop ignoring**. The list is a setting, so it survives restarts.
- **Ask AI** hands the failure, or a full disk, to Claude Code or Codex. See
  [Handing an alert to an agent](ai-agents.md#handing-an-alert-to-an-agent). Alert cards in the
  Alerts inbox have the same button.

## Alerts

The **Alerts** tab has three views:

- **Now**: what is firing at this moment, from the built-in alerts and from your own alert
  rules, then what happened before. A firing rule can be paused or edited from its card.
- **Alert rules**: the rules you wrote, and the switch and thresholds for the built-in alerts.
- **Automations** (when that module is on): what to run when an alert fires. These used to be
  the separate *Rules* tab.

**Built-in alerts** are off until you switch them on (Settings → Monitoring, or the switch in
**Alert rules**), so a new install is not a wall of alerts. Once on they need no further setup:
CPU and memory over a threshold, disk, inodes, load, certificates, unreachable servers, database
checks, and the failed services you watch, on every server.

### Writing an alert rule

Press **New alert rule** (on any Alerts view). The dialog asks three things and reads the rule
back as one sentence before you save it:

1. **What to watch for**
   - **Metric**: CPU, memory, disk, inodes or load at or above (or below) a line, optionally for
     several checks in a row. It reuses Monitoring's latest reading when there is a fresh
     one, so it usually costs no extra SSH connection.
   - **Log match**: new lines in a file or a systemd unit that contain some text or match a
     regex, at least N of them between two checks. It behaves like `tail -F | grep`: only lines
     written after the rule starts count, and a rotated file is followed. The file is read with
     `sudo -n` only when your login user cannot read it.
   - **Command check**: a read-only command run over SSH as your login user, alerting on a
     non-zero exit code, on output that matches (or does not match) a text or regex, or on the
     first number it prints compared with a value.
2. **On which servers**: every server (including ones you add later), servers you pick, a
   monitoring group, a tag or a server folder.
3. **How often**: every 1, 5 or 15 minutes, or every hour.

**Test now** runs the rule once on its servers without saving it, and shows where it would fire
and why. The rule list shows each rule's status (OK, firing, error, waiting, paused, needs
review), when it last checked and last fired, and edits, pauses, resumes and deletes in place.
You are notified, on the desktop and through your webhooks, when a rule starts firing and when
it resolves, not on every check.

The same safety rules as the rest of PMF Ops apply to command checks. A command that deletes or
changes things is refused. One that needs extra privileges (`sudo`, for example) is saved only
after you tick that you have read it and want it run on a timer. A command that cannot run is an
error on the rule, never a silent "ok".

**AI agents can propose alert rules** through the MCP bridge (see
[AI-MCP.md](AI-MCP.md#alert-rules-and-server-groups)). A proposal is saved paused and marked
**Needs review**, with the agent's name on it; it only starts when you press **Approve and
start**. An agent can also test, pause and delete rules, and move servers between groups and
tags, each through the usual approvals.

## Fleet operations


The same <kbd>Ctrl</kbd>+<kbd>M</kbd> view carries the work that is about the estate rather than
one server: inventory, patching, broadcast, log tailing, search, Docker, Compose, Kubernetes,
database operations, backups, posture, firewall rules, drift, capacity, automations, cron, runbooks,
CI/CD, the change log, access and keys.

Docker and Kubernetes share one page, **Containers**, with its own entry in the activity bar and
a Docker/Kubernetes switch in its header. They are still two modules, so either can be off; a
mode that is off is offered as *Turn on* on the page itself. Choosing a host in the page's
sidebar reads it, the host (and for Kubernetes the context and namespace) you last used is read
as soon as the page is first shown after a launch, and a host nobody chose is never dialled on
its own.

Most of these are **modules** — the registry holds twenty-one, one switch each in
*Settings → Modules* — and **eight** of them ship on: fleet-wide search, capacity trends, service
checks, network tools, live log tailing, scheduled jobs, Docker and Kubernetes. Every one of the
eight only reads — reading a crontab changes nothing, which is why *Scheduled jobs* is among them;
editing one still goes through approval like any other write.
**Everything on the Operations side ships off**: patching, running a command everywhere, jobs and
revoking a key are all things you switch on deliberately, and an upgrade never switches a module on
for an install that did not already have it. Nothing is collected for a module you have not enabled,
and one you never enable costs you nothing — no screen, no SSH traffic, no rows in the store. That
is what "we do not ship bloatware" had to mean in practice rather than as a claim.

**The Operations page** opens on an *Overview* with one card per operation: what it is for, an
example of when to use it, what it changes on a server, and a **Turn on** or **Turn off** button.
Each operation you turn on gets its own tab, named by the task: *Run a command*, *Updates*, *Jobs*,
*Schedules* (add, change or remove a cron job on one server), *Services* (install a
`systemd --user` unit) and *Revoke a key*. Schedules and Services come with the Jobs switch.
*Start a build* has no tab: its buttons appear on the CI/CD page, beside each pipeline. Revoking
keys also needs *Allow revoking keys*, which the Revoke a key tab offers in place and can turn off
again there; it is the same switch as *Settings → Security*.

Three rules hold across all of them, and they are the reason this is not just a dashboard:

- **A number nobody measured is not zero.** A server that refused to answer says so, and never
  contributes a zero that quietly drags a fleet average down. The collectors that read server state
  answer in seven words rather than two — *ok*, *partial*, *absent*, *denied*, *no tool*,
  *unsupported*, *unknown* — because "the tool is not installed", "this account may not look" and
  "this server cannot answer at all" are three different facts, and only one of them is worth
  escalating.
- **Anything that writes goes through the same approval a human would need**, and is recorded in
  the change log with who approved it and what it did. A rule that fires a command does not get a
  quieter path than you typing it.
- **Work outlives the window.** A broadcast or a patch wave keeps running on the server if PMF Ops
  is closed, and is picked back up by id when it reopens — reported honestly as *abandoned* or
  *orphaned* when nobody can say how it ended, rather than guessed at.

---

[← Back to the README](../README.md)
