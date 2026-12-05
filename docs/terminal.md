# Terminal

The terminal, the shell on this machine, the command palette and every keyboard shortcut.

[← Back to the README](../README.md)

---

## Terminal


| Action | Shortcut |
|---|---|
| Search the scrollback | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (<kbd>Cmd</kbd>+<kbd>F</kbd> on macOS), or the search button |
| Previous / next command | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Up</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Down</kbd>, where the shell reports its commands |
| Zoom in / out / reset | <kbd>Ctrl</kbd>+<kbd>+</kbd> / <kbd>Ctrl</kbd>+<kbd>-</kbd> / <kbd>Ctrl</kbd>+<kbd>0</kbd>, or <kbd>Ctrl</kbd>+scroll |
| Copy selection | Select (copy-on-select, which **Settings → Terminal** can switch off), or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> |
| Paste | Right-click, or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> |
| New session for this server | Double-click the server |
| Next / previous tab | <kbd>Ctrl</kbd>+<kbd>Tab</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> |
| Close tab | <kbd>Ctrl</kbd>+<kbd>W</kbd> |
| Command palette | <kbd>Ctrl</kbd>+<kbd>K</kbd> |

Double-click the empty space after the last tab to open another terminal on that tab's
connection (this computer's default shell when no tab is open).

**History.** The **History** tab, beside Terminal, Monitor and Files, lists the commands you
ran on that connection, newest first, under a heading for each day. Hover a row to copy it or
run it again in the tab's terminal. A command with a redacted part is typed without Enter so you
can fill it in. A bare `clear`, `cls`, `reset`, `exit` or `logout` is not kept.
Each command keeps what it printed: one or two lines show under it, longer output folds
behind its line count and opens in place up to 25 lines, or in a dialog beyond that, with a
copy button. Output is highlighted (errors, warnings, paths, addresses, numbers). The dialog
says when and where the command ran and shows the output as the terminal did, with long lines
running off to the side so columns stay columns; **Wrap lines** folds them. Output from
full-screen programs such as `vim` or `top` is not kept. Turn recording, or just the output,
off, or clear it, in **Settings → Terminal**; **Clear** on the tab asks first.
**Entries to keep**, in the same place, sets how many commands each connection keeps (200
unless you change it, between 20 and 5,000). When a new command would go over it, the oldest is
removed; a higher number keeps more from then on but does not bring back what was removed. The
same number caps the Clipboard view and each database's query history. What is and is not recorded is in
[SECURITY.md](../SECURITY.md).

**Split panes.** A tab can hold up to four terminals: **Layout** in the toolbar splits it
side by side or one above the other, tiles three or four panes, or adds another. Drag a tab onto
another tab to put its terminal in there, even when it is a different server. The pane you last
clicked has a light accent frame, and each pane is labelled with what it is connected to.
Everything around the panes follows the focused one: the address in the toolbar, the monitor
strip underneath, the Monitor, Files and History views, what the tab's right-click menu copies
and where the AI command helper inserts.

**Copying addresses.** Click the `user@host:port` in the toolbar to copy it; right-click it, or
right-click the tab, for **Copy address**, **Copy SSH command** (the `ssh` line for a plain
terminal, with the port and any jump hosts) and **Copy host**.

**Clipboard.** The **Clipboard** view, beside History, lists what you copied in PMF Ops,
newest first: terminal selections, addresses, commands from History. **Copy again** puts an
entry back on the clipboard; **Paste** types it into the focused terminal without pressing
Enter. **This tab** shows only what was copied in this tab. It is kept in memory until PMF Ops
closes and is never written to disk; nothing copied from the vault is kept, and nothing other
programs copy is read. It keeps as many entries as **Entries to keep** in Settings → Terminal
(200 unless you change it), dropping the oldest. Switch it off, which also clears it, in **Settings → Terminal**.

**AI command helper.** Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> in a terminal, or
the sparkle button in the toolbar. It opens in the middle of the terminal, over a light shade
of that pane; <kbd>Esc</kbd> or a click outside closes it and gives the terminal back. The box
grows as you type (<kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line). Images and text files can
be pasted, dropped on it or added with the paperclip, with the Chat's limits.

- **Command** (the default) gives one command and a sentence on what it does. **Insert** types it
  into the terminal without running it, **Copy** copies it, **Ask again** asks again; Enter
  inserts the command shown, and asks again once you change the question. With Codex
  installed it is asked of a second, **read-only Codex**: it may look at the server through
  PMF Ops's read tools to get the command right, and can never run anything itself, whatever
  profile the Chat is on. Its PMF Ops session, *Codex (PMF Ops read-only helper)*, is always
  Read only, and its conversations are kept out of the Chat's list and deleted after a week.
  The model is the Chat's unless **Settings → Terminal → Model for the command helper** names
  one. The request carries the server's name as PMF Ops knows it, its OS, the shell and the
  current folder.
- **Chat** talks it through with Codex. It is a normal Chat conversation, under the Chat tab's
  access profile, saved in the Chat tab; its first message says which terminal it came from.
  **Open in Chat** continues it full size. Switching back to Command starts a new question and
  leaves the conversation in the Chat. If Codex asks for an approval, the helper says so and
  Open in Chat shows the question.
- **Improve prompt** (both modes, off by default, remembered): before your question is
  answered, a fast, low-cost model looks at the server with read-only checks (what is
  installed, running and configured, recent logs) and rewrites the question with what it
  found. Answers take a few seconds longer; it can never change anything on the server. It
  has 20 seconds, then the question goes as written and the helper says so. What it rewrote
  is shown folded as *Improved prompt*. The model is **Settings → Terminal → Model for
  improving prompts**: Luna by default when Codex offers it, else Codex's default. In a
  terminal on this computer it is off, since there is no server to look at. In Read only,
  shell commands are refused, so it uses PMF Ops's own read tools (metrics, host facts, files,
  services, cron, containers, logs).
