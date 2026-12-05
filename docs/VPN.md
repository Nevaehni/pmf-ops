# VPN and reverse-proxy tunnels

PMF Ops can carry your SSH sessions, SFTP browsing and database connections
over a VPN, and can publish a local port through an frp server. Three engines
are supported: **WireGuard**, **OpenVPN** and **frp**.

The design decision that shapes everything below: **the default mode needs no
administrator rights and changes nothing about your machine's networking.**

---

## The two modes, and why the default is the unusual one

Most VPN clients do one thing — create a network interface, take over your
routing table, and send some or all of your traffic through it. That needs root
or an administrator prompt, it rewrites DNS, and if the app is killed hard it
can leave your machine's networking in a state you have to fix by hand.

PMF Ops's default for WireGuard is different:

| | Userspace (default) | System (opt-in) |
|---|---|---|
| Administrator rights | **none** | prompt on every connect |
| Network interface | none — the TCP/IP stack runs inside PMF Ops | a real `utun`/`wg`/Wintun device |
| Your routing table | untouched | modified |
| Your DNS | untouched | replaced while connected, and the replacement is read back |
| What goes through it | only what you point at it | whatever the routes say — but **not** a full tunnel; see below |
| If PMF Ops is killed | nothing to clean up | routes and DNS restored on next launch |
| Available for | WireGuard, everywhere | WireGuard on Linux and Windows. macOS is refused; OpenVPN is always system-mode |

**A DNS change that cannot be confirmed fails the connect.** In system mode the
new resolver is read back after it is applied, and a read that comes back
*wrong* aborts the connection and reverts every route and rule already applied —
a tunnel whose DNS still points at your old resolver is the leak nobody notices,
and calling it connected is what makes it one. A read that could not happen at
all is different: the change is kept and the connect proceeds, with a note
saying it went unconfirmed. Tearing a tunnel down over our own blindness would
be the worse bug.

In userspace mode the tunnel appears as **local listeners**: a SOCKS5 proxy on
`127.0.0.1`, and/or specific forwarded ports. Your browser and the rest of your
system carry on exactly as before. PMF Ops's own SSH and database
connections can be pointed through the tunnel individually.

That is a deliberate trade. It means a userspace WireGuard profile with
`AllowedIPs = 0.0.0.0/0` does **not** send all your traffic through the VPN —
it only means the tunnel is willing to carry anything you hand it. The UI says
so on the profile rather than letting you assume otherwise.

Turn on system mode when you need routes on the far network that the whole
machine can see. Everything else — reaching one bastion, one database, one
internal service — is better served by the default.

### What system mode does not do yet

Three limits, stated plainly because each of them is a refusal you will meet
rather than a bug you will hit:

- **A full tunnel (`AllowedIPs = 0.0.0.0/0` or `::/0`) is refused in system
  mode.** Sending *everything* through the tunnel means the encrypted packets
  going to the VPN server also match the route that was just created, and the
  machine takes itself off the network. Doing it safely needs the peer's own
  endpoint pinned outside the tunnel — a firewall mark and a routing rule on
  Linux, a host route via the previous gateway elsewhere. That is route surgery
  on a live machine, and it has not been verified against a real kernel here, so
  PMF Ops refuses it and says why rather than shipping something plausible.
  Split routes (`10.0.0.0/8`, `192.168.0.0/16`, and so on) work normally.
  **Userspace mode is unaffected** — `0.0.0.0/0` there is harmless, because
  nothing is routed system-wide in the first place.
- **macOS system mode is blocked.** Creating a system network interface needs a
  privileged helper, and no signed helper has been built — a separate artefact
  from the app bundle, which is itself signed with a Developer ID and notarized.
  Userspace WireGuard works fully on macOS and needs no permission at all.
- **A prefix another interface already routes is refused.** If the profile wants
  `10.0.0.0/8` and something on this machine already routes it, PMF Ops names
  the interface and the gateway and stops, rather than adding a second route for
  the same destination. Two VPNs claiming one prefix is a coin toss decided by
  metric order, and the loser is whichever one you actually needed. This is the
  limit you are most likely to meet — a corporate VPN, a Docker bridge or a
  second profile is usually enough. Narrow the profile's `AllowedIPs`, or drop
  the other tunnel first. A v4-only tunnel that leaves IPv6 outside it is only
  **warned** about, not refused: running one is a legitimate thing to do.

