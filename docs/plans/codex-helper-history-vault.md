# History limits, database query history, database credentials in the vault, and the Codex helper

> **Status: design, 2026-12-05. Not built.** Agreed with the maintainer in
> conversation: everything new on the AI side is built on Codex only, on the
> one Codex process the Chat tab already runs (approach A in §2). Built in the
> order of §3 to §6, one release-notes entry per part.

## 1. Why

Four requests from daily use, in one design because they share settings and
storage:

1. **History grows without a limit people can see or set.** Terminal command
   history keeps up to 5,000 commands for 90 days; the clipboard keeps 50.
   Database queries will have a history too. People want one number they
   control, with the oldest entries dropped when a new one would go over it.
2. **The Query view forgets.** Nothing that was run, nor what it returned, is
   kept; a useful query has to be kept somewhere else.
3. **Database credentials do not show up as databases in the vault.** The
   vault has a *Databases* category and a `database` kind, but only the
   hand-added connection path creates one. An import, and the vault's own
   "keep these in the vault" offer (`credentialMove.ts`), file a database
   password as a `login` and a connection string as a `key`, so they land
   under *Logins* and *Keys*.
4. **The AI command helper is slow to start, hard to see, and only does one
   thing.** It sits at the bottom of the terminal, starts a fresh CLI for every
   question, cannot take a screenshot or a file, cannot look at the server, and
   cannot turn into a conversation. Nobody can see how much Codex usage is left
   without typing `/usage` in Chat.

**Success:** the Chat tab and the helper answer their first question without a
cold start; usage left is visible at a glance; a helper question can become a
saved Chat conversation; an optional, cheap, read-only "improve prompt" step
makes answers fit the actual server; history never grows past what the user set.

## 2. Approaches considered for the AI part

- **A. One shared Codex process for everything (chosen).** The Chat tab already
  runs one long-lived `codex app-server` (`services/codexChat.ts`). The helper's
  command mode and chat mode use it too. Warm-up is starting that one process
  early; a helper conversation is a Chat-tab conversation from the start, so
  *Open in Chat* only switches view.
- **B. A separate Codex process for the helper.** Isolated from Chat, but double
  the memory and warm-up, and a conversation has to be copied to move to Chat.
- **C. Keep one-shot `codex exec` for command mode, app-server for the rest.**
  Smallest change, but every command answer still pays a cold start, which is
  what this work exists to remove.

**One addition to A, for safety:** everything that must never change a server
(the helper's command mode, improve-prompt and compare) runs on a second, small
Codex process that is connected only to a **read-only** PMF Ops session (§6.4).
Codex's MCP servers are configured per process (`overridesFor`), so the only way
to guarantee that such a step cannot reach the Chat's writable session (which can
be on Bypass) is not to give that process the writable one at all. The Chat and
the helper's chat mode use the main process. Both are warmed (§6.1).