- Codex's usage bars are in the header.

Without Codex, the helper works as it did: Command mode only, running your own Claude Code
one-shot on this computer, with no tools, no MCP servers and an empty folder. **Model and
reasoning**, beside it, lists the models the CLI offers; leave either on its default to use
the CLI's own. The request includes the target's OS, the shell and the current folder, nothing
else.

**Commands as blocks.** Where the shell reports its commands, a small bar at the bottom right
says how the last one went: still running (with a clock), done, or failed with its exit code,
and how long it took. A failed command also gets a mark in the scrollbar. **Previous** and
**Next**, or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Up</kbd> and <kbd>Down</kbd>, jump from one
command's prompt to the next, and the bar then describes the one you are on; **Copy** copies its
command, its output, or both. The close button hides the bar until the next command. Shells
report their commands with the OSC 133 marks: PMF Ops adds them to its own shells on this
computer (zsh, bash and fish, with **Settings → Terminal → Shell integration** on), and a shell
on a server that already sends them from its own dotfiles, as some prompt themes and terminal
integrations do, works the same way. A server shell without them shows no bar: nothing is
guessed from the screen. Output cannot be folded away, because the terminal does not support
hiding rows.

**Why did this fail?** On a failed command, the bar's **Why did this fail?** sends the command,
its exit code, the current folder and the last part of its output to the same Claude Code or
Codex CLI as the AI command helper, and shows the explanation and, when there is one, a command
that fixes it. **Type it** puts that command at the prompt without running it: you read it and
press Enter yourself. In a server's terminal, the server's stored secrets are redacted from
the output before it is sent.

**A server's own ports open in your browser.** A dev server on a server prints
`http://localhost:3000`, which is the server's port 3000, not this computer's. In an SSH terminal,
clicking such an address (`localhost`, `127.0.0.1`, `0.0.0.0` or `[::1]`, with or without
`http://`) opens a tunnel from a free port on this computer's `127.0.0.1` to that port on the
server, over the terminal's own connection, and opens the browser at it. Clicking the same
address again reuses the tunnel while it runs; **Stop** on the notice closes it, and it closes
when PMF Ops quits. Container shells and
shells on this computer open such addresses as they are, because their `localhost` is not the
server's.

**Paths open in the editor.** In an SSH terminal, hold <kbd>Ctrl</kbd> (<kbd>Cmd</kbd> on macOS)
and click a path the server printed, such as `/etc/nginx/nginx.conf`, `~/app/.env` or
`./src/main.ts:42`, to open it in the tab's Files view, in the inline editor, where **Save**
writes it back to the server. A `:line` after the path selects that line. A path relative to
the shell's folder (`./`, `../`) needs the shell to have reported its folder; a folder opens in
the Files view.

