# Security Policy

PMF Ops handles SSH keys, passwords and database credentials. This page says
how they are stored and protected.

For the AI & MCP bridge's threat model specifically — what an AI agent can and cannot reach, and
where that design's limits are — see [docs/AI-SECURITY.md](docs/AI-SECURITY.md).

## Supported versions

Fixes land on the latest release. There is no long-term support branch yet.

## How secrets are handled

Knowing the design may help you assess a finding.

This covers what PMF Ops writes that bears on a credential, a trust decision,
or a record of what was done. It is **not** a complete directory listing:
preference files (window layout, shortcuts, startup choices, update settings)
are left out, and so are the run directories that hold only pid files and
sockets for the life of a process. `src/main/services/backup.ts` carries the
complete list, file by file, with the reasoning for each inclusion and
exclusion.

| Data | Storage | Protection |
|---|---|---|
| SSH passwords, key paths, key passphrases; credential-proxy token values; **the traffic inspector's CA private key** | `pmf-ops-secrets.json` | Electron `safeStorage` — DPAPI / Keychain / libsecret. Machine and user bound, with one Linux exception: the backend is whichever password store the desktop session offers, and `basic_text` is Electron's name for *no system keyring was recognised*. There `safeStorage` reports no encryption available, and the app refuses to persist rather than store in the clear — so on such a desktop a credential does not survive a restart and has to be entered again; the diagnostics payload names the store as `secretStoreBackend`, beside `secretStore.available`. This is the only file of `safeStorage`-sealed **credentials** — not the only thing the app seals, because the biometric unlock key two rows down is the vault's derived key under the same `safeStorage`, and not everything it persists is sealed at all, because the MCP client configs further down this table hold a live bearer token in plaintext. What is in here includes the root CA the traffic inspector mints: that key can impersonate any site to a machine that trusts the certificate, and it is only ever written sealed — if the OS store is unavailable it is kept in memory for the session and a new authority is minted next launch rather than written in plaintext. **New credentials default to the vault instead**: a server or database password, an SSH key's *material* rather than a path to it, and a whole database connection string. This file remains the fallback — for anything the user chooses not to put in the vault, and for what cannot be vault-backed because it is needed before a master password has been typed. Records written before that keep working untouched. |
| Vault entries | `pmf-ops-vault.json` | AES-256-GCM, key from the master password via scrypt (N=32768). Password never stored. Decrypted entries are sent to the renderer while the vault is **open**, so they live in the renderer's memory too — not only in the main process. The idle timer moves the vault to **secured**, which drops that renderer copy and keeps the key and entries in main so unattended work can still resolve a credential; **locked** is the state where the key is zeroed and nothing resolves. *Why the vault has two shut stages* below is the argument for that split. |
| Biometric unlock key (opt-in, off by default) | main-process memory, or `pmf-ops-vault-bio.json` | The vault's **derived key**, wrapped with Electron `safeStorage`. By default this is held in memory only and dies with the process, so nothing is written to disk. The file exists only if you explicitly choose to keep biometric unlock across restarts. |
| PIN unlock key (opt-in, off by default) | `pmf-ops-vault-pin.json` | The vault's **derived key**, encrypted with AES-256-GCM under a key scrypt derives from a 4 to 12 digit PIN, then wrapped with Electron `safeStorage`. Beside it, a count of wrong PINs, written before each try is checked; the fifth in a row deletes the file. Neither the PIN nor the master password is stored. |
| Workspace passwords | `pmf-ops-wslocks.json` | scrypt verifier with a random salt, compared with `timingSafeEqual`. Not reversible. |
| Trusted SSH host keys | `pmf-ops-known-hosts.json` | SHA-256 fingerprints, plaintext (not secret). |
| SSH agent Always answers | `pmf-ops-ssh-agent-rules.json` | Key name and fingerprint, destination host key and the server a request came through, for each Always allow or Always refuse. Sealed with `safeStorage`; on a machine with no OS keyring nothing is written and the rules last until PMF Ops quits. Never synced. |
| Trusted RDP server certificates | `pmf-ops-rdp-certs.json` | SHA-256 fingerprints, plaintext (not secret). Trust-on-first-use, and a changed pin is refused — the same policy as SSH host keys, because RDP servers are self-signed by default. |
| Which vault entries were written into a host's `.env` | `pmf-ops-env-secrets.json` | **References only** — a server id and a vault entry id, both non-secret. No value is stored. It is resolved out of the vault at redaction time, so a locked vault redacts nothing rather than a plaintext copy being kept on disk to make an output filter nicer. |
| Credential-proxy rules and token records | `pmf-ops-credproxy.json` | Plaintext. A rule names a vault entry rather than carrying a credential, and token **records** are stored while the token values are sealed with `safeStorage` into `pmf-ops-secrets.json` (one row up) keyed by id — so the file can be read, backed up and diffed without yielding a credential. |
| Credential-proxy call log | `pmf-ops-credproxy-audit.jsonl` | Plaintext, append-only, `0600`. Refusal and error text is redacted **before** being capped, never after: capping first can cut the end marker off a PEM block, after which the private-key pattern matches nothing and the body is stored as prose. |
| Job and broadcast approvals | `pmf-ops-job-approvals.jsonl` | Plaintext, append-only, `0600`. What a human was asked before a job ran and what they answered. Titles, hosts and command text go through the same secret redaction at the writer. **Never a job's output.** Kept separate from the AI audit log so that every row in that file is an agent's. |
| Metrics, job output and fleet inventory | `pmf-ops-history.db` | Plaintext SQLite, `0600`, under its own retention. Job output is redacted and capped by the caller before it reaches the store. It holds an inventory of every host, unit and open port in the estate, which is why it is not left readable to other accounts on a shared machine. |
| Backups | user-chosen `.spbackup` file | AES-256-GCM under a passphrase you supply. Credentials are unsealed from the keychain and re-encrypted so the file is portable. |
| Servers, folders, workspaces; HTTP client collections, environments, globals and open tabs | `pmf-ops-data.json` | Sealed with the OS secure store (`safeStorage`). No SSH or database credentials, but every hostname, port, username and group — which is the estate, and worth sealing on its own. The HTTP client's data is here too, and it is **not** credential-free by construction: typed auth secrets (the Bearer, Basic and API-key fields, `Authorization`, `Proxy-Authorization` and `Cookie` header values, and URL passwords) are stripped before every save unless they are `{{variables}}` or vault references, but variables and other headers are saved as the user wrote them — an `X-Api-Key` header on a saved request or a token held in an environment variable is plaintext inside this sealed file, and syncs with the collection or environment when sync is set up. Open tabs and unsaved drafts are in this file too, with the same stripping: they never sync, but like everything here they are inside a backup bundle, encrypted under the backup's passphrase. The editors warn when such a value looks like a credential and offer to move it to the vault, and so does *Set as variable* on a response value. Not the vault's master password: the server list has to render while the vault is locked. On a machine with no OS keyring it is written in the clear, as it always was, and the diagnostics payload reports `dataFile.sealed: false`. |
| The previous copy of that file | `pmf-ops-data.json.bak` | Same. Written before each save so one bad write cannot lose the estate, and sealed with it — including on the migration that first seals the primary, since a sealed file beside a readable copy of itself is not sealed. |
| AI/MCP agent sessions | `pmf-ops-mcp-sessions.json` | Only a SHA-256 hash and a 4-character preview of the bearer token is stored — never the raw token. Also each session's permission profile, Bypass included. |
| AI/MCP audit log | `pmf-ops-ai-audit.jsonl` | Plaintext, append-only, `0600`. Free-text fields are passed through the same secret-redaction as command output before being written, so it should never contain a credential. Rows are **hash-chained** and the most recent one is pinned in the OS secure store, so an edit, a removal or a wholesale replacement is reported in the audit view rather than passing unnoticed. Tamper-EVIDENT, not tamper-proof: the pin is in the user's own keychain and anything running as the user can reach it. What it buys is that rewriting history is no longer editing a text file — it is editing a text file, recomputing a chain, and rewriting a keychain entry. Proof would mean shipping the rows off the machine, which is a different feature. |
| Local terminal sessions | `pmf-ops-local-sessions.jsonl` | Plaintext, append-only, `0600`. One entry when a local shell starts and one when it exits — shell label, resolved path, pid, working directory, exit status. **Never keystrokes and never output.** Kept separate from the AI audit log, which answers a different question. |
| Debug trace (opt-in, off by default) | `pmf-ops-debug.jsonl` | Plaintext, append-only, `0600`, and **written only while Settings → Advanced → Debug mode is on** — deleted each time that switch is thrown, so it holds one reproduction rather than a history. Capped at 8 MB. Records which IPC operation ran, how long it took and whether it failed, plus main's own error output and errors raised in the UI. **Never the arguments to a call**, so passwords, passphrases and key material are absent by construction rather than by filtering; what is recorded still goes through the same secret redaction at the writer. It **does** contain hostnames, IPs, usernames, file paths and command text, which no rule can distinguish from ordinary words — which is why the bug report panel says so before it saves anything, why the report is redacted again when it is built, and why it is saved as a `.zip` (also `0600`) rather than copied to the clipboard. Nothing is uploaded and no GitHub account or token is used: you send the file to the maintainer yourself, or not at all. |
| AI/MCP access-group policy | `pmf-ops-ai-policy.json` | Plaintext. Contains no credentials — capability rules, file-path patterns, each group's Confirm risky actions switch, and which workspaces and servers are Protected. |
| Runbook notes attached to alerts | `pmf-ops-runbooks.json` | Plaintext, `0600`. Free text a person wrote about their own estate, so it names hosts and whatever else they chose to type. Unlike every log above it is **not** passed through secret redaction — a note is authored, not captured, and silently editing what someone wrote is worse than storing it — so a credential pasted into a note is stored verbatim. Control and bidi characters are stripped and the text is capped at 4000 characters; nothing else is changed. No retention: a note is kept until deleted, which is the point of keeping it outside the history store. |
| Automation rules | `pmf-ops-rules.json` | Plaintext, `0600`. Trigger conditions, the command each rule runs, pinned server ids, and the approval records for rules that required one. |
| Managed long-running processes | `pmf-ops-processes.json` | Plaintext, `0600`. Command lines, the hosts they run on, and the vault entry ids resolved at start time. No credential value. |
| Where backups go | `pmf-ops-backup-targets.json` | Plaintext, `0600`. Schedules plus the endpoint, bucket and remote path of every destination, and the vault entry ids that unlock them — **references only**, no credential value. It is still a map of where copies of this estate's secrets are kept. |
| MCP bridge settings | `pmf-ops-mcp-config.json` | Plaintext, `0600`. Whether the bridge is enabled, its port, session lifetime, and which profile a new agent session starts on, plus the access group a Custom one uses. No credential — but it is the configuration that decides what an agent is granted. |
| The bridge entry written into an agent's own MCP config, and the `.pmf-ops-backup` copy taken before each write | `claude_desktop_config.json` under `~/Library/Application Support/Claude`, `~/.config/Claude` or `%APPDATA%\Claude`; `~/.codex/config.toml` | **A live bearer token, in plaintext**, `0600` — the backup copy too. Plaintext because the agent that launches the bridge has to read the token to present it; it is a session token, minted for named workspaces and a single permission profile, and not a credential for any host. These are the only files the app writes **outside its own data directory**, so the `0700` on that directory does not cover them and the mode is set on each file instead. The entry is merged into what was already there, and a config that cannot be parsed is left untouched rather than replaced. |
| Remote files opened in your own editor | `external-edit/` | **Plaintext file contents** pulled down from hosts in the estate, under a hash of the remote path. Whatever you opened is on local disk until it is cleaned up. |
| HTTP client request history | `pmf-ops-http-history.jsonl` | One line per request, each sealed with `safeStorage`, and **written only when the OS offers a real keyring** — with none, or with Linux's `basic_text`, history is kept in memory for the session and never touches disk. Redacted structurally before it is stored, in the window and again in the main process: credential-named headers, query and form values and JSON keys (including a `value` beside a credential-named `name`), GraphQL literals under a credential-named argument, WebSocket subprotocols that carry a credential (anything but a plain protocol name, such as Kubernetes' `…authorization.k8s.io.<token>`), and the whole URL userinfo are masked unless they are `{{variables}}` or vault references, and response bodies, cookies and WebSocket frames are never stored. `0600`, appended through the same symlink- and owner-checked writer as the audit logs. Kept for 30 days or 2,000 entries, whichever comes first; a line that fails to decrypt is dropped. Never synced and never in a backup; *Clear history* and *Delete all data* remove it. |
| Terminal command history | `pmf-ops-command-history.jsonl` | Commands typed at a terminal prompt, and unless **Keep command output** is off what each printed (read from the screen, capped at 2,000 lines, redacted like the AI tools' output), for the History tab, while **Settings → Terminal → Command history** is on (it is on by default). Read from the screen when Enter is pressed at a prompt; nothing is recorded in a full-screen program, while a running program is reading input (where passwords are typed, when the shell reports it), at a password prompt, for a command starting with a space, or for a bare `clear`, `cls`, `reset`, `exit` or `logout`. Redacted in the main process before it is kept (credential flags such as `--password=`, `sshpass -p`, `curl -u user:pass`, plus the patterns every log gets). Each line sealed with `safeStorage` and **written only when the OS offers a real keyring**, otherwise kept in memory for the session. Kept for 90 days, and at most the number set in **Settings → Terminal → Entries to keep** per connection (200 unless changed; the oldest goes first). The file is held under 50 MB by dropping the output of the oldest commands first. Never synced and never in a backup; *Clear* on the History tab, *Clear command history* in Settings and *Delete all data* remove it. |
| Database query history | `pmf-ops-query-history.jsonl` | Queries run in a database's Query view, success or failure, and unless **Keep query results** is off what each returned (its first 100 rows, at most 64 KB), for the Query view's History panel, while **Settings → Terminal → Database query history** is on (it is on by default). Query text is redacted in the main process before it is kept: `PASSWORD '…'`, `IDENTIFIED BY '…'`, `WITH PASSWORD = '…'`, Redis `AUTH` and `CONFIG SET requirepass`, plus the patterns every log gets. Results are the user's own data and are not redacted. Each line sealed with `safeStorage` and **written only when the OS offers a real keyring**, otherwise kept in memory for the session. Kept for 90 days, and at most **Entries to keep** per database connection; the file is held under 50 MB by dropping the results of the oldest queries first. Never synced and never in a backup; *Clear* in the History panel and *Delete all data* remove it. Saved queries are different: they are stored on the connection record and sync with it. |
| Clipboard history | *(memory only)* | What you copy inside PMF Ops (terminal selections, addresses, commands copied from History), for the Clipboard view, while **Settings → Terminal → Keep a clipboard history** is on. **Never written to disk**, never synced and never in a backup: it ends when PMF Ops closes, and the Clipboard view or switching the setting off clears it sooner. Nothing copied from the vault is offered to it, and the system clipboard is never read in the background, so what other programs copy is not in it. Capped at 50 entries of 100,000 characters each. |
| Captured HTTP bodies | `inspect-capture/` | Plaintext request and response bodies spilled to disk by the traffic inspector. Cleared on every inspector start, so usually empty — but a session that was interrupted leaves its bodies, and bodies routinely carry bearer tokens and session cookies. |
| HeidiSQL's sessions, while the database import reads them (Windows only) | `pmf-ops-heidisql-<random>.reg` in your temp folder | **HeidiSQL's saved passwords, in the reversible form HeidiSQL itself keeps them in the registry.** `reg export` writes HeidiSQL's key to this file because a .reg file keeps every session name intact; it is read and deleted at once, in a `finally` so a failed read deletes it too, and an import that was killed mid-read leaves one that the next import deletes. The passwords read from it, or from DBeaver's `credentials-config.json` (decrypted in memory, never written), stay in the main process and are never sent to the window: held in memory for at most 15 minutes after the import dialog last renewed them, then stored like a typed credential, into `pmf-ops-secrets.json` or the vault. |
| The traffic inspector's CA **certificate** and the system proxy settings it replaced | `inspect/` | The certificate is written `0644` **deliberately** — it is the half meant to be handed out, and it is the one you install into your OS trust store, so confirm its fingerprint before you do. The private key is **not** here; it is sealed into `pmf-ops-secrets.json` (above). `system-proxy-backup.json`, `0600`, records your proxy settings as they were before capture so they can be put back. |
| VPN engine state | `vpn-state/` | Durable, `0700`. Holds engine **key material** — a tsnet node's private key is what makes it the same device on the tailnet next launch, so unlike the run directories this one is meant to outlive the process and nothing sweeps it. |
| The addy account keys | the OS keychain, under `__machine__` names | **Key material, machine-bound.** Through `safeStorage`, so DPAPI on Windows and libsecret on Linux, and never in a file this app writes. Three per account: the device signing seed and the device encryption key, which are this machine's identity on the roster, and one account key per epoch — the one that opens every synced collection. They are `__machine__` names deliberately: such secrets are excluded from `exportSecrets` and refused by `importSecrets`, so they cannot leave in a backup bundle, which is what stops a bundle carrying the keys that open it. |
| Which addy relay this machine joined | `pmf-ops-addy.json` | Plaintext, `0600`. The relay address, the account id, the epoch, and the pinned keys this device verifies the roster against — **no key material**, all public halves. It is still a record of what this person belongs to, and the TLS pin is this machine's own view of that relay, which is why it is per-device and never synced. |
| What this machine has already synced | `pmf-ops-addy-sync.json` | Plaintext, `0600`. Per collection, the relay ETag it last matched, the highest counter it has seen and a SHA-256 of its own copy at that moment. No content and no key — a hash of a collection is not the collection — and it is this machine's own history, so syncing it would have every device adopt another's idea of what it had already done. |
| Files another of your devices sent here | `addy-transfers/` | **Plaintext file contents**, `0600`, written by a machine other than this one and kept in a directory this app owns rather than in Downloads. Swept after a week. Nothing here is ever opened automatically: "one of your own devices" is exactly the belief that would make that dangerous, since a device on the roster is a device somebody could have paired. |
| The SSH agent's socket | `pmf-ops-agent-<uid>-<random>/agent.sock` under the OS temp directory | **No file contents at all** — a Unix socket, not a file, holding nothing. It is listed here because reaching it is equivalent to holding every SSH key in the vault: any local process that can connect can ask for a signature. The directory is created `0700` with a random per-run name, and the directory is what carries the permission — several kernels ignore a socket's own mode bits, so the `0600` on the socket itself is a second line and not the first. Removed when the app quits. Nothing is written on Windows, where it is a named pipe with a random name, deliberately **not** `\\.\pipe\openssh-ssh-agent`: that name belongs to Windows' own agent and to 1Password and Bitwarden, and taking it would silently redirect every tool on the machine. |

### The SSH agent PMF Ops can serve

Off by default. Turned on, PMF Ops listens on a local socket and offers the SSH
keys in your vault to anything on the machine that looks for an agent — git,
rsync, ansible, a terminal you opened yourself.

**Why it exists.** Without it, a key in the vault is a key only PMF Ops can
use, so people keep a second copy in `~/.ssh` and the vault protects nothing.

**What it will not do.** It refuses every key-management message. You cannot
`ssh-add` a key into it, and it cannot hold a key the vault has not got: a
second key store beside the vault would hold material the vault never saw,
survive no restart and appear in no backup. It also refuses the agent
protocol's own lock — the vault's lock is the lock, and a second one that could
disagree with it is a second thing to get wrong.

**Every signature is asked about.** The default answer is to ask, and the
prompt names the key and its fingerprint. Approvals you grant are remembered
exactly as far as you said: this signature only, for a set number of minutes,
until the vault locks, or always for one key, host and origin (below). Nothing is inferred from how recently you were at the
keyboard, and locking the vault forgets all of it except the Always rules.

**Always allow and Always refuse** are rules, not approvals that end. A rule
names one key (by its fingerprint, so a vault entry given a new key no longer
matches), one destination host key, and where the request came from: this
computer, or for a forwarded request the server PMF Ops forwarded the agent to.
It needs the destination's host key, so it cannot be made for a client that does
not bind; Always allow for a forwarded request also needs the server it came
through. A rule is built in main from the request that was shown, never from
anything the window sends, survives locking the vault, and is listed under
Settings → SSH with a remove button. An Always allow from a server means anyone
with root on that server can use that key to reach that one host without a
prompt; the prompt says so.

**A forwarded request is always asked about again**, whatever you have granted
short of an Always rule for that exact key, host and server. For that reason
the prompt offers only Allow once for a forwarded request.
PMF Ops implements `session-bind@openssh.com`, so where the client tells it
which connection a signature is for, the prompt shows that and says when the
request arrived over a forwarded agent — the case where a signature is least
likely to be something you started. Where a client does **not** bind, the
prompt says so rather than leaving the field blank: a signature going somewhere
the agent cannot see is worth knowing about.

**What it cannot defend against.** Any process running as you can connect to
the socket, so this is not a boundary against code already running as your
user — it is a boundary against that code using a key *without you seeing a
prompt*. A prompt you approve without reading is a key used. If you forward
this agent to a remote host, anyone with root there can ask it to sign; the
per-request prompt is what limits that, and it is the reason forwarding is
asked about every time. A connection can also forward only some keys: the agent
that answers the server lists only those and refuses to sign with any other,
whether the keys come from the vault or from this computer's own agent.

**Prompts refuse on their own** after two minutes, and refuse immediately if no
window is open. A command that waits forever on a dialog nobody saw is worse
than one that fails.

### SSH host keys

PMF Ops does trust-on-first-use host key checking against its own
`pmf-ops-known-hosts.json`. Without it, ssh2 accepts any key presented, so
anything on the path to a server could capture the session and the credentials
sent over it.

It also **reads** `~/.ssh/known_hosts` (and `known_hosts2`), but never inherits
trust from it. Adopting that file wholesale would silently take on every trust
decision it has accumulated, including whatever `StrictHostKeyChecking=accept-new`
waved through unattended. So an entry there only changes what the prompt says:
a host whose exact key OpenSSH already has is presented as recognised, and the
dialog defaults to Trust instead of Cancel. A human still confirms it once.

Two cases there are not merely informational:

- **`@revoked`** matching the presented key refuses the connection outright. It
  is a negative signal, so acting on it without asking only ever restricts.
- **A host present under a different key** is called out explicitly in the
  prompt, since that is either a rebuilt server or an interception.

`@cert-authority` lines are ignored. They authorise certificates rather than
naming a host key, and PMF Ops cannot validate a certificate chain — so they
are treated as no evidence rather than as trust.

Once a host is trusted, a *changed* key is always refused outright and never
re-prompted: the user has to forget the saved key in Settings → Security first.

### Process hardening

macOS builds run with the **hardened runtime**, which blocks
`DYLD_INSERT_LIBRARIES` injection and debugger attach. This matters more than
any of the vault's own protections: without it, a process running as the same
user can inject into PMF Ops and read an unlocked vault key out of memory,
and no amount of encryption at rest or biometric gating prevents that.

The hardened runtime does not require an Apple Developer certificate — it works
with the ad-hoc signature these builds already carry.

Library validation is disabled by entitlement, because `asarUnpack` keeps the
ssh2 and cpu-features native binaries outside the archive deliberately. That
gives back one of the three protections the hardened runtime provides and keeps
the two that defend an unlocked vault.

### Why the vault has two shut stages

The vault used to have one: unlocked, or locked. Fifteen minutes of inactivity zeroed the
key — and with it stopped background checking, pipeline polling, scheduled backups and
every reconnect, because all of those resolve a credential through the same path. A
monitoring tool stopped monitoring because nobody had clicked anything.

It is worth being precise about what that bought, because the answer is: less than it
looks, and in the common case nothing at all.

**The idle timer never defended main-process memory, and this file already says so.**
*Process hardening* above states that the hardened runtime is what stops a process
running as the same user reading an unlocked vault key out of memory, and that "no amount
of encryption at rest or biometric gating prevents that". Zeroing a key fifteen minutes
after the last click does not change that sentence. It changes whether the app works.

**What an idle timer can remove is the renderer's copy** — a real exposure, admitted in
the table above: the decrypted entries are sent to the renderer, so renderer-side script
injection reaches vault plaintext. That is now what the timer removes, and it removes it
*app-wide*. Previously the listener that dropped those entries was mounted only inside
the Vault screen, so on every other screen — which is almost always — the "lock" left
every password and private key in the renderer's memory. The new arrangement protects
strictly more than the old one did, not less.

**Keeping the key for unattended work is the protection level the rest of the app already
has.** `pmf-ops-secrets.json` holds SSH passwords, key paths and key passphrases under
`safeStorage` alone, readable by anything running as you — deliberately, so a connection
can be made with no human present. *What biometric unlock actually protects* below makes
exactly this argument for the biometric key: enabling it "moves the vault down to the
protection the rest of the app already has, rather than opening a new category of risk."
A vault credential that has to keep a sweep alive is the same requirement.

**What is given up, plainly.** Between `secured` and `locked` an attacker who can inject
into the main process finds a live key where the old design might, sometimes, have found
none. The defence is the hardened runtime — the same defence the previous fifteen minutes
rested on — and the window is bounded by sleep, by quit, and by an explicit lock.

**Screen lock secures; suspend locks.** A locked screen means you stepped away, so the
entries come off it and nothing else changes. Suspend means the machine is off, nothing
is being polled anyway, and a key in the memory of a laptop about to be carried out of
the building is the case a hard lock is actually for. On macOS `lock-screen` fires for
the screensaver, so hard-locking there would reproduce the original defect through a
different door.

### Workspaces and the vault

Workspaces isolate **servers, databases and tunnels** — each record carries a
workspace id and is filtered by it. A password-protected workspace keeps those
out of sight until it is unlocked.

**The vault is filtered by workspace, not separated by it.** A vault entry can
belong to a workspace — new entries belong to the one they were created in —
and the entry list then shows that workspace's entries plus any marked shared.
Entries written before this existed have no workspace recorded, so they stay
shared and can be moved deliberately.

What that is worth, stated precisely: it stops another client's credentials
being in front of you, and it stops you saving a credential into the wrong
place by accident. It is **not** a cryptographic boundary. The vault remains
one encrypted file under one master password, so anything that can read the
unlocked vault can read every entry in it regardless of workspace. Locking a
workspace does not lock the vault.

Per-workspace cryptographic separation would mean a master password per
workspace, which is a different product; this is a view over one vault.

### What biometric unlock actually protects

Worth stating plainly, because it is easy to assume more.

Electron's `promptTouchID` authenticates the person at the keyboard. It does not
return a key. So enabling Touch ID unlock stores the vault's derived key on disk
under `safeStorage`, with a biometric prompt in front of reading it — a **gate**,
not a cryptographic binding. Software running under your macOS account can read
that key without ever triggering the prompt.

The stronger designs — a Keychain item with a biometry ACL, or a Secure Enclave
key wrapping the vault key — both require the macOS data-protection keychain,
which requires entitlements authorised by a provisioning profile, which requires
a paid Apple Developer account. PMF Ops is ad-hoc signed and has none, so
neither is available to it. (Apple's TN3137 documents this; it is the design, not
a gap we have failed to close.)

This is why biometric unlock is **session-scoped by default**: the wrapped key
is held in main-process memory and dies with the app, so an attacker who can
read your files finds nothing to read. You type the master password once per
launch and Touch ID reopens the vault after that. It is the same design
KeePassXC uses, and it is what makes the feature defensible without the
entitlements above.

Keeping it across restarts is a separate, explicit choice, and it is the one
that writes the key to disk.

Two consequences worth being concrete about:

- With biometric unlock **off**, the master password exists nowhere on the
  machine, and the vault is the only PMF Ops data an attacker with your files
  and your logged-in session cannot read. Turning it on gives that up.
- Your SSH credentials in `pmf-ops-secrets.json` have always been protected
  by `safeStorage` alone. So enabling this moves the vault down to the protection
  the rest of the app already has, rather than opening a new category of risk.

It remains a real barrier against someone who picks up an unlocked laptop, and it
is why the feature exists. It is not a barrier against code running as you.

### What PIN unlock protects

The same trade as keeping biometric unlock across restarts, with a PIN in place of
the prompt. The key on disk is encrypted under the PIN and then wrapped by
`safeStorage`, so the file is useless on another machine or OS account, and someone
at the keyboard gets five tries before the file deletes itself. Each try is counted
on disk before it is checked, so quitting in the middle of one still spends it.

Code running as you can unwrap the `safeStorage` layer and try every PIN offline,
where no counter applies, and 4 to 12 digits do not survive that. So the PIN opens
the vault on this device and does nothing more: setting or changing it, and every
export that carries credentials, still asks for the master password.

### What needs the master password, whatever opened the vault

A PIN, a fingerprint or a vault left open in an unattended window can use the vault on this
device. None of them can carry a credential off it, or create a way back in for later. These need
the master password even while the vault is open:

- exporting a backup, and adding or changing a backup destination (one check covers further
  destination edits for ten minutes; removing one never asks);
- exporting connections with their credentials, and exporting an SSH private key from the vault;
- setting a PIN, keeping the vault unlocked for the Windows session, and keeping a biometric key
  across restarts.

While the vault is **secured** (closed on screen after idle or a screen lock), background work keeps
using its credentials, but nothing new can be bound to a vault secret: no credential-proxy rule, no
`.env` value written to a server, and no local process definition that names a vault secret.

### Where a secret may not go

- On Linux with no keyring, Electron falls back to `basic_text`, which encrypts with a key every copy
  of Chromium shares. PMF Ops writes no new credential there; it offers the vault instead, and what
  was stored before is still read.
- An AI agent that points a saved database somewhere else (host, port, engine, SSH carrier, or TLS
  off) without giving a new credential clears the stored one, so the old password is never sent to
  the new destination. The same address fence as for servers applies.
- An OAuth-connected agent can refresh its access for 30 days from the moment you approved it; after
  that it has to be connected again.
- The temporary folder holding an alert handoff's session token is removed when that session is
  revoked, deleted or found expired.

### The read-only Codex behind the command helper

The terminal's AI command helper (Command mode), improve-prompt and the Chat's Compare run on a
second `codex app-server` that PMF Ops starts beside the Chat's. Its PMF Ops session
(*Codex (PMF Ops read-only helper)*, kind `helper`) is created in the **Read only** profile, and
the main process refuses to change that profile (`aiMcp:setSessionMode`). Read only refuses
every shell command on a server, so this process can only use PMF Ops's own read tools. Every
thread it starts is in Codex's `read-only` sandbox with approvals off, so it cannot write on
this computer either, and nothing it asks is ever approved (anything it asks is answered no).
It reaches the same workspaces as the Chat: the ones not locked, plus the ones unlocked since
launch. Its token lives only in memory and in that Codex's environment, and the session is
deleted when the process stops. Helper conversations are kept in their own folder,
`<userData>/chat-helper`, and deleted after seven days (*Delete all data* removes the folder); Compare's two copies are filed with
the Chat's, and the one not kept is deleted.

### Local terminal

PMF Ops can open a shell on the machine it is running on — your own zsh or
bash, PowerShell, Git Bash, a WSL distribution — in a tab next to the SSH ones.
Two things about that are worth stating, and they pull in opposite directions.

**It is not a new privilege.** The shell runs as you, in your environment, with
whatever your account can already reach. Terminal.app, Windows Terminal and your
desktop's own launcher have always been one click away, and nothing here hands a
person at your keyboard anything they did not already have. Read no more into it
than that.

**What changes is the distance.** Two statements above rest on an assumption this
feature does not break but does bring within reach: *Process hardening* says the
hardened runtime is what stops a process running as the same user reading an
unlocked vault key out of memory, and *What biometric unlock actually protects*
says it "is not a barrier against code running as you."
After this feature, code running as you is a UI affordance inside the same
window, while the vault is open. Concretely, a shell started from that tab can
read — with no prompt, no elevation and no PMF Ops involvement:

- `pmf-ops-vault-bio.json`, if you chose to keep biometric unlock across
  restarts. It holds the vault's **derived key**, and `safeStorage` unwraps it
  for anything running as you. (This is the same point the section above makes;
  it is repeated here because the terminal is where it becomes convenient.)
- `pmf-ops-vault-pin.json`, if you set a PIN. Once `safeStorage` unwraps it, the
  vault's derived key is protected only by the PIN, and every PIN can be tried.
- `pmf-ops-secrets.json` — SSH passwords, key paths and key passphrases. On
  Windows (DPAPI) and Linux (libsecret) `safeStorage` is scoped to the user, not
  to the application, so any process running as you decrypts it.
- `pmf-ops-ai-policy.json` — the access-group rules that constrain an AI
  agent.
- `pmf-ops-mcp-sessions.json` — which agent sessions exist and when they
  expire.
- `pmf-ops-ai-audit.jsonl` — the record of what an agent did. Append-only to
  PMF Ops; an ordinary writable file to a shell.

**That list is exactly why the local terminal is a human-UI-only surface.** It is
not exposed over the MCP bridge or the `pmf-ops` CLI, it is not behind an AI
capability, and it is not behind an ASK prompt — because no value of either would
make it safe. Every constraint PMF Ops advertises to an agent is a file on the
same disk as the shell, so an agent that can run one local command can read the
policy store that limits it and the audit log that records it. The answer is "not
reachable", not "gated".

That is enforced by `tests/localTerminalNotExposed.test.ts` rather than by
reviewer memory. It asserts the tool list the bridge actually serves against a
reviewed whitelist, walks the transitive import closure of
`src/main/services/mcpServer.ts` and everything under `src/cli/` to prove neither
can so much as import the pty module, and checks that no AI capability names a
local shell. If one of those fails, the failure is the finding.

The `local:*` IPC handlers are gated in the main process
(`src/main/services/localGate.ts`), not only in the renderer: the
`localTerminalEnabled` setting is mirrored on the main side and the connect
arguments — session id, working directory, terminal dimensions — are validated
there, because a renderer-side flag constrains only an honest renderer. Starting
PMF Ops with `ELECTRON_DISABLE_LOCAL_TERMINAL=1` stops the pseudo-terminal
binding being loaded at all. Neither is a security boundary against someone at
your keyboard — they have a terminal either way — they are there so a machine can
run PMF Ops without the feature.

## The traffic inspector's certificate authority

Reading HTTPS means terminating it, and terminating it means holding a
certificate authority this machine trusts. That authority is the most dangerous
key PMF Ops handles: whoever has it can impersonate any website to this
computer. It is treated accordingly.

**The private key never leaves the two places it has to be.** It is generated
inside the `pmf-ops-netd` sidecar, sealed with the operating system's secure
store through `safeStorage`, and handed back to a running sidecar on stdin —
never on the command line, never in an environment variable, never to the
renderer, and never to disk unsealed. If the OS keychain is unavailable the key
is kept in memory for that session only and a new authority is minted next
launch; PMF Ops will not write it in plaintext as a fallback. Generation
deliberately bypasses the process supervisor's log ring, for the same reason
WireGuard key generation does: the answer to the request is a private key.

**It is only trusted while you say so.** Nothing is installed at first run.
Installing into the system trust store is one explicit action behind one
administrator prompt, it installs nothing permanent that can later become root,
and there is a matching removal for every store PMF Ops can write to. The
certificate's SHA-256 fingerprint is shown in the panel in the same colon-separated
form Keychain Access and `certmgr.msc` use, so you can confirm the certificate
your machine trusts is the one the running proxy signs with.

**The authority is constrained.** It is a P-256 root with a one-year lifetime,
`pathLenConstraint: 0` so it cannot issue intermediates, and the certificates it
mints last thirty days and carry a single host name each.

**A proxy off loopback needs a password.** A listener on 127.0.0.1 is reachable
only by processes already running as you, who can read the traffic anyway. A
listener on any other address is an open proxy for the network that also
decrypts TLS — so PMF Ops refuses to start one without credentials rather
than warning about it, generates them itself, and puts them in the environment
it hands out.

**Upstream verification stays on.** PMF Ops validates the real server's
certificate against the system trust store on the outbound half of every
intercepted connection, so interception does not silently downgrade a
connection that was previously authenticated. Extra roots can be added for
internal services. Verification can be turned off, but only deliberately, and
the panel and the log both say so for as long as it is off.

**Some traffic is never intercepted.** Certificate revocation endpoints,
platform update services and PMF Ops's own update endpoints are excluded by
default and tunnelled untouched. Standing in the middle of an OS update while
holding a key that can forge its signature is not a debugging feature.

**Captured traffic is not shown to AI agents.** The MCP bridge and the
`pmf-ops` CLI have no access to flows. Request and response bodies routinely
carry bearer tokens and session cookies, and the agent gateway's promise that it
never sees key material is worth more than the convenience.

**What a backup contains.** An encrypted backup includes the sealed CA key
along with every other stored credential, re-encrypted under your backup
passphrase. Restoring on another machine restores an authority that machine may
still trust. Use `Forget certificate` in the traffic panel before exporting a
backup you intend to share.

## What the system proxy setting changes

Capturing "this whole machine" changes your operating system's proxy settings
and puts them back afterwards. The previous settings are written to disk
**before** anything is changed, and the restore runs on stop, on quit, and again
on the next launch if PMF Ops died in between. If a restore fails the record
is kept rather than discarded, so it is retried rather than forgotten. This
ordering exists because the failure it prevents — a machine left pointing at a
port nothing is listening on, with no working internet and no obvious cause —
is the worst thing this feature could do to someone.

## Known limitations

These are design decisions, not bugs.

- **Workspace passwords gate the UI only.** They do not encrypt that
  workspace's servers on disk.
- **A backup passphrase cannot be recovered.** There is no escrow and no
  backdoor.
- **`safeStorage` is machine bound.** Copying the config folder to another
  machine will not carry credentials — use an encrypted backup instead.
- **Releases are not code-signed.** Verify checksums if you need assurance
  about a download.
- **Tunnels carrying something other than HTTP are broken, not just
  unreadable.** A CONNECT to an IMAP, SMTP or SSH port is handed to an HTTP
  parser and dropped. PMF Ops detects this, names the host and port, and
  offers to let it through untouched — but the first connection is already
  lost. Add such hosts to the passthrough list before capturing machine-wide.
- **A WebSocket's frames are not recorded.** The upgrade handshake is
  captured in full; what follows is another protocol on the same connection
  and is relayed untouched.
- **Recorded bodies are capped in total, not just per body.** Past 512 MiB the
  oldest recorded bodies are deleted; their flows keep their headers, sizes and
  inline preview.
- **Certificate pinning defeats traffic inspection.** An application that
  checks for a specific certificate cannot be intercepted by PMF Ops, Burp,
  Fiddler or anything else short of patching that application. PMF Ops
  detects it, names the host, and offers to stop intercepting it. It does not
  ship a bypass.
- **Per-process capture is not offered on any platform.** Choosing "intercept
  only this application" needs a notarised system extension on macOS, an eBPF
  redirector on Linux and a kernel driver on Windows. Capture is per-session or
  machine-wide instead.