**Claude** is out of scope for everything new (the maintainer's call: running
Claude Code from another app risks the user's account). The helper's existing
Claude path stays as it is for people who only have Claude, with none of the new
features (§6.3).

## 3. History limits

**Setting:** `historyLimit: number`, default **200**, range 20 to 5,000, under
Settings → Terminal, beside the command-history and clipboard switches, labelled
"Entries to keep" with one line: "When a new entry would go over this, the oldest
is removed." It applies to:

| Store | Today | With the limit |
|---|---|---|
| Terminal command history (`services/commandHistory.ts`) | 5,000 across all connections, 90 days | `historyLimit` **per connection** (`target`), 90 days kept as an outer bound |
| Clipboard history (`store/clipboardHistory.ts`) | 50, memory only | `historyLimit` in total, memory only |
| Database query history (§4) | does not exist | `historyLimit` **per database connection** |

Per connection, not in total (my call): with 200 in total, one busy server would
push every other server's history out. The total stays bounded: a limit times
the number of connections, and the 90-day age limit still applies.

**Behaviour:** adding entry 201 of a connection removes that connection's oldest,
in the same write. Lowering the limit trims every store at once (main rewrites
the file once). Raising it never brings anything back.

**Existing history (the maintainer's call):** the first launch after the update
cuts every connection's terminal history to its newest 200, the same as for a
new install. The setting is where to raise it, and its hint says plainly that
raising it keeps more from now on and does not bring back what was removed.

**Plumbing:** main does not read renderer settings except through a push. Add
`history.setLimit(n)` to preload and `ipcMain.handle('history:setLimit')`, sent
from `store/persist.ts` at startup and on change, like `ssh.setPoolIdle`. Main
validates the range and **trims nothing until the renderer has sent the limit**
(until then appends are kept and checked against the limit when it arrives), so
an append before the setting arrives can never cost a user who set 5,000.

**Size budget (my call):** a count alone does not bound disk use when entries
carry output or results. Each store also keeps a byte budget of **50 MB per
file**. When a write would go over it, the *output or result* of the oldest
entries is dropped first (the entry stays, marked "output no longer kept");
entries themselves are only ever dropped by the count. Query results are kept in
the same sealed file (they are capped at 64 KB each, §4.1), so the budget covers
them without a second store.
`commandHistory.ts`'s `retain()` becomes per-target and trims on every append,
not every 100th (the append already holds the list in memory; the file is
rewritten only when something was dropped, as `pruneCommandHistory` does now).

**Tests:** per-target trimming on append; lowering the limit trims; the clipboard
cap follows the setting; out-of-range values are refused in main.

## 4. Database query history and saved queries

### 4.1 History

Every query run from the Query view is recorded, success or failure, with:
`{ id, at, dbId, database, text, ok, error?, elapsedMs, rowCount?, result? }`.

- **Result:** what the grid showed, capped at the first **100 rows** and
  **64 KB** serialized, with `truncated: true` when cut. A `json`, `value` or
  `message` result is kept the same way, capped at 64 KB.
- **Redaction:** the query text goes through the same pattern redaction as
  command history, plus SQL credential forms: `PASSWORD '…'`,
  `IDENTIFIED BY '…'`, `WITH PASSWORD = '…'`, Redis `AUTH …`. Results are not
  redacted (they are the user's own data) but are sealed like everything else.
- **Storage:** `pmf-ops-query-history.jsonl`, the same sealed-line contract as
  `pmf-ops-command-history.jsonl` (`safeStorage`, written only with a real
  keyring, otherwise kept in memory for the session). Not synced, not in backups,
  removed by *Delete all data*.
- **Settings:** a switch *Keep query history* (default on) and *Keep results*
  (default on), under Settings → Databases, mirroring the terminal's pair.
- **UI:** a *History* button in the Query view's toolbar opens a panel beside
  the editor, newest first, grouped by day like the terminal's History. A row
  shows the query's first line, time, duration and row count, or the error in
  red. Click: puts the query in the editor. *Show result*: opens the stored
  result in the same grid, marked "Result from <time>, first 100 rows" when cut.
  Search box; *Clear* with the in-app confirm.

### 4.2 Saved queries

- A *Save* button (and Ctrl+S in the editor) asks for a name and saves the
  editor's text. A *Saved* list sits in the same side panel as History, on its
  own tab.
- Stored on the database connection record (`DatabaseConn.savedQueries?:
  { id, name, text, savedAt }[]`), so they travel with the connection the same
  way its name and host do. Capped at 200 per connection; text capped at 64 KB.
- Click puts the query in the editor; rename and delete from a right-click menu
  (delete asks first, like every delete).
- Query text is the user's own and is not redacted, but the save dialog says
  once, in one line, that saved queries are stored with the connection and sync
  with it.

**Tests:** recording on success and failure; redaction of the SQL forms above;
result capping and the `truncated` flag; per-connection limit; saved queries
survive a reload and are removed with their connection; new data file listed in
`ALL_DATA_FILES`, `NOT_SYNCED` and `tests/backup.test.ts`'s expected list.

## 5. Database credentials in the vault

- `credentialMove.ts` files a database's password as a **`database`** entry,
  not `login`, and a connection string as a `database` entry too, with the
  connection string in the secret slot and a `connection-string` tag (today it
  is a `key`). `url` is `host:port`, `username` the connection's user, name the
  connection's name.
- The connection-string picker in `AddDatabaseModal` (today `kind === 'key'`)
  also lists `database` entries tagged `connection-string`; `resolveDbSecrets`
  already reads `entry.password` whatever the kind, so nothing changes there.
- **Existing entries are moved, once:** on first unlock after the update, a
  `login` or `key` entry that is referenced by a database connection
  (`vaultEntryId` / `vaultUriEntryId`) **and by nothing else** (no server, no
  other kind of record) is re-kinded to `database`. One referenced by a server
  as well is left alone. The pass is idempotent and records that it ran.
- The stale comment in `credentialResolver.ts` (~L400, "so no new vault kind")
  is corrected.

**Tests:** a moved database password becomes `database`; a connection string
becomes `database` with its tag and still resolves; the one-off move leaves a
shared entry alone and runs once.

## 6. Codex: warm-up, usage, the helper, improve-prompt, compare

### 6.1 Warm-up

- Main starts the Chat's Codex (`codexChat.start()`, including `connectPmfOps`)
  and the read-only process (§6.4) **five seconds after the window has finished
  loading**, un-awaited, only when Codex is installed and signed in last time,
  and only if *Start Codex in the background* (Settings → AI, default on) is on.
  It then reads `account/read`, `model/list` and `account/rateLimits/read` once,
  so the Chat tab and helper open on cached answers.
- **It never turns the MCP server on (my call).** `connectPmfOps` switches the
  MCP server on; warm-up runs only when it is already on, and otherwise starts
  nothing. The first use of Chat or the helper still turns it on, as Chat does
  today, so after that first use warm-up works on every launch.
- **Workspaces unlocked later (my call).** Today the Chat's session reaches the
  workspaces unlocked at the moment it is created, and Chat is created when the
  tab is first opened. Warm-up creates it at launch, before anything is unlocked.
  So that warm-up changes nothing about what the Chat can reach, unlocking a
  workspace during the run adds it to the running Chat and read-only sessions:
  the same set they would have had if the tab had been opened after the unlock.
  Locking it again removes it.
- It never runs before the window is shown and never blocks anything: a failure
  is logged and the first real use starts it the normal way.
- The renderer's lazy chunk preload (`App.tsx`'s idle preload) is unchanged.

### 6.2 Usage ring

- **Data:** `account/rateLimits/read` (already parsed by `readUsage` in
  `shared/codexChat.ts`): the 5-hour (`primary`) and weekly (`secondary`)
  windows, each `usedPercent` and `resetsAt`, plus plan and credits. Main reads
  it at warm-up, after each completed turn, and every 5 minutes while the
  process runs and a window is focused; it also handles a rate-limit
  notification if Codex pushes one (check the installed protocol; handle it if
  present, rely on the reads if not). Broadcast as a `codexChat:usage` event;
  renderer store `codexUsage`.
- **Ring:** an SVG ring, 14 px in the status bar, with two arcs: the outer arc is
  the 5-hour window, the inner arc the weekly one, each filled by *used*. Colour
  is the Codex colour (ink: near-black on light themes, near-white on dark, a
  token in `tokens.css`), turning `--warn` at 70% and `--danger` at 90%, the
  same thresholds as the existing `UsageCard`. Nothing is shown when Codex is
  not installed or not signed in; a grey ring when the numbers are not read yet.
- **Hover:** "Codex: 5-hour 42% used, resets 16:40. Weekly 18% used, resets
  Tue 09:00." plus plan and credits when present. Click opens the Chat tab's
  `/usage` card.
- **Placed:** in the status bar just left of the version chip; in the Chat tab's
  header beside the model picker; in the helper's header (§6.3). One component,
  three sizes.

### 6.3 The command helper

**Placement.** A panel centred in the terminal (horizontally and vertically),
`min(760px, 100% - 32px)` wide, over a light scrim on that pane only. Esc or a
click on the scrim closes it and gives focus back to the terminal. Same
shortcut (Ctrl+Shift+Space) and toolbar button as today.

**Header.** Mode switch (*Command* | *Chat*), improve-prompt toggle (§6.4), the
usage ring, and *Open in Chat* (chat mode only).

**Input.** A text box that grows to 6 lines; paste or drop images and text
files, or the paperclip, with the Chat tab's rules (`chatFiles.ts`: images up
to 10 MB, text files up to 256 KB, at most 10). Images go through the existing
`codexChat:attach` path.

**Engine (my call, from "focus on Codex").** Whenever Codex is installed the
helper uses it, whatever `aiCommandEngine` says; that setting and its picker stay
for *Why did this fail?* and the bug-report draft, which are not changed here.

**Command mode (default).** The goal is one command, and it never acts: it runs
on the **read-only process** (§6.4), so it can look at the server to get the
command right but can never run one itself, whatever profile the Chat is on.
Each question is a turn on a **helper thread** started with a different working
folder (`<userData>/chat-helper`), so these threads never appear in the Chat
tab's list (`thread/list` filters on `<userData>/chat`). Instructions are
today's `SYSTEM_PROMPT` (one command, no Markdown, placeholders), plus the
server's OS, shell and working directory as today. The answer shows the command
in a code block with a one-line explanation, and *Insert* (no Enter, as now),
*Copy* and *Ask again*. Enter inserts; Shift+Enter asks again. Helper threads
older than 7 days are deleted on start. The model is the Chat's model unless
Settings → AI names one for the helper.

**Chat mode.** A turn on a normal Chat thread (`<userData>/chat`), so it is a
Chat-tab conversation from its first message, named from that message. The first
message carries the tab's context (server name, OS, working directory) as a
short preamble. It runs under the Chat's own access profile (the Chat tab's
picker). Replies show in the panel, compact; *Open in Chat* opens the Chat tab
on that conversation. Turning the switch back to *Command* starts a fresh
command question; the conversation stays in Chat.