**Drop files on the terminal to upload them.** Dragging files from this computer onto an SSH
terminal uploads them to the server, into the folder the shell is in, over the same connection
as the Files view. It always asks first, naming the folder and any file it would replace. When
the shell has not reported its folder, they go to your home folder on the server, and the
question says so. A file that could only be overwritten in place is left alone, with a notice;
upload it from the Files view, which asks about that.

**Password prompts from the vault.** When a program in the terminal asks for a password (sudo,
`ssh`, `su`, `mysql -p`, a key's passphrase), a small bar offers to fill it: **Login password
for** *user* types the server's stored login password (offered when the server signs in with a
password, and for sudo only when sudo asks for that same account), and **From vault…** lets you
pick any vault entry with a password, by name. It is never filled on its own, and Enter is not
pressed: you see the prompt take it and press Enter yourself. The password is looked up and
typed by PMF Ops's main process, so it is not shown or passed through the window, and no AI
agent can use this: there is no MCP tool or CLI command for it. Prompts for a *new* password,
as `passwd` asks, are not offered. A prompt is only text a program printed, so check what is
asking before you pick an entry.

**Pop out.** The pop-out button at the right of the toolbar (or **Pop out** on a tab's
right-click menu, or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd>) opens that terminal in its own
window. It has the usual minimize, maximize and close buttons and stays open when you minimize the
app, and keeps its live monitor strip at the bottom. The pin keeps it above other windows. **Put back**, or closing that window, returns it to its
tab. The session and scrollback carry on throughout.

**SSH agent forwarding.** Edit a connection and select **Forward SSH agent** to let programs
in its terminal use your local SSH agent. You can keep **Password** as the login method.
Load your key into your local agent, then run `ssh-add -l` remotely to check which identities
are available. The server must allow forwarding. Your private keys stay local, but a
privileged user on the server can use the forwarded agent while the SSH connection is open.
The setting is off by default and saved in this device's settings.

Under the checkbox, choose where the keys come from: **This computer** (its SSH agent) or
**Vault** (the PMF Ops vault). Each connection keeps its own choice, so switching is one
click in its editor; **Settings → SSH → Default key source** only sets it for new
connections. Vault keys need the vault unlocked, and every signature they make is asked about,
unless you answer **Always allow** or **Always refuse**. That answer covers only that key, going
to that host, from that server; a request from any other server or to any other host is asked
about as before. **Settings → SSH → Always allowed or refused** lists every such answer, and the
approvals that end, with a button to remove each. Then pick **All keys** or **Only these**: a key you leave out is not listed
to the server and cannot be used to sign. Commands an AI agent runs on that server
forward the same keys, so `git push` over SSH works from an agent without a key on the
server.

**The Files view** lists a directory with sizes and when each file changed: the time for
today, the day for this year, and the date with its year for anything older, laid out the way
your computer lays out dates. Hover a date for the full time. The eye button hides or shows
hidden files (names starting with a dot); the choice is kept.

**Open files in your own editor.** In the Files view, right-click a remote file
and choose **Open in code** to edit it in VS Code (or whatever you configure in
Settings → Editor). Saving uploads it back to the server automatically — no
download/re-upload dance. The inline editor is still there for quick edits.

**Transfers in the Files view.** Drag files onto the list, or use **Upload**, to
send them to the directory you are looking at. Right-click a file and choose
**Download…** to save it into a folder you pick. Only files can be downloaded so
far; a folder has to be opened and its files downloaded one by one. One transfer
runs at a time. Anything you start meanwhile waits in a queue shown under the
progress bar, and **Clear queue** drops it. **Cancel** stops the running transfer:

- A cancelled **download** removes the partial file it was writing.
- An **upload** is written to a temporary name beside the target and renamed
  over it only when complete, so a cancelled or failed upload never leaves the
  file that was already there half-replaced. On a server without atomic rename
  (Windows OpenSSH, proftpd), the old file is first moved aside and is put back
  if the new one cannot take its place. The new file keeps the old one's
  permissions, owner and group, and uploading onto a symlink replaces the file
  it points to, not the link.
- Some files can only be **overwritten in place**: the folder does not let a
  temporary file be created beside them, or the new copy could not be given
  the old one's owner. PMF Ops asks first, because an overwrite in place that
  fails or is cancelled can leave the file incomplete, and says so if it does. Cancelling removes the temporary
  copy; if it cannot (the connection has gone), PMF Ops names the file left
  behind. Copies in this machine's Files view work the same way.
