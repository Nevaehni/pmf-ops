# Vault, backup and settings

The encrypted secrets vault, what a backup contains, and the settings worth knowing about.

[← Back to the README](../README.md)

---

## Vault


An encrypted store for credentials: the ones that do not belong to a single server — cloud
logins, API keys, licence keys — and the ones that do. A server's password, **an SSH key's
material**, a database password and **a whole database connection string** can all be one
vault record, referenced by every connection that uses it, changed in one place when it
rotates, and carried inside an encrypted backup to another machine.

- **AES-256-GCM**, with the key derived from your master password using **scrypt**
- The master password is **never stored**; a wrong one fails the authentication tag
- Entries hold a URL, username, password, notes, tags and **any number of custom key/value fields**, each markable secret
- **Search matches every field**, so you can find an entry by hostname or username, not just its title

> There is **no recovery** if the master password is lost. That is the point. What you can
> do is abandon that vault and start a new one — the locked screen offers it under **Lost
> your master password?**, which deletes every entry and keeps your servers, settings and
> anything held in this machine's own keychain.

### What can live in it

| Credential | Notes |
|---|---|
| Server password | Can be saved to the vault or your operating system’s secure storage |
| **SSH private key** | The **key itself**, not a path to it — so it travels with a backup, which a filename never could. Pick a key and Add Server offers to store it |
| Server key passphrase | Held on the same `sshkey` entry as the key |
| Database password | Can be saved to the vault or your operating system’s secure storage. Saved as a **Database** entry, with the database's host |
| **Database connection string** | The whole URI, which carries its own password inside it. Shown as one secret, with no Host or Username beside it |
| CI/CD API token, VPN and tunnel secrets, S3 backup keys, the scheduled-backup passphrase | Vault-only; these were never anywhere else |

Database passwords and connection strings are listed under **Databases** in the vault, not
among logins and API keys. Entries saved by earlier versions are moved there the next time
the vault opens, when the app made them for a database (they carry the `database` tag) and
no server uses the same entry. An entry you made yourself keeps the kind you gave it.