**Without Codex.** If only Claude is installed, the panel opens in command mode
with today's one-shot Claude behaviour; the Chat switch, improve-prompt and the
ring are shown disabled with "Needs Codex". Nothing new is built for Claude.

### 6.4 Improve prompt

**What it does (the help text, shown from an ⓘ beside the toggle):**
"Before your question is answered, a fast, low-cost model looks at the server
with read-only checks (what is installed, running and configured, recent
logs) and rewrites your question with what it found. Answers take a few
seconds longer. It can never change anything on the server."

- **Where:** a toggle in the helper (both modes) and in the Chat composer.
  Remembered per surface (`aiImprovePrompt: { helper?: boolean; chat?: boolean }`,
  default off).
- **Model:** Settings → AI → *Model for improving prompts*, default the cheapest
  Codex model on offer: the first `model/list` entry whose id contains `luna`,
  else the list's default; effort `low`.
- **Read-only process:** a second `CodexChat` instance with the MCP server key
  `pmf-ops-read` and its own token, bound to a PMF Ops session created in the
  **Read only** profile (`setSessionMode('readOnly')`). **Scope (my call):** the
  same workspaces as the Chat's session, so one session serves the helper on any
  server, the Chat and compare at the same time, with no restarts and no
  queueing; it is read-only, and it reaches nothing the Chat cannot. Warmed with
  the main process (§6.1); started on first use otherwise; never stopped while
  the main one runs.
