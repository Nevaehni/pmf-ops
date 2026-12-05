# AI agent access

How Claude Code, Claude Desktop, Codex and other MCP clients reach your infrastructure through PMF Ops without ever seeing a credential.

[← Back to the README](../README.md)

---



Claude Code, Claude Desktop, Codex, Gemini CLI and anything else that speaks
[MCP](https://modelcontextprotocol.io) can list your servers, run commands, browse/edit files, copy files to and
from servers, and check metrics through PMF Ops. The agent asks for a server by its friendly name; PMF Ops
resolves the real connection, enforces per-capability policy, and can stop and ask you before
anything sensitive runs.

Cloud servers — Google Cloud, AWS and Azure — are addressable the same way, under the same
permissions. They are the one kind of server where serving an agent means running a program on *your*
computer rather than only on a remote host, because that is what reaching them requires. What
bounds that, and how to opt out of it, is in
[AI-SECURITY.md](AI-SECURITY.md#cloud-servers-where-an-agents-input-does-reach-an-argv).

![AI agent → MCP → PMF Ops policy → approval → SSH/SFTP/database → servers](images/ai-mcp-architecture.svg)

**An AI agent connected through PMF Ops never receives:**

- SSH passwords
- SSH private keys or passphrases
- Database passwords or connection-string credentials
- Vault secrets — there is no MCP tool that can read the Vault at all
- Sudo or root access — unrestricted shells (`sudo -i`, `su`, ...) are refused on every profile but one: a session you have put on Bypass (see [Permission profiles](AI-MCP.md#permission-profiles))

It only ever gets a friendly server name, whatever a capability's ALLOW/ASK/DENY setting permits,
and redacted text output. See [AI-SECURITY.md](AI-SECURITY.md) for the full threat model —
including what this design does **not** claim.

![PMF Ops's AI & MCP overview screen](images/ai-mcp-overview.png)

### One choice: the profile

Each session gets one **profile**, and only you can set it, in the PMF Ops window:

| Profile | What the agent can do |
|---|---|
| **Read only** | Look around, never change anything |
| **Ask first** | Every read runs; you approve every change before it runs |
| **Auto** | Routine work runs; sudo and risky actions — destructive commands, database writes, tunnels, server changes, VPN starts, CI runs — ask |
| **Bypass permissions** | Nothing asks and nothing is refused, except on Protected targets. Audited as such |
| **Custom** | An access group you pick, exactly as written |

The first four need no setup. None of them short of Bypass reads `/etc/shadow`, SSH keys or shell
history. Every `execute_command` counts as a change, so on Read only the agent uses `read_file`,
`list_files` and the other read tools instead.

**Custom** is for a policy the four do not express. An **access group** is a per-capability
ALLOW/ASK/DENY policy with file-path rules on top. Five ship with PMF Ops: **Read Only**,
**Commands, no writes**, **Read & Write**, **Sudo Access** and **Full Access**, and you can create
your own:

<p align="center">
<img src="images/ai-access-groups.png" alt="Access group capabilities: each one ALLOW/ASK/DENY" width="49%" />
<img src="images/ai-access-groups-assignment.png" alt="File path rules and per-server/workspace assignment" width="49%" />
</p>

Two settings hold whatever the profile:

- **Protected.** Mark a workspace or server Protected and every change there is asked for — Auto,
  Custom and Bypass included.
- **Restrictions.** Assign an access group to a workspace or server to hold it below what any
  session would otherwise get, or assign **No AI Access** to take it out of reach. A restriction
  narrows every profile except Bypass; No AI Access holds even there. A session's
  **Effective access** panel lists the restrictions in its reach, with a Remove button on each.

So to hold a production box against a Bypass session, mark it Protected or set it to No AI Access.
[Permission profiles](AI-MCP.md#permission-profiles) has the details, including exactly what Bypass
does not lift.

### A worked example

**You ask Claude Code:** *"Check my production Nginx server."*

1. Claude Code calls PMF Ops's `list_servers` tool. It gets back friendly names for whatever
   the session's workspace(s) and profile can see — say, `Nginx Server Prod` — never a hostname,
   IP or username.
2. It calls `get_server_metrics` (or `execute_command` with something like `systemctl status
   nginx`) naming that server. PMF Ops resolves `"Nginx Server Prod"` to the real server record,
   checks the session's profile and any restriction on that server, and — if the answer is ALLOW — looks up the actual
   SSH credential from your OS keychain and connects. If it's ASK, the request sits in
   **Approvals** until you decide.
3. The command runs over a normal SSH connection, the same one an interactive terminal session
   would use. Output is scanned for known secrets and secret-shaped patterns and redacted before
   it's returned.
4. Claude Code sees the result — CPU, memory, `systemctl` output, whatever was asked for — and
   reports back to you. It never saw the server's IP, its username, or the key that authenticated
   the connection. The whole exchange is in the **Audit Log**, alongside anything else PMF Ops
   allowed, asked about, denied or failed:

![Audit Log showing agent, session, workspace/server, action and outcome](images/ai-audit-log.png)

**Git and other SSH from the server.** When **Forward SSH agent** is on for a connection, an
agent's commands there get the same forwarded agent as your terminal, with the same keys. A vault
key still asks you before each signature, so a `git push` the agent starts shows a prompt naming
the key, unless you chose **Always allow** for that key, host and server. The agent never receives
the key itself.

**Working in your terminal.** When you are stuck, an agent can work in your own terminal with
you: it lists the terminals you have open on servers, including where each sits in a split tab (so
"the one on the right" means something to it), reads the screen and that server's command
history, and types commands that you see typed and run. Those commands follow the same rules and
approvals as any other command it runs. A tab with an agent in it shows a pulsing agent icon;
hover it for who. Your local shells are never offered to an agent.

**Copying files.** An agent can copy a file between a server and your computer, binary or text,
over SFTP, without you setting anything up: `download_file` fetches one, `upload_file` sends one.
On your side the only folder involved is **Downloads/PMF Ops**: downloads are saved there, never
replacing a file already in it, and only files in it can be uploaded. To send something else, put
it in that folder first. On the server, a download is checked against the read path rules and an
upload against the write path rules, like reading and writing a file, and they ask whenever the
profile says so. To copy between two servers, ask the agent to download from one and upload to
the other.

### Connecting an agent

The quickest route is **AI & MCP → Overview → Connect an agent**. One click turns on the bridge,
creates a session on the profile you picked, and hands it to the client. It writes no workspace
assignment, so it never holds a later session below this one.

The profile you pick here, and on the **New session** form, is remembered: both open on it the next
time, so connecting again does not quietly start a session on Auto. It is not the default profile
under **Security**, which also decides what CLI-paired and OAuth sessions start in:

| Button | What it does |
|---|---|
| **Connect Claude Code** | Writes the entry, token in its `Authorization` header, into `~/.claude.json` — used by the terminal CLI and by Claude Desktop's **Code** tab alike. Start a new session to pick it up. The same `claude mcp add` command is copied too, for another machine |
| **Connect Claude Desktop** | Writes the bridge entry into `claude_desktop_config.json`, merging with whatever is already there. Refuses while Claude Desktop is open: it rewrites that file from memory and would drop the entry |
| **Connect Codex** | Writes a managed `[mcp_servers.pmf-ops]` block into `~/.codex/config.toml` |

Existing config files are backed up first, other MCP servers in them are left alone, and running a
button again replaces its own entry rather than adding a second one.

**Why Claude Code gets a header, not a sign-in.** Claude Desktop's Code tab will not open a sign-in
page that is not `https`, and PMF Ops's OAuth pages are on `http://127.0.0.1`. An `pmf-ops` entry
added by hand, with no header, signs in fine from the terminal CLI and shows **Connect** forever in
Desktop ("Refused to open sign-in URL for pmf-ops: must be https"). The button replaces such an
entry — including a project-scoped one of the same name, which would otherwise win in that folder. A workspace you have already
assigned to an access group — including **No AI Access** — is never reassigned.

There is also a CLI, if you would rather not click:

| Command | What it does |
|---|---|
| `pmf-ops claude` | Registers PMF Ops with Claude Code (`claude mcp add`) and launches it — a one-time pairing code appears in PMF Ops instead of copying a token by hand |
| `pmf-ops codex` | Same, for Codex — writes a managed block into `~/.codex/config.toml` |
| `pmf-ops run -- <command>` | Same pairing flow for any other MCP-aware CLI, via `PMF_OPS_MCP_COMMAND`/`PMF_OPS_MCP_ARGS` |

The CLI was called `pmf-ops` before the rename to PMF Ops; that name still runs the same program.

> On macOS the `pmf-ops` command is not added to your `PATH` by the installer — only the Windows
> installer does that. Use the Connect buttons, or call the launcher inside the app bundle directly.

Every other client connects over **Streamable HTTP** with a URL and a bearer token that
PMF Ops's own **Security** tab generates for you:

![Security tab: enable toggle, port, approval timeout, and connection snippets](images/ai-security.png)

**Claude Desktop is the exception** — it cannot use that URL. See
[Connecting Claude Desktop](#connecting-claude-desktop) below.

### Adding a token manually

Not every client has a one-command launcher yet:

![Creating an AI agent session under AI & MCP → AI Agents](images/ai-agents.png)

1. **AI & MCP → AI Agents → New AI agent session** — pick a workspace and a profile (and, for
   Custom, an access group), then **Create session**.
2. The token is shown **once**, next to a ready-made JSON block — click **Copy JSON config**, or
   copy the raw token if you'd rather write the entry yourself.
3. Paste it into the client's own MCP config file, under `mcpServers`.
4. Restart the client.

```json
{
  "mcpServers": {
    "pmf-ops": {
      "type": "http",
      "url": "http://127.0.0.1:<port>/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Claude Code** needs no file editing at all — one command registers the same thing:

```bash
claude mcp add -s user --transport http pmf-ops http://127.0.0.1:<port>/mcp --header "Authorization: Bearer <token>"
```

### Connecting Claude Desktop

Claude Desktop **does not read `url` or `headers`** from `claude_desktop_config.json`. Entries in
that file are launched as stdio subprocesses; Desktop's remote-server support is a separate
account-level Connectors feature with nowhere to put a bearer token for a `127.0.0.1` address.

PMF Ops ships a stdio bridge for exactly this case — a pure protocol relay that forwards
messages to the same authenticated HTTP endpoint, so a stdio-only client gets the identical
policy, approval and audit path (`src/cli/bridge.ts`).

The short way is the `pmf-ops` CLI the installer puts on your `PATH`. After you have run
`pmf-ops claude` once, its bridge reads the session that run paired, so the entry needs no
token:

```json
{
  "mcpServers": {
    "pmf-ops": { "command": "pmf-ops", "args": ["bridge"] }
  }
}
```

Or point Desktop straight at the bundled bridge by its full path, with a token of its own:

```json
{
  "mcpServers": {
    "pmf-ops": {
      "command": "/Applications/PMF Ops.app/Contents/MacOS/PMF Ops",
      "args": [
        "/Applications/PMF Ops.app/Contents/Resources/app.asar.unpacked/out/cli/index.js",
        "bridge", "--port", "<port>"
      ],
      "env": { "ELECTRON_RUN_AS_NODE": "1", "PMF_OPS_MCP_TOKEN": "<token>" }
    }
  }
}
```

On **Windows**, the two paths become `%LOCALAPPDATA%\Programs\PMF Ops\PMF Ops.exe` and
`%LOCALAPPDATA%\Programs\PMF Ops\resources\app.asar.unpacked\out\cli\index.js`.

The config file lives at `~/Library/Application Support/Claude/claude_desktop_config.json` on
macOS and `%APPDATA%\Claude\claude_desktop_config.json` on Windows. Quit Desktop completely
before editing it — Desktop writes its in-memory copy back over the file while it runs, and an
entry added meanwhile is lost — then open it again.

`ELECTRON_RUN_AS_NODE` makes PMF Ops's own bundled Electron binary run the bridge as plain
Node, so nothing has to be installed separately and none of this depends on what is on your
`PATH` — which Claude Desktop does not inherit from your shell.

> **Give the Desktop session no expiry.** Set **Expires** to *Never* when creating it. The
> default is 60 minutes, after which Desktop silently stops being able to reach PMF Ops until
> you issue a new token.

The token is shown only once and stored only as a hash — if you lose it, revoke that session
under **Active Sessions** and create a new one rather than hunting for it:

![Active Sessions: every session that exists, with Revoke and Stop all AI access](images/ai-active-sessions.png)

**Full technical guide (architecture, sessions, Access Groups, pairing, troubleshooting):**
[docs/AI-MCP.md](AI-MCP.md). **Threat model:** [docs/AI-SECURITY.md](AI-SECURITY.md).

---

[← Back to the README](../README.md)

### The Chat tab

The **Chat** tab is a conversation with Codex inside PMF Ops. It runs the Codex CLI you have
installed (`npm install -g @openai/codex`) as `codex app-server`, signed in with your own
ChatGPT account. PMF Ops never asks for or stores an API key.

- **Connected without setup.** Opening the tab turns on the MCP server if it is off, and gives
  Codex its own session, listed as *Codex (PMF Ops chat)*. The token reaches Codex only in its
  environment, never on its command line. An entry for PMF Ops in your own Codex config is
  switched off for this process, so the chat does not connect twice.
- **Server access is PMF Ops's, not Codex's.** The access menu under the message box is the
  profile of the chat's PMF Ops session, the same profiles as on AI & MCP: Read only, Ask, Auto
  or Bypass. It decides what Codex may do on your servers and databases through PMF Ops. It is
  not a Codex mode like plan or auto-edit. The chat starts on the profile picked on AI & MCP and
  remembers your choice. Read only also declines anything that is waiting for your approval.
  Bypass asks for confirmation before it is set, and protected targets still ask.
- **You approve in the conversation.** When the profile holds an action for approval, the
  request appears above the message box: allow once, allow for this chat, or deny. Codex's own
  "may this MCP tool run?" question for PMF Ops is answered by PMF Ops, because the profile
  above is the gate. Questions from any other MCP server are shown to you.
- **Its own shell is read-only.** Codex runs in a read-only sandbox in a folder of its own under
  PMF Ops's data folder, and asks before running anything that needs more. It reaches your
  servers through PMF Ops's tools, not through that shell.
- **Locked workspaces stay out.** The session covers the workspaces that are not locked, and
  the ones you have unlocked since PMF Ops started. Unlocking one while the chat runs adds it
  to the chat's session at once. Locking it again in the window does not take it away from a
  running chat; restart the chat for that.

**Started in the background.** Once the Chat has been used, PMF Ops starts Codex five seconds
after it opens, so the Chat tab and the terminal's command helper answer at once instead of
starting Codex first. It does nothing to how fast PMF Ops itself starts, and it only happens
when Codex is installed and the MCP server is already on: starting in the background never
turns the MCP server on. Turn it off under **Settings → Terminal → Start Codex in the
background**.

**Usage at a glance.** While Codex runs, short bars in the status bar (left of the version),
beside the model picker in the Chat and in the command helper show how much of your Codex
plan is used: one bar per usage window, the 5-hour window above the weekly one. A plan with
a weekly limit only has one bar. Next to them is the highest percentage. The bars are drawn
in Codex's colour and turn amber from 70% and red from 90%. Hovering opens a card with each
window's percentage and when it resets, plus your plan and credits; clicking opens the full
`/usage` card in the Chat. The numbers are only what Codex reports (`account/rateLimits/read`,
read when Codex starts, after each answer, and every five minutes while PMF Ops has focus):
the bars are grey while the first reading is on its way, and absent when Codex is not running.

The model and reasoning effort are chosen next to the message box. Images can be attached with
the paperclip, by drag and drop or by pasting; text files are added to the message as text.
A message appears in the conversation as soon as it is sent, marked *Sending…* until Codex has
taken it up; if it cannot be sent it goes back into the message box.
Sent messages can be edited, which continues the chat from that point as a new conversation and
archives the old one. Text anywhere in the conversation can be selected and copied with
Ctrl+C (Cmd+C on macOS) or the right-click menu, and each message has a copy button. The header starts a new chat, sets the
chat's width and exports it as Markdown, and conversations can be renamed, archived, deleted one
by one or all at once. The list of chats is the page's sidebar: the sidebar button in the title
bar, or Ctrl+B, hides and shows it.

**In its own window.** The pop-out button in the chat's header moves the Chat into a window of
its own, so it stays open while the main window shows a terminal or anything else. The pin in
that window's bar keeps it above other windows. The conversation carries on as it was, nothing
is reloaded, and **Put back** (in that window, or on the Chat page) or closing the window brings
it back to the Chat tab. In a narrow window the list of chats is hidden.

**Improve prompt and Compare.** Beside the model picker, **Improve prompt** has a fast,
low-cost model look at the server with read-only checks and rewrite your message with what it
found before Codex answers (see the [terminal's command helper](terminal.md) for the details,
which are the same). **Compare**, beside Send, answers a message twice, as written and with
Improve prompt, side by side. Comparing runs in read-only mode: both answers come from the
read-only Codex, each on a copy of the conversation, so neither can change anything on a
server. **Keep this one** makes that copy the conversation, deletes the other, and moves the
earlier conversation to the archive (it is never deleted); **Keep neither** deletes both
copies. Compare does not send images.

**The `/` menu.** Typing `/` at the start of a message opens a menu with two groups. Type to
filter, use the arrow keys and Enter (or click) to choose, and Escape to close it.

- **Commands** are PMF Ops's own, and choosing one runs it at once; nothing is put in the
  message.
  - `/usage` asks Codex for your plan's usage limits (`account/rateLimits/read`) and shows them
    as a card in the conversation: each window, such as 5 hours or a week, how much of it is
    used, and when it resets, as Codex reports them. The card is not sent to Codex.
  - `/compact` asks Codex to summarise the open conversation so far (`thread/compact/start`), to
    free room for more. It is offered once the conversation has a message, and asks you to wait
    if Codex is still answering. *Compacting the conversation…* shows until Codex has done it, then the
    conversation is marked *Compacted*.

  Codex cannot say in advance which of these it supports. Each is offered until the installed
  Codex answers that it does not know the method; then the chat says so, and that command is
  not offered again for that Codex version. After an update to Codex it is tried again.
- **Codex skills** are the ones Codex ships with, ones from plugins, and your own in
  `~/.codex/skills`. Choosing one inserts it as `$name`, which is how Codex is told to use it;
  `$` at the start of a word opens the same menu with skills only. The list is what Codex
  itself reports (`skills/list`); PMF Ops does not keep a list of its own. It is cached, so the
  menu opens at once, and read again in the background once a day, when Codex is updated, or
  when Codex says your skills changed. If Codex cannot be asked, the last list is used; with
  none yet, the menu says so and offers none.

Codex's other terminal commands, such as `/model` or `/status`, are part of its terminal
interface, which the chat does not run, so they are not offered: the model, access profile and
the rest are the menus under the message box.

Images attached to a message are kept in the chat's folder for a month, so Codex can read them.
Deleting all data in Settings removes that folder too.

Conversations are Codex's own, so they also appear in `codex resume` when run from that folder.

## Handing an alert to an agent

**Ask AI**, on a failed unit or full disk in Server health and on an alert card in the Alerts
inbox, starts Claude Code or Codex in a new local terminal to diagnose the problem and propose
a fix. You pick the agent and one of two profiles:

| Profile | What the agent can do through PMF Ops |
|---|---|
| **Ask first** (default) | Read anything the session can reach. Every change is held for your approval. |
| **Read only** | Read anything the session can reach. Every change is refused. |

What enforces this is the PMF Ops MCP session, not the prompt. Each handoff creates a new
session in that profile, scoped to the alert's workspace only, that expires after 24 hours.
Main refuses a handoff in any other profile. The agent is pointed at that session and no other:

- **Claude Code** starts with `--strict-mcp-config`, so MCP servers from your own config,
  including a PMF Ops entry with a broader session, are not loaded.
- **Codex** gets its `pmf-ops` entry overridden for that run: the bridge reads the handoff
  session's token from a file and the entry's environment is replaced, so a token in your
  `~/.codex/config.toml` is not used. Codex also runs with `--sandbox read-only`.

The token is written to a `0600` file in a new private temporary directory; the line typed
into the terminal names only a launcher script there. A protected workspace has to be
unlocked first, and the MCP server is switched on if it was off.

The profile governs what the agent does **through PMF Ops**. Commands the agent runs on your
own computer are governed by the agent's own permission settings. The session appears under
**AI & MCP → Agents**, where you can revoke it.