- **Cancel** returns at once even on a connection that has stopped answering,
  and does not interrupt anything else using the same server, such as a save
  from your editor.

A download never overwrites anything on this machine. If the folder already has
a file with that name, the new one is saved as `name (1).ext`. The server picks
the file names, so separators, `..`, control characters and invisible
formatting characters (such as the one that makes `invoice.exe` display as
`invoice.jpg`) are removed from them before anything is written. An upload that would replace files on the
server asks first, with **Overwrite**, **Skip** (upload only the others) or
**Cancel all**.

**Multi-line pastes ask first.** Pasting more than one line into a shell, by
shortcut, right-click or the Edit menu, shows a
preview and a confirmation that says what the paste will do. If the shell has
bracketed paste on, as recent bash and zsh do, nothing runs until you press
Enter. Otherwise each line runs as it lands, and a last line without a newline
waits for Enter. A carriage return on its own counts as a line break, because
the shell treats it as Enter. Single-line pastes, including one with a trailing
line break, go straight through.

**Pasting an image into a server.** A program on a server, such as Claude Code,
reads the server's clipboard, which never has what you copied here. So in an SSH
terminal, pasting with an image and no text on the clipboard — by any paste route,
or <kbd>Ctrl</kbd>+<kbd>V</kbd>, which is Claude Code's image key — shows the image
and asks before copying it. Confirming writes it over that terminal's own
connection to a new directory in `/tmp` on that server, readable only by the
account you logged in as, and pastes its path; Claude Code takes a pasted image
path as the image. The file is deleted when the terminal closes (a connection that
drops first, or quitting the app, leaves it for the server's own `/tmp` cleanup).
The server needs SFTP. Container shells and shells on this computer are not
offered this: a container cannot see the host's `/tmp`, and a local program
reads this clipboard itself. With no image on the clipboard,
<kbd>Ctrl</kbd>+<kbd>V</kbd> is sent to the shell as usual.

**Run a saved job template here.** With the Jobs module on, the command palette
(<kbd>Ctrl</kbd>+<kbd>K</kbd>) lists every template saved in the Jobs composer as
*Run in this terminal: name* while a live session is on screen. It opens the same confirmation, showing every
command, and asks even for a single line. Cancel has the focus, so the Enter
that picked the template cannot also confirm it. Nothing is sent until you
press **Paste**.

**Colour scheme.** Settings → Terminal shows each scheme as a swatch — its
background, its text and six of its ANSI colours — so you can see one before
choosing it. The choices are the app's own palette (the default, which follows
light and dark), six built-ins (Solarized Dark and Light, Dracula, Nord, Gruvbox
Dark, One Dark), and any you import with **Import a file**: a Windows Terminal
scheme or `settings.json`, or an iTerm2 `.itermcolors` preset. A scheme without
its own background keeps the app's. The change applies to open terminals
immediately. The swatches are a radio group: <kbd>Tab</kbd> to it, then the
arrow keys move the selection.

Control keys such as <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>A</kbd> and <kbd>Ctrl</kbd>+<kbd>W</kbd> pass through to the remote shell, so `vim`, `nano` and bash line editing behave normally.

The **Monitor** view of a tab opens on the live status and the machine's system information.
Below them, **Usage**, **Filesystems**, **Network** and **Listening ports** fold with a click
on their title, and stay folded until you open them again. Usage shows CPU, memory, disk and
network side by side, or two by two in a narrow window. Its charts start empty and fill from
the right as readings come in, and a value shows a dash until it has been measured: network
speed needs two readings, so it takes one interval longer than the rest.

**Monitoring** is docked under the terminal rather than hidden in a separate tab. Expand it for live CPU, memory, disk and network. The strip samples only the tab you are looking at, and shares that session's SSH connection. Watching the servers you are *not* looking at is a separate feature — see [Checking servers in the background](#checking-servers-in-the-background).

### Alerts

When a server's CPU or memory reaches **80%** (configurable) you get a native OS
notification, repeated once a minute while it lasts and cleared automatically on
recovery. A count also appears in the status bar. A **systemd unit that has
failed** raises one too, on the transition into failure rather than every check,
so a service that has been down for a week does not re-announce itself.