Windows system mode used to be a further limit, and is not one any more:
`wintun.dll` now ships with PMF Ops, so nothing has to be installed for it.
The DLL is proprietary — the one component in PMF Ops that is not open
source — and [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md) says so
plainly along with what that does and does not permit.

None of the three affects the default. Userspace WireGuard runs on all three
platforms with no administrator rights and no driver.

---

## WireGuard

Runs on `pmf-ops-netd`, a small Go program shipped with PMF Ops that
embeds the official `wireguard-go` implementation and a userspace TCP/IP stack.
It is MIT-licensed like the rest of PMF Ops, and is built from source in
this repository (`sidecar/netd/`).

### Importing a profile

Paste or drop a standard `wg-quick` `.conf`. PMF Ops parses it, does not
keep the file, and re-derives everything it runs from the parsed model.

**`PostUp`, `PreUp`, `PostDown` and `PreDown` are rejected.** Those are
`wg-quick` shell hooks — arbitrary commands that run as root. A config using
them expects those side effects, so silently dropping them and reporting
success would be a lie about what you are connected to. The import fails and
quotes the offending line.

### Making your own keypair

You do not need `wg` installed. The profile editor has a **Generate keypair**
button: it mints a Curve25519 private key, stores it in the vault like any
other credential, and shows you the matching **public key** with a copy button.

The public key is the half you hand out — it goes in the `[Peer]` section on
the server, or into your provider's dashboard. A private key you paste in
yourself also gets its public half derived and shown, so an imported profile
can tell you what to authorise without you running anything in a terminal.

The keys are the same ones `wg` would produce: same Curve25519 clamp, same
encoding, and the app's output is checked against `wg pubkey` in the test
suite. A key that looked right but was subtly wrong would be the worst kind of
bug here, so it is verified rather than assumed.

### Reading the status

The number that matters is the **handshake age**. WireGuard rekeys well inside
180 seconds whenever anything is flowing, so:

- handshake under 180s → **connected**
- process up but handshake older than 180s → **degraded** (amber)
- no handshake at all after 30s → **handshake timeout**

"Degraded" is the state most WireGuard UIs do not show, and it is the one worth
knowing about: the tunnel is up and is not passing traffic. Usually that means
the endpoint address is wrong, UDP is blocked, or you are behind a captive
portal you have not signed into yet.

### Known limits

- **WireGuard is UDP and cannot go through an HTTP proxy.** If your network
  forces one, WireGuard will not work there; use OpenVPN over TCP instead.
  PMF Ops says this rather than timing out mysteriously.
- If a profile carries no IPv6 (`AllowedIPs` without `::/0`) and your machine
  has IPv6, IPv6 traffic bypasses the tunnel. PMF Ops warns at import.

---

## OpenVPN

PMF Ops drives OpenVPN over OpenVPN's own management interface — the same
mechanism the official GUI uses — as a separate process. It never links against
it.

**On macOS and Linux, OpenVPN comes with PMF Ops.** There is nothing to
install. It is built from a pinned upstream tag by `scripts/build-openvpn.sh`,
statically linked against a pinned OpenSSL so it does not depend on anything on
your machine, and hash-verified before it is run — the same treatment the
WireGuard sidecar gets.

**On Windows you still install OpenVPN yourself**, and the reason is a driver
rather than a licence. OpenVPN needs a tun adapter, and neither adapter it
supports can be provided by copying a file into place: `tap-windows6` is a
kernel driver with its own installer, and Wintun — which PMF Ops *does*
bundle, for WireGuard — is never loaded by `openvpn.exe`, which opens an
adapter that already exists rather than creating one. The official package
brings the driver, and it brings the Interactive Service, which is what removes
the permission prompt on every connect.

