# Monitoring and fleet operations

Watching a fleet, and running the same change across it safely.

[← Back to the README](../README.md)

---

## Fleet Monitor


Press <kbd>Ctrl</kbd>+<kbd>M</kbd> for a live wall of every server in the workspace —
CPU, memory, disk and network for each, with the estate totalled across the top.

![PMF Ops Fleet Monitor showing servers grouped into Databases, Application and Edge & bastions, each card with live CPU, memory and network](images/fleet-monitor.png)

Cards are **grouped**, so databases, application servers and bastions stay visually
separate rather than becoming one long list. Drag a card between groups, or create a
group from the button in the top right; anything unplaced collects in **Ungrouped**, and
groups collapse when you want them out of the way.

The header totals what you actually have: servers reporting, vCPU across the fleet, and
RAM and disk as used-against-capacity. Every figure comes from metrics already being
sampled — for open sessions, and for the whole workspace if **Check servers in the
background** is on — so opening this view adds no extra SSH load. With neither, a server
you have not opened has nothing to show.

### Failed services and disks: ignore, fix, or ask an agent

Fleet health lists each failed systemd unit with **Logs** and, where it is safe, **Restart**.
Two more actions sit beside them:

- **Ignore** stops counting a unit as a problem, on that server or on every server. The unit
  stays failed on the host; PMF Ops only stops listing it, counting it in the header and
  alerting about it. **N ignored services** at the bottom of the panel lists them, each with
  **Stop ignoring**. The list is a setting, so it survives restarts.
- **Ask AI** hands the failure, or a full disk, to Claude Code or Codex. See
  [Handing an alert to an agent](ai-agents.md#handing-an-alert-to-an-agent). Alert cards in the
  Alerts inbox have the same button.

## Fleet operations


The same <kbd>Ctrl</kbd>+<kbd>M</kbd> view carries the work that is about the estate rather than
one server: inventory, patching, broadcast, log tailing, search, Docker, Compose, Kubernetes,
database operations, backups, posture, firewall rules, drift, capacity, rules, cron, runbooks,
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