A **root filesystem more than 85% full** raises one as well — the same 85% at
which Monitoring lists the server as needing attention and turns its disk
bar red, so the alert and the screen it sends you to can never disagree. The
status-bar count is that same figure and nothing else: clean a disk from 90% to
82% and the chip goes as soon as the next sample lands, because the Fleet
Monitor has stopped listing the server. It repeats **every six hours**, not every
minute: a disk does not empty itself, and a minute-long window is roughly ten
thousand notifications a week for one server that nobody can fix before Monday. It
does speak up sooner if the disk gets **5 percentage points worse** than the
figure it last reported, and again immediately if a disk that had recovered
fills a second time. Only `/` is measured — the probe is `df -kP /` and nothing
else, so a full `/var` on its own partition raises nothing here.

**Recovery has a margin, for CPU and memory only.** They clear five points below
the threshold rather than at it, so a server hovering on the line does not flicker
between alerting and clear on every two-second sample. Disk has no such gap: it
clears at 85% or below, the moment Monitoring stops flagging it.

**Turning alerts on or off.** Go to **Settings → Monitoring** and use the
**Alerts** toggle. It is the master switch: it is **on by default**, and
switching it off stops every CPU, memory, disk and failed-unit notification for
every server — and, because webhooks are sent from inside an alert, all webhook
delivery with them. **Switching it off also removes the alerts already showing**
in the status bar, and forgets the repeat windows behind them: a chip cannot
outlive the feature that raised it, and switching back on starts a clean slate
rather than resuming a six-hour disk window that began before the toggle. The
setting is global — it applies to all servers, not one at a time — and it persists
across restarts.

Under it, **Alert threshold** sets how hard a server has to be working before it
counts as high: **70%**, **80%** (default), **90%** or **95%**. The same
threshold applies to both CPU and RAM. Raise it if busy-but-healthy servers are
noisy, lower it if you want earlier warning. The threshold buttons are greyed
out while alerts are switched off. **Disk is not configurable**: it alerts above
**85%**, because that number is also what colours the bar and fills the Fleet
Monitor's attention list, and a slider that could pull one away from the other
would be a way to make the app contradict itself.

The last toggle in the section, **Show monitor under the terminal**, is
independent: it controls the live CPU/memory/disk/network strip docked below the
session, not whether you get alerted.

They are designed not to interrupt you:
- Notifications are handled by the operating system, so they render **outside
  the window and never cover the terminal**
- The status-bar chip sits in the layout, not floating over your output
- Nothing steals focus, and nothing must be dismissed before you carry on
- With the monitor open, alerts are evaluated from metrics **already being
  sampled**, so they add no extra SSH load. Background checking, below, is the
  part that costs something — that is the point of it being a separate switch

### Checking servers in the background

An alert is only worth having if it can reach you when you are not already
looking at the problem. **Settings → Monitoring → Check servers in the
background** samples **every server in the workspace** on a schedule, whether or
not a monitor is open, so a server that runs hot or a unit that dies at 3am is
noticed rather than discovered later.

It is off by default, because it is not free: each pass opens **one SSH exec
channel per server**, separately from the monitor strip's sampling. **How often**
sets the gap — **1**, **2** (default), **5** or **15 minutes** — measured from
the end of one pass to the start of the next, so a slow estate slows the cadence
instead of stacking overlapping checks on top of each other.

It needs the **vault unlocked**, since it has to resolve a credential per server.
While the vault is locked, checking **pauses rather than failing** — retrying into
a locked vault would produce an error loop and an audit entry per attempt.

Because "switched on" and "actually running" are not the same thing, the setting
shows what the sampler is really doing, refreshed while the pane is open:

| Line | What it means |
|---|---|
| `Running · 12 servers · last pass 4s ago, took 8s` | Working. `took` is the number to watch: if a pass takes longer than your interval, the interval is not realistic for your estate |
| `Paused — the vault is locked.` | Nothing is being checked until you unlock it |
| `Nothing to check` | No server in this workspace can be sampled |
| `Switched on, but nothing is scheduled` | The loop has stopped. Toggle it off and on to restart it |

### Webhook alerts

Alerts can also be **POSTed to an HTTPS endpoint** — Slack, Discord, Teams and
most alerting systems accept an incoming webhook, so one generic JSON message
covers them all. Set it up in **Settings → Monitoring → Send alerts to a
webhook**.

**What is sent is deliberately narrow.** Only the server's **friendly name** —
the one you chose — plus what fired, when, and the value against the threshold.
Never a server, an IP, a username, a log line or command output. The payload is
rebuilt field by field from a whitelist rather than forwarded, so nothing a
remote server says can travel through it to a third-party API.