| Platform | What you need |
|---|---|
| macOS | nothing — included |
| Linux | nothing — included |
| Windows | the official OpenVPN MSI from [openvpn.net](https://openvpn.net/community-downloads/) (installs the Interactive Service too — see below) |

On Windows, **Install OpenVPN** on the profile row installs that same package
with `winget install --exact --id OpenVPNTechnologies.OpenVPN`, when winget is
present; Windows asks for administrator approval itself, and the row checks
for the engine again as soon as the installer finishes. The winget package
comes from Microsoft's community repository, not from openvpn.net directly.
Without winget the button opens the download page, as before.

It installs only what PMF Ops uses: winget passes the installer
`ADDLOCAL=OpenVPN,Drivers,Drivers.OvpnDco,Drivers.TAPWindows6`, which is
`openvpn.exe` with the Interactive Service, and the network drivers. The
OpenVPN GUI, its start at log-on, the separate auto-start service, the sample
configurations and the OpenSSL tools are left out. A winget too old to pass
installer arguments installs the whole package instead. An OpenVPN installed
before this, GUI included, can be trimmed in Windows Settings, Apps, OpenVPN,
Modify: untick the GUI and keep the rest.

**OpenVPN Connect is not used as an engine.** It runs OpenVPN with an engine
of its own and a different command line, so PMF Ops cannot drive it. When it
is installed, an OpenVPN profile whose engine is missing offers **Open in
OpenVPN Connect** instead: the profile's configuration is written to a private
(0700) run directory, passed to Connect with its documented
`--import-profile` option, and deleted again a few minutes later. Usernames
and passwords are not passed; Connect asks for them. Once imported, the
tunnel is Connect's: PMF Ops does not see its status or route through it.

Where the binary comes from, in order: a path you set on the profile and
confirmed; then the copy PMF Ops ships; then a fixed list of standard
install locations, and on POSIX also `PATH`. **It never searches `PATH` on
Windows**, where `PATH` and current-directory search is a well-known way to get
the wrong `openvpn.exe` run. PMF Ops records the resolved path, version and
SHA-256 in the audit log the first time a binary is used and whenever it
changes — so switching between the bundled copy and your own is visible rather
than silent.

OpenVPN is GPL-2.0 and PMF Ops is MIT. Running it as a separate process is
mere aggregation, so PMF Ops's licence is unaffected; distributing the binary
does oblige this project to publish the matching source, and every release
carries it as an asset. [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md) has
the full reasoning.

### Administrator rights

OpenVPN has no userspace mode — it needs a TUN device, so it needs elevation.
Bundling it removed the install, not the prompt: PMF Ops still asks on every
connect, exactly as before, and never stores the answer.

- **Windows**: if the OpenVPN Interactive Service is present (it comes with the
  official MSI) PMF Ops uses it and there is no UAC prompt. Otherwise you get
  one UAC prompt per connect.

  The service starts openvpn and, once openvpn has exited, undoes what that run
  set up (routes, DNS, the firewall filter) before it lets go of PMF Ops's
  request. A reconnect waits for that, up to 20 seconds, so the new run does not
  start on an adapter the old one is still being taken off. The service sends
  openvpn's console output nowhere, so on Windows openvpn writes its log to
  `openvpn.log` in the profile's run directory and PMF Ops shows it in the
  profile's log as it is written; a start that stalls quotes the last line in
  its error. What the service reports after the start, such as openvpn's exit
  code, is logged too.
- **macOS**: the standard macOS administrator dialog. PMF Ops never sees,
  stores or transmits your password — macOS collects it.
- **Linux**: `pkexec`, falling back to `sudo`. PMF Ops does not install a
  helper, does not use `setcap`, and does not create a service.

Dismissing the prompt is a normal outcome, not an error.

### `.ovpn` files are executable content — read this part

An OpenVPN configuration file can run programs. `up`, `down`, `route-up`,
`ipchange`, `tls-verify`, `client-connect`, `learn-address`,
`auth-user-pass-verify` and `plugin` all execute something, and the `up` script
runs *before any server is contacted* — so a malicious profile needs no server
at all, just for you to open it. This is a documented attack class, not a
hypothetical.

PMF Ops therefore **never hands your file to OpenVPN**. It parses the file
into a typed model and generates a fresh configuration from that model. Three
outcomes per directive:

1. **Kept** — the connection settings, ciphers, remotes, certificates.
2. **Dropped, and listed for you** — things that are noise or mildly unsafe:
   `verb` above 4 (a log flood), `comp-lzo`/`compress` (compression under TLS in
   a VPN is a known plaintext-recovery weakness), anything unrecognised.
3. **Rejected — the whole import fails** — anything that runs a program, reads
   or writes an arbitrary file, or re-points the management interface. The
   offending line is quoted back to you.

A rejection is not PMF Ops being fussy. A profile that uses `up` expects
those side effects; connecting without them would be a different thing than the
one you were given, and you would not know.

Certificates referenced by path are read **only** from the directory you
imported from — no absolute paths, no `..`, no symlinks leading out.

A clean local file is only half of it: a hostile *server* can push options too.
PMF Ops always runs OpenVPN with `--script-security 0` and a set of
`--pull-filter reject` rules so a pushed `up` or `script-security` is refused at
the source.

### Editing a profile's configuration

Open the profile (the pencil on its row, or **Edit profile** on its vault
entry) and choose **Edit configuration**. The servers are listed as rows, with
address, port and protocol, and the whole `.ovpn` file is below them for every
other directive. Both edit the same text.

Certificates and keys never reach the editor. Each inline block (`<ca>`,
`<cert>`, `<key>`, `<tls-crypt>` and the rest) is replaced by a line such as
`### PMFOPS-KEEP <key> ###` before the file leaves the main process, and put
back on Save. Deleting one of those lines removes that block, and the form says
so before you save. Pasting a new block in is refused: replacing a certificate
or key is an import.

Saving runs the edited file through the same parser as an import, so
everything in the section above applies: a directive that runs a program
rejects the save, with the line quoted, and the form stays open. The result is
stored as a new vault entry (with the profile's username, password and key
passphrase carried over), the profile is pointed at it, and only then is the
old entry deleted. The edit session in main is forgotten when the vault locks,
after 30 minutes, or when the form is closed.

### Split tunnelling

`redirect-gateway` is **off by default**, even when the profile asks for it.
Downloading a profile should not silently reroute your entire machine.
Unless you turn on **Send all traffic through this VPN** for the profile,
PMF Ops ignores a pushed `redirect-gateway`, and the pushed routes that do the
same thing written out by hand (`0.0.0.0/1` and `128.0.0.0/1`, a `/0`, and the
IPv6 blocks `redirect-gateway ipv6` uses). These are matched on how the server
spells them, so they stop the usual forms, not a server set on carving the
internet into smaller pieces.

Every other route the server pushes is applied, and so are the DNS servers it
pushes: which networks sit behind a VPN is the server's to say. PMF Ops used
to add `--route-nopull`, which threw all of that away as well, so a
split-tunnel profile connected and carried nothing.

A **full-tunnel** server pushes `redirect-gateway` and no networks of its own.
With the option off, such a tunnel is up and carries nothing, and the profile
shows amber with that sentence instead of green. If the server lists networks
as well, the tunnel carries those, and the card says the rest was left out.

Either way the card offers **Send all traffic through it…**. PMF Ops never
turns this on by itself: a server asking for the default route is the same
request a downloaded profile makes, and the answer is yours. The button names
the server and asks, then reconnects:

- **Only this time** gives the server the default route for this connection.
  Nothing is saved, and the next connect asks again.
- **Always for this profile** turns on the profile's switch, exactly as the
  edit form would. Turn it off there.

The AI bridge cannot do either: it can start a profile, but only as the
profile is saved.

### One-time codes

Profiles using a static challenge (`SC:` on the password request) prompt for the
code each time. The code is never stored and never pre-filled. With
`--auth-nocache` — which PMF Ops always sets — a reconnect asks again. That
is expected behaviour, not a failure, and PMF Ops waits in
"authenticating" rather than dropping the connection if you are away from the
keyboard.

---

## frp — publishing a local port

frp is the opposite direction from a VPN: instead of reaching in, it makes
something on your machine reachable **from** an frp server.

### You install frp yourself

**PMF Ops does not include frp.** Antivirus software — Microsoft Defender among
it — flags the upstream `frpc` program as a hacktool, because a reverse proxy
is also what malware uses to reach out of a network. While PMF Ops shipped it,
that verdict landed on PMF Ops itself: installers and updates were quarantined.
The same verdict applies to **your own copy**: if your antivirus removes or
blocks `frpc` after you install it, that is why, and allowing that one file is
the fix.

PMF Ops needs **frpc 0.62.0 or newer**. It writes frp's TOML configuration
(0.52.0 and later), and it passes your token to frpc through frp's
`{{ .Envs.X }}` templating — which, up to 0.61, HTML-escaped what it
substituted, so a token containing `+`, `&`, `<` or a quote silently became a
different token. An older frpc is refused with a message that names the version
it found.

| Platform | How to get frpc |
|---|---|
| macOS | `brew install frpc` (homebrew-core), or a download from [the frp releases page](https://github.com/fatedier/frp/releases) |
| Linux | a download from [the frp releases page](https://github.com/fatedier/frp/releases), copied to `/usr/local/bin` |
| Windows | `frpc.exe` from [the frp releases page](https://github.com/fatedier/frp/releases), then **Set the path** on the profile |

Where the binary comes from, in order: a path you set on the profile; then
`/usr/local/bin/frpc`, `/opt/homebrew/bin/frpc`, `/opt/local/bin/frpc`,
`/usr/bin/frpc` and `/run/current-system/sw/bin/frpc` (NixOS); then, on macOS
and Linux only, `PATH`. Anything found there is held to the same rules as a
system OpenVPN — no symlink out of `/usr`, `/opt`, `/nix` and the other
administrator-owned roots, no world-writable parent directory. **On Windows
nothing is searched at all**: frp has no installer there, every place it gets
unzipped to is writable by your user account, and a program found that way is
not one an administrator put there. The path you set on the profile is the
only way in. Snap's `/snap/bin/frpc` is not used automatically — it is a link
to `snap` itself — so point the profile at the binary inside
`/snap/<name>/current/` instead.

The path is specific to this computer, so it does not sync: another device
finds its own frpc.

### What frp is allowed to do

This inverts PMF Ops's usual threat model, so it is gated accordingly:

- Every proxy has a confirmation whose label is literal: *"Make 127.0.0.1:5432
  reachable from frp.example.com."* You cannot start the profile until every
  proxy is ticked.
- Local address is forced to `127.0.0.1` unless you deliberately change it.
- TLS to the frp server is on by default.
- The `unix_domain_socket` and `static_file` plugins are **not offered**.
  Pointing `unix_domain_socket` at `/var/run/docker.sock` is root-equivalent
  remote code execution; `static_file` exposes a directory. Configs using them
  are rejected on import.
- **An AI agent can never start an frp profile.** See below.

Configuration is generated from the typed editor, not pasted. Importing an
existing `frpc.ini` or `.toml` runs it through the same allowlist and shows you
what was dropped.

frp exposes no client-side byte counters, so there is no rx/tx figure for an frp
profile. The per-proxy status table is the telemetry, and frp's own error text
(`port already used`, `proxy name already exists`) is shown verbatim because it
is already the actionable thing.

---

## Using a VPN for SSH and databases

A server or database connection can name a VPN profile. When you connect:

1. PMF Ops starts the profile if it is not already up and waits for it.
2. In userspace mode it opens a short-lived local forward into the tunnel and
   dials that. In system mode the route already exists and it just dials.
3. If the VPN fails to come up, you see **the VPN's** error, not a downstream
   connection timeout. An unexplained `ETIMEDOUT` is the worst failure mode this
   kind of feature has.

Stopping a VPN that live sessions are riding asks first, naming the count. On
confirm, the sessions are closed before the transport, so nothing observes a
half-dead network. If the tunnel drops on its own, dependent sessions are closed
with an explicit reason — there is no silent fallback to an unprotected path.

### A default VPN

The star on a VPN row makes that profile the default: new servers and
databases start out reaching through it instead of **Direct**, and each one can
still pick another VPN or Direct. When you set it, PMF Ops offers to move the
connections in the workspace that connect directly now as well; choose **Only
new ones** to leave them alone. Deleting the profile clears the default.

### The VPN list

- **Add VPN** at the top of the VPN tab imports a WireGuard or OpenVPN file or
  adds Tailscale. On the Reverse proxies tab, **Add** makes a new frp client,
  imports an frpc config or adds ngrok.
- Clicking a profile in the sidebar opens the tab it is on and points to its
  row. SSH tunnels in the sidebar work the same way.
- The lightning bolt on a row connects that profile when PMF Ops starts. It is
  the same setting as the switch in the profile's form.
- Drag a row by its grip to change the order, or focus the grip and use the up
  and down arrow keys.
- **Cancel**, while a profile is connecting, stops the attempt at once rather
  than waiting for it to time out.
- **Profiles already on this computer.** The VPN tab, and the import dialog
  for WireGuard and OpenVPN, look in the folders those clients keep profiles
  in and offer what they find. PMF Ops also remembers the file each profile was
  imported from, wherever it was, so a profile you delete is offered again
  without going back to the file. When the dialog finds nothing it lists the
  folders it looked in, and **Look again** scans once more. When the Tailscale
  app is installed and the workspace has no Tailscale profile, the VPN tab
  offers to add one; PMF Ops runs its own Tailscale node with its own sign-in
  and does not touch the app.
- **The status bar** always shows the VPN spot while the workspace has a VPN:
  "VPN off", or the name of the connected VPN with a green shield, amber when
  a VPN is up but not passing traffic. Clicking it lists the workspace's VPNs
  with **Connect** and **Disconnect**. Disconnecting a VPN that open sessions
  use asks first, as it does on the VPN tab.
- Notices about other VPN software on the machine, such as OpenVPN Connect,
  are shown inside a profile's details rather than under every row, and each
  can be closed for good.

### There is no kill switch

PMF Ops tears down what it started when a tunnel drops. It does **not**
install firewall rules to block all other traffic, and it does not claim to.
A real fail-closed kill switch means OS-level firewall state that has to survive
the app being killed, and calling anything less by that name would be
misleading.

---

## Secrets

Keys, certificates, passwords and tokens live in the encrypted vault, as a `VPN
profile` entry. They travel with an encrypted backup exactly as an SSH key does.
Starting a profile while the vault is locked prompts you to unlock it — it never
falls back to an unencrypted copy, because there isn't one.

Nothing sensitive is passed on a command line, where any other process on the
machine can read it:

| Engine | How the secret reaches it |
|---|---|
| WireGuard | written to the sidecar's stdin; never touches disk |
| OpenVPN — password, OTP, key passphrase | the management channel |
| OpenVPN — config and certificates | the process's stdin on Linux, where `pkexec` and `sudo` fork the engine so a pipe reaches it. On macOS and Windows the administrator prompt starts the engine detached from PMF Ops, so there is no pipe to inherit: the config goes into a `0600` file inside a `0700` directory, is deleted on stop, and any left by a crash are swept at the next launch |
| frp | the child process's environment (`/proc/<pid>/environ` is owner-only; a command line is world-readable) |

Engine output is scrubbed before it is stored, not before it is shown — the log
you can read has already had keys removed from it. One consequence: WireGuard
*public* keys are redacted too, because nothing in a log line distinguishes a
public key from a private one. PMF Ops shows public keys from the profile
itself instead.

---

## AI agents and VPN control

The **VPN & reverse proxies** capability lets an agent start and stop VPN
profiles you have already defined. That changes which network your subsequent
SSH and database sessions traverse, so:

- On the predefined profiles, **Read only** refuses it, and **Ask first** and
  **Auto** ask before every start.
- On the **Custom** profile the access group decides: the capability is
  **denied** on Read Only and Commands, no writes, **ask** on Read & Write and
  Sudo Access, and **allow** on Full Access. Starting a VPN still asks at allow
  while that group's **Confirm risky actions** switch is on. Full Access ships
  with it off, so a Custom session on Full Access starts a VPN without asking;
  so does any session you put on the Bypass profile.
- **No access group lets an agent start an frp profile.** That refusal is
  hard-coded, not a policy setting, because an frp proxy makes one of your local
  ports reachable from a remote server. The only thing that reaches past it is a
  session you have put on the Bypass profile, on a workspace that is not Protected.
- There is no tool to create or edit a VPN profile. An agent can only run one
  you wrote.

See [AI-SECURITY.md](AI-SECURITY.md).

---

## Troubleshooting

| What you see | What it usually means |
|---|---|
| WireGuard connects but nothing works; handshake never happens | Wrong endpoint, UDP blocked, or a captive portal you have not signed into |
| Amber "degraded" after working fine | The tunnel stopped passing traffic — often a network change; it usually recovers |
| Large transfers stall, small ones work | MTU. Try 1280 |
| "The program that runs this tunnel could not be found" | For WireGuard, and OpenVPN on macOS and Linux: reinstall PMF Ops — antivirus sometimes quarantines bundled binaries. For OpenVPN on Windows, and frp everywhere: install it yourself (see above). Details names any copy that was found and refused, such as an frpc older than 0.62.0 |
| "does not match its expected checksum" | The bundled binary was altered. Reinstall; do not override |
| OpenVPN asks for the code again after a reconnect | Expected. Codes are never cached |
| OpenVPN: "No response from the server" | openvpn tried and heard nothing back: the endpoint, the port, a firewall, or a network you must sign in to first |
| OpenVPN: "started but never began connecting" | openvpn was released and then reported no step at all, not even looking the server up. Try again, and send the log if it keeps happening. A Start right after a Stop now waits (up to 15 seconds) for the previous openvpn to finish closing, which on Windows it does by itself after putting routes and DNS back |
| frp says "port already used" | Another proxy — possibly someone else's — already claims that remote port on that frp server |

The per-profile log drawer holds the engine's own output, already scrubbed of
secrets. It is the first place to look for anything not in this table.