- **Local terminals (my call):** improve-prompt is shown disabled in a local
  terminal's helper, with "Improve prompt reads a server; this terminal is on
  this computer." Command mode still works there. Today Read only refuses every shell command
  (`effectiveCommand` passes `mutating=true`), so this step uses the built-in read
  tools (metrics, host facts, files, services, cron, containers, logs). That is
  a known limit, not something to work around here.
- **Flow:** the original prompt plus the server context goes to an ephemeral
  thread on the read-only process with instructions to gather at most a few
  facts relevant to the request and return only a rewritten prompt. **Time limit
  20 seconds**: on expiry the turn is interrupted and the original prompt is used,
  with "Improve prompt took too long; sent as written." The rewritten prompt is
  then sent as the real turn. It is shown folded above the answer as
  *Improved prompt*, so the user can see what it learned; no extra click.
- The ephemeral improve threads use the `<userData>/chat-helper` folder and are
  deleted with the helper threads.

### 6.5 Compare (Chat tab)

- A *Compare* button beside Send, enabled when improve-prompt is available.
  It runs the same message twice: **A** as written, **B** with improve-prompt.
- **Read only, said up front:** both runs go to the read-only process (§6.4).
  The button's tooltip and a banner above the two answers say "Comparing runs in
  read-only mode: neither answer can change anything on a server."
- **Mechanics:** each run is a `thread/fork` of the current conversation at its
  latest turn, created on the read-only process in the Chat folder. The two
  answers are shown side by side; *Keep this one* makes that fork the
  conversation (the Chat switches to it, resumed on the main process with the
  normal profile) and deletes the other fork. **The original conversation is
  archived, never deleted (my call)**: it holds everything up to the comparison
  and stays in the Chat's archive. *Keep neither* deletes both forks and returns
  to the original. A new conversation compares by starting two threads instead of
  forking. Anything holding the old thread id (the open view) follows to the
  kept fork.
- `buildRequest` today requires `beforeTurnId` for `thread/fork`; forking at the
  end needs that relaxed (or the last turn's id passed with "after"). Check the
  installed Codex protocol for which it supports.

### 6.6 Settings → AI additions

- *Start Codex in the background* (default on).
- *Model for the command helper* (default: the Chat's model).
- *Model for improving prompts* (default: Luna, §6.4).
- *Entries to keep* lives under Terminal (§3), not here.

## 7. Non-goals

- Claude support in Chat, the ring, improve-prompt or compare.
- Letting a read-only step run shell commands (needs a read-only command
  classifier; separate work).
- HTTP client history: keeps its own limits (2,000 / 30 days).
- Sharing or syncing query history.

## 8. Anti-goals

- Startup getting slower, or anything AI starting before the window is shown.
- Any path where improve-prompt or compare can change a server.
- A ring that shows a guess: no numbers until Codex has reported them.
- History that silently stops recording when full (it drops the oldest, it
  never refuses the newest).

## 9. Left to the builder

- Exact component split, store shapes, and file names beyond those named here.
- Whether Codex pushes a rate-limit notification, and the exact `thread/fork`
  parameters, from the installed protocol (`codex app-server generate-ts`).
- Visual details of the ring and panel within the existing tokens and
  `.ai-command` styles.
- Docs: `docs/terminal.md` (helper, history limit), `docs/databases.md`
  (history, saved queries), `docs/vault.md` (database kind), `docs/ai-agents.md`
  or `AI-MCP.md` (warm-up, ring, improve-prompt, compare), `SECURITY.md` (the new
  query-history file and the read-only process).

## 10. Decided with the maintainer after review

1. Existing terminal history is cut to 200 per connection on the first launch
   after the update; the user can raise the limit in Settings (§3).