**The URL is treated as a credential**, because it is one: anyone holding your
Slack webhook can post as you. It is **https only** (except to loopback), stored
with your other secrets via the OS keychain rather than in settings or backups,
and never read back into the app's UI — the settings screen knows only *that* one
is set. Redirects are not followed, so a `308` cannot quietly move your alerts to
an internal or cleartext server.

**Send test** posts one sample alert immediately, so a wrong URL is found while
you are looking at the settings rather than during an incident. It ignores the
switches on purpose — and says so, if a switch would have stopped the real thing.

**It depends on two other settings.** The **Alerts** master switch has to be on,
because every webhook is sent from inside an alert; and unless servers are
**checked in the background**, nothing is raised while you are elsewhere in the
app — so the webhook stays silent in exactly the situation you set it up for.

Under **Test delivery** the settings screen reports what the endpoint has
actually received: when the last alert was delivered, the last failure if there
was one, and how many alerts were **dropped**. Deliveries are capped at 30 a
minute as a backstop against a flapping unit, and anything over that is discarded
rather than queued — so the count is shown rather than hidden. An alerting path
that silently discards is worse than one that does not exist, because it is
trusted.

## Local terminal


A tab can also be a shell on **your own machine**, next to the SSH ones — same
terminal, same search, same copy-on-select, same scrollback. It is there so the
`ssh-keygen`, the `git push` and the `kubectl` you run between remote sessions do
not need a second application, and it runs as you, in your environment, exactly
as your usual terminal would.

PMF Ops finds the shells rather than asking you to configure one:

| Platform | What appears in the list |
|---|---|
| **macOS** | Your login shell — from `$SHELL`, or from Directory Services when the app was started from Finder and `$SHELL` is unset — plus `/bin/zsh` and `/bin/bash` if they are not already it |
| **Linux** | Your login shell from `$SHELL` or the passwd entry, plus `bash`, `zsh` and `fish` where they exist |
| **Windows** | Command Prompt, Windows PowerShell 5.1, PowerShell 7, Git Bash, MSYS2 (UCRT64), and one entry per installed WSL distribution |

A shell that is not usable interactively is not offered — `dash` in particular,
where arrow keys print `^[[A` and there is no history. On Debian and Ubuntu
`/bin/sh` *is* dash, so the check follows the symlink rather than trusting the
name. On Windows every shell is found by absolute path and never by searching
`PATH`, because a writable directory earlier on `PATH` than System32 is a local
privilege escalation.

**On macOS the shell is a login shell, and that is not a preference.** A GUI
application is launched by launchd, whose `PATH` is the minimal
`/usr/bin:/bin:/usr/sbin:/sbin`. Everything a developer actually uses —
`/opt/homebrew/bin`, `/usr/local/bin`, whatever `/etc/paths.d` contributes — is
assembled by `path_helper`, which runs from `/etc/zprofile` and `/etc/profile`,
and those are read by a **login** shell only. Without `-l` you would get a
terminal where `brew`, `node` and `git` are simply not found, and it would look
like PMF Ops had broken your machine. Terminal.app and iTerm2 start login
shells for the same reason. On Linux `bash` gets `-i` instead: a login bash reads
`~/.bash_profile` and deliberately skips `~/.bashrc`, which is where Linux users
keep their aliases and prompt, and the desktop session has already sourced
`~/.profile`, so there is no `PATH` problem to solve there.