Any entry with a password can also answer a password prompt in a terminal (sudo, `su`,
`mysql -p`, a key's passphrase): the terminal offers it when a prompt appears, and types it
only when you pick it, without pressing Enter. See
[Password prompts from the vault](terminal.md#terminal).

If you skip vault setup, new SSH and database credentials use your operating system’s
secure storage by default. To choose that default even with a vault, turn off
**Save new connection credentials to the vault** under **Settings → Vault**.

### Entries an AI agent saves

An agent connected over MCP can **add** an entry: a login, an API key or token, an SSH key
or a note that you gave it or asked it to keep. It cannot read, list, change or delete
anything in the vault, and it is never told what is already there. You are asked every time
unless the session is on the Bypass profile. The request names the entry but never shows the
secret, and the saved entry is tagged `ai-agent`. The vault has to be unlocked already: an
agent is told to ask you to unlock it, and never to ask for your master password. In an
access group it comes with the permission to add, change and remove servers; see
[AI & MCP](AI-MCP.md).

### Secured, and locked

The vault has two shut states, and the difference is what stops.

**Secured** is what fifteen minutes of not touching the vault gets you. The entries are
cleared from the screen and from the app's window, and you need your master password to
look at them again. **Nothing else stops**: your connections, background checks, pipeline
polling and scheduled backups go on using the credentials in it. The timer measures *you*
— a monitoring sweep reading a credential is not you using your vault, and does not
postpone it.

**Locked** is the full stop — the key is gone from memory and nothing can resolve a
credential until you unlock it. By default that happens when you quit, when you press **Lock now**,
and when your machine **sleeps**. Locking the screen secures the vault rather than
locking it, because a screensaver is you stepping away, not the machine going off.

On Windows, **Keep the vault unlocked until Windows signs out** under **Settings →
Vault** lets you close and reopen PMF Ops without retyping the master password.
The vault key is wrapped with Windows secure storage and held in the current Windows
session. Signing out, shutting down, restarting, or choosing **Lock Now** requires
the password again. The vault view can still be secured after idle time, screen lock,
or sleep, and you can reopen it for this Windows session.

If you enable **Touch ID unlock**
(macOS only) and choose to keep it across restarts, a copy of the vault's derived key is
kept on disk, wrapped by the OS keychain, so your fingerprint can open the vault without
your master password. Locked still means nothing in this process can resolve a credential;
it stops meaning that the key exists nowhere but your memory. The session-only setting,
which is the default, keeps that copy in memory and loses it when the app quits.

**PIN unlock** under **Settings → Vault** opens the vault on this device with a PIN of
4 to 12 digits instead of the master password. Setting or changing the PIN asks for the
master password, and so does exporting connections with credentials. Five wrong PINs in a
row turn PIN unlock off, and so does changing the master password; set the PIN again
afterwards. The vault's derived key is kept on disk, encrypted under the PIN and wrapped by
the OS keychain, so a copy of the file is useless on another machine or account. A program
running as you on this machine can try every PIN, which is why the PIN unlocks the vault
here and does nothing more. It needs the OS secure store, so it is not offered on a Linux
desktop without a keyring.

This split is deliberate and the reasoning is in [SECURITY.md](../SECURITY.md): the
thing an idle timer can actually protect is the decrypted entries in the window, and
stopping a monitoring tool from monitoring bought nothing for that.

## Backup & restore


Settings → **Backup & Sync** exports everything — workspaces, servers, databases, tunnels, stored credentials, the vault, workspace passwords and trusted host keys — into a **single passphrase-encrypted file**.

The page opens on your backup status with two buttons: **Back up now** (choose a passphrase, then Download) and **Restore** (enter the backup's passphrase, then choose the file; you see what is in it before anything is replaced). Below that are **Automatic backups** (destinations on a schedule), **Sync & devices**, **Export and import connections**, and, last, the **Danger zone**. Each card's ⓘ explains it.

Credentials on disk are sealed with your OS keychain, which is tied to that machine and user, so a copied config folder is useless elsewhere. The backup unseals them and re-encrypts everything under your passphrase, which makes it **portable to any machine**.

A red **Backup out of date** indicator appears in the status bar, and as an entry under the bell at the top right, whenever your connections change, so you know when the last export no longer reflects reality. If you would rather not see it in the status bar, open **Settings, Backup** and choose **Hide the reminder in the status bar**; the backup page still shows the state, and the same place turns the reminder back on.

## Settings


![Settings](images/settings-general.png)

| Section | What it covers |
|---|---|
| **General** | The version and update checks — channel, how often, automatic download, install on quit — starting with the computer, the notification area, and the walkthrough |
| **Appearance** | Theme (PMF Ops, the default / PMF Ops Light / classic dark / classic light / system), density, and which sidebar sections show |
| **Terminal** | Font family, **font size** (also <kbd>Ctrl</kbd>+<kbd>+</kbd>/<kbd>-</kbd>), **colour scheme** (see [Terminal](terminal.md)), cursor blink, scroll behaviour |
| **SSH** | **How long an authenticated connection is kept** after its last session closes, a live list of shared connections with a Disconnect button, detached jobs, and the SSH agent |
| **Editor** | Which editor opens remote files |
| **Monitoring** | **Alerts** (on by default — the master switch for CPU, memory, failed units and webhooks), the threshold, **checking servers in the background** and how often, **webhook delivery**, and the monitor strip |
| **Modules** | The optional fleet modules, one switch each — eight of the twenty-one are on for a fresh install and everything that writes is off. See [Monitoring and fleet operations](monitoring.md) |
| **Vault** | **How long the vault stays unlocked**, PIN unlock, Touch ID, machine grants, and importing from another password manager |
| **Security** | The list of **trusted SSH host keys** with a Forget button, key revocation, credential storage, and the credential proxy |
| **Backup & Sync** | Encrypted backup and restore, exporting and importing connections, and Sync & devices |
| **Keyboard Shortcuts** | **Rebind any shortcut**, clear it, reset to defaults, export/import, and whether <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>9</kbd> includes hidden workspaces |
| **Advanced** | Diagnostics and resets |

The **SSH → Keep authenticated connection** setting is the one to know if your servers use two-factor auth: while a connection is alive, new sessions, file browsing and monitoring all reuse it, so you are asked for a code once rather than every time.

---

[← Back to the README](../README.md)