**macOS re-asks for folder access after every update, and that is expected.** The
first time a command touches `~/Documents`, `~/Desktop`, `~/Downloads` or a
removable volume, macOS shows its Files-and-Folders prompt naming PMF Ops and
saying it is for locally run commands. macOS records that grant against the app's
`cdhash`, and because PMF Ops is [ad-hoc signed](install.md#first-run-why-windows-shows-a-warning)
rather than signed with a developer certificate, the `cdhash` changes with every
build. So **every release starts from no grants and prompts again**. It is not a
bug, and re-approving is the only way round it until the app is signed with a
stable identity. A denial is an ordinary permission error, not a crash.

**No AI agent can reach any of this.** The local terminal is deliberately absent
from the MCP bridge and the `pmf-ops` CLI — not gated behind a capability or
an approval, absent — and a test fails the build if that changes. See the *Local
terminal* section of [SECURITY.md](../SECURITY.md) for why, and what a local shell
can read.

## Command palette


Press <kbd>Ctrl</kbd>+<kbd>K</kbd> anywhere — including with focus inside a
terminal — to search everything and jump straight to it, without reaching for
the mouse.

![Command palette](images/command-palette.png)

Start typing to filter across **every** category at once, then <kbd>Enter</kbd>
to run the highlighted entry. Results are grouped by kind, best match first, with
at most eight per group. Words can come in any order: `agent vault` finds the
setting for where forwarded keys come from.

| Group | What it does |
|---|---|
| **Actions** | Add Server, New Workspace, Import from `~/.ssh/config`, Open Monitoring, Open Connections |
| **Settings** | Jump straight into Settings |
| **Workspaces** | Switch to any visible workspace by name |
| **Servers** | Open a terminal on any server in the current workspace — matches on name *and* on `user@host` |
| **Tunnels** | Jump to a tunnel, shown with its `listen → target` |
| **Databases** | Open a saved database connection, matched on name, host and database (only once you type) |
| **VPNs** | Open Tunnels & VPN for a VPN profile (only once you type) |
| **Settings options** | A single setting, found by its name or what it does, opened with its row highlighted (only once you type) |

| Key | Action |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | Open the palette (also <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>) |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Move through results |
| <kbd>Enter</kbd> | Run the highlighted entry |
| <kbd>Esc</kbd> | Close |

Because the search also matches the subtitle, typing part of a hostname or a
username finds the server even when you cannot remember what you named it —
`ubuntu@10.20` will find it just as well as `Production API`.

The palette works **while you are in a session**: hit <kbd>Ctrl</kbd>+<kbd>K</kbd>
mid-command, switch workspace or open another server, and the shell you left
keeps running exactly where it was.

## Keyboard shortcuts


On macOS use <kbd>Cmd</kbd> in place of <kbd>Ctrl</kbd>.

Every shortcut below is **rebindable** in Settings → Keyboard Shortcuts, and
each one is listed there with the context it applies to:

| Context | Meaning |
|---|---|
| **Everywhere** | Works with focus anywhere, terminals included |
| **Outside terminals** | Skipped while a terminal has focus, so the key reaches the remote shell |
| **In terminals** | Only fires with focus inside a terminal |

That split is why the palette and the sidebar each have two bindings. A shell
owns <kbd>Ctrl</kbd>+<kbd>K</kbd> (kill-line) and <kbd>Ctrl</kbd>+<kbd>B</kbd>
(backward-char, and the tmux prefix), so those stay out of terminals and a
Shift-qualified twin covers you there instead. The command box in the title bar
follows your focus: it shows <kbd>Ctrl</kbd>+<kbd>K</kbd> normally and
<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> once you click into a terminal —
and it shows whatever you have rebound them to.

### General

| Shortcut | Action | Context |
|---|---|---|
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | Command palette: search servers, databases, settings, tunnels and actions | Outside terminals |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> | Command palette | Everywhere |
| <kbd>Ctrl</kbd>+<kbd>B</kbd> | Show / hide the sidebar | Outside terminals |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> | Show / hide the sidebar | Everywhere |
| <kbd>Ctrl</kbd>+<kbd>,</kbd> | Open Settings | Outside terminals |

### Tabs and sessions

| Shortcut | Action | Context |
|---|---|---|
| <kbd>Ctrl</kbd>+<kbd>N</kbd> | Add server | Outside terminals |
| <kbd>Ctrl</kbd>+<kbd>T</kbd> | New terminal on the current server | Outside terminals |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> | Duplicate the current tab | Outside terminals |
| <kbd>Ctrl</kbd>+<kbd>W</kbd> | Close the current tab | Outside terminals |
| <kbd>Ctrl</kbd>+<kbd>Tab</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> | Next / previous tab | Everywhere |
| <kbd>Ctrl</kbd>+<kbd>\</kbd> | Split right | Outside terminals |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>\</kbd> | Split down | Outside terminals |
| Double-click a server | Open an additional session in a new tab | |
| Right-click a tab → **Split Vertically** / **Split Horizontally** | Another session on the same connection, inside that tab | |
| Right-click a tab → **Copy address** / **Copy SSH command** / **Copy host** | The focused pane's server | |
| Drag a tab onto another tab | Rest on it to open it, then drop on a layout: side by side, stacked or tiles | |
| Drag a pane by its grip | Onto another pane to rearrange, or onto the tab bar to give it a tab of its own | |

A tab holds up to four sessions. A session moved to another tab keeps running:
nothing reconnects, and the scrollback stays.

### Workspaces

| Shortcut | Action | Context |
|---|---|---|
| <kbd>Ctrl</kbd>+<kbd>1</kbd> … <kbd>9</kbd> | Switch to the Nth workspace | Everywhere |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> | Manage workspaces | Everywhere |
| <kbd>Ctrl</kbd>+<kbd>L</kbd> | Lock the current workspace (password-protected ones only) | Outside terminals |

<kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>9</kbd> is the one binding that cannot be
reassigned — the digit is the workspace number, not a key to map. Whether it
counts hidden workspaces is a setting.

### Views

| Shortcut | Action | Context |
|---|---|---|
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> | Open the Files view for the current tab | Everywhere |
| <kbd>Ctrl</kbd>+<kbd>M</kbd> | Open Monitoring | Outside terminals |
| <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>Ctrl</kbd>+<kbd>-</kbd> / <kbd>Ctrl</kbd>+<kbd>0</kbd> | Terminal font bigger / smaller / reset | Everywhere |
| <kbd>Ctrl</kbd>+scroll | Zoom in / out | In terminals |
| <kbd>F12</kbd> | Developer tools | |

### Terminal

| Shortcut | Action | Context |
|---|---|---|
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> or <kbd>Ctrl</kbd>+<kbd>Insert</kbd> | Copy selection | In terminals |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> or <kbd>Shift</kbd>+<kbd>Insert</kbd> | Paste | In terminals |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> or <kbd>Ctrl</kbd>+<kbd>F</kbd> | Search the scrollback | In terminals |
| <kbd>Enter</kbd> / <kbd>Shift</kbd>+<kbd>Enter</kbd> | Next / previous match while searching | |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Up</kbd> / <kbd>Down</kbd> | Jump to the previous / next command | Shells that report their commands |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+click a path | Open it in the Files view's editor | SSH terminals |
| Right-click | Paste (PuTTY / MobaXterm style) | In terminals |
| Select text | Copies automatically | In terminals |

Text selection copies on release, and pasting more than one line asks for
confirmation first.

### Customising shortcuts

Settings → Keyboard Shortcuts.

- **Rebind** — click a shortcut and press the keys you want. The combo is
  recorded exactly as pressed.
- **Clear** — press <kbd>Backspace</kbd> while recording to leave a command with
  no key at all. <kbd>Esc</kbd> cancels without changing anything.
- **Restore one** — a ↺ button appears next to any shortcut you have changed.
- **Find** — the search box matches a command's name or its keys.
  **Changed**, **Conflicts** and **Unbound** narrow the list.
- **Keymap** — start from **VS Code**, **JetBrains (PhpStorm)** or **Vim**
  instead of the PMF Ops defaults. A keymap only changes the commands it names;
  your own changes on top show it as **Custom**. Keymaps use single key
  combinations, so Vim's `gt` becomes <kbd>Alt</kbd>+<kbd>L</kbd> and its window
  moves <kbd>Alt</kbd>+<kbd>H</kbd>/<kbd>J</kbd>/<kbd>K</kbd>/<kbd>L</kbd>.
- **Reset all** — in the **⋯** menu, with Export and Import; puts every shortcut
  back to its default.
- **Conflicts** — two commands sharing a combo are flagged, but only when their
  contexts actually overlap. A terminal binding and an outside-terminal binding
  can safely share keys, because they never see the same key press.
- **Export / Import** — writes a small `pmf-ops-shortcuts.json` holding only
  the shortcuts you changed, so it stays valid across upgrades. Importing
  replaces your current overrides.

Changes take effect immediately and are saved with the rest of your settings, so
they survive a restart.

### Deliberately not bound

| Key | Why |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>R</kbd> | Reserved for the shell's reverse history search. PMF Ops never reloads on it — a reload would destroy every open session. |
| <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>A</kbd>, <kbd>Ctrl</kbd>+<kbd>E</kbd>, <kbd>Ctrl</kbd>+<kbd>O</kbd> | Passed to the remote shell so `vim`, `nano` and bash line editing behave normally. |
| <kbd>F5</kbd> | Blocked — it would reload the window and close every terminal. |

Nothing stops you binding one of these yourself, but scoping it to
**Everywhere** will take it away from the remote shell.

---

[← Back to the README](../README.md)
