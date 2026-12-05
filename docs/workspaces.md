# Workspaces

Keeping clients, environments and projects apart — and the lock that makes that a boundary rather than a filter.

[← Back to the README](../README.md)

---

## Workspaces


A workspace is an isolated space with its own servers, folders, databases, tunnels and colour. Use one per client, per environment, or per project — whatever keeps unrelated infrastructure apart.

Open the switcher in the title bar, or **Manage Workspaces** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd>).

![Manage Workspaces](images/manage-workspaces.png)

**What a workspace gives you**

- **Isolation** — tabs and databases only ever show the active workspace; the Connections tree shows it too, unless you add others to the view
- **Several at once** — tick other workspaces in the switcher to list their connections in the same tree, grouped under each workspace's name
- **Colour coding** — pick a colour so production never looks like staging
- **Fast switching** — <kbd>Ctrl</kbd>+<kbd>1</kbd> … <kbd>Ctrl</kbd>+<kbd>9</kbd> jump straight to a workspace
- **Hiding** — clutter you rarely touch can be hidden from the switcher
- **Password protection** — lock a workspace behind a password
- **Live sessions survive** — switching workspaces never disconnects a running session

**Several workspaces in one view**

In the switcher, tick the box beside a workspace to show its connections with the active one. The Connections tree then groups servers and folders under each workspace's name, and Favorites and Recent cover all of them. Opening, editing or adding to a row makes its workspace the active one, so tabs and dialogs land where the row lives; the other workspaces stay in view. Picking a workspace outside the view shows that one alone again.

Hidden workspaces cannot join the view, and neither can a locked one. Locking a workspace removes it from the view, and it does not come back on its own when it is unlocked. Servers cannot be dragged from one workspace's group to another's.

**Password-protected workspaces**

Toggle **Password protect** when creating a workspace, or use the padlock on an existing one. Anything that tries to open it — the switcher, the shortcut, the manager — asks for the password first. Unlocks last for the session only; everything re-locks when the app restarts. The password is stored as a scrypt verifier, never as recoverable text.

> **Scope of this feature:** a workspace password gates access **inside the app**. It does not encrypt the workspace's servers on disk. For data that must be protected at rest, use the [Vault](vault.md) or an [encrypted backup](vault.md).

## Organising servers with folders


Folders keep a long server list navigable, and they nest as deep as you like.

![Folder context menu](images/folders-context-menu.png)

### Create a folder

![Connections toolbar](images/connections-toolbar.png)

The Connections toolbar has three actions — from left to right:

| Icon | Action |
|---|---|
| 📁+ | **New folder** — creates a folder and drops straight into rename |
| ⬇ | **Import from `~/.ssh/config`** — bulk-import your existing servers |
| ➕ | **Add server** |

There is also a small **New folder** button on the `CONNECTIONS` section header itself.

Click **This Machine** or **Recent** to collapse or expand that section. PMF Ops remembers each section's state.

### Create a subfolder

**Right-click any folder** → **New subfolder**. The same menu has **Rename** and **Delete**.

Deleting a folder asks first, and never deletes its contents: servers and subfolders move back to the top level.

### Reorder and move servers

**Drag and drop.** Drop a server on the top or bottom half of another server row in Connections to place it before or after that server, including across folders. Drop it onto a folder to move it in, or onto the `CONNECTIONS` header to move it back to the root. Folders show a running count of everything inside them, including subfolders.

**Several at once.** Ctrl+click (Cmd+click on macOS) adds or removes a server from a selection, Shift+click selects the range from the last one clicked, Ctrl+A selects everything shown and Esc clears it. A drag that starts on a selected server carries the whole selection. Right-clicking the selection gives a menu for all of it rather than the one-server menu: connect, disconnect the connected ones, add to or remove from favorites, move to a folder, or delete, which asks once and names every server. Delete on the keyboard deletes the selection, or the focused server, after asking.

Databases have their own folder tree, so a "Staging" folder for servers does not clutter the database sidebar.

### Import from `~/.ssh/config`

Click the import icon to read your existing SSH config. PMF Ops parses `Host`, `HostName`, `User`, `Port`, `IdentityFile` and `ProxyJump`, applies `Host *` wildcard defaults the way OpenSSH does, and shows a preview so you choose what to import. `ProxyJump` entries become jump hosts automatically, carrying the referenced server's key.

### Export and import connections

Settings → Backup & Sync → **Export connections…** writes the servers, databases, tunnels and folders of the workspaces you tick to one file, optionally with your settings and the credentials those connections log in with. A locked workspace can be exported once you unlock it. **Import connections…** merges such a file into what is already here, and never removes or changes anything that is:

- Each workspace in the file goes into the one here with the same name, or into a new one. The preview lets you pick another.
- Folders merge by path, so a file's `EU/DE` lands inside your own `EU` folder.
- With **Skip connections that are already here** on, which is the default, a server with the same host, port, username and RDP-only setting in the chosen workspace is left as it is, and the file's databases, tunnels and jump hosts that used it attach to yours. A database matches on kind, host, port, username, database name and container; a tunnel on kind, listen address and target.
- A database or tunnel whose server is neither in the file nor here is not imported, and neither is a database of a kind this version does not support.
- VPN profiles do not travel. An imported server or database connects directly until you choose one.

Credentials only travel in a file sealed with a passphrase, using the same scrypt and AES-256-GCM envelope as a backup. A file without a passphrase is plain JSON: it holds no password or key, but it names every host, port and username in it, and an import ignores any credential found in one. Exporting credentials asks for the [Vault](vault.md)'s master password whenever this machine has a vault, even while it is open, because a PIN must not be enough to take them off the machine. Importing one needs a vault on this machine that is unlocked, and without it everything else imports and those credentials are left out. An imported credential is stored only for a connection the import adds. A connection that was already here keeps its own.

**Apply the file's settings** is off by default. It replaces terminal, display, sidebar, monitoring and keyboard shortcut preferences. Nothing tied to one machine, and no security setting, is ever written to the file.

For a complete copy of a machine use a backup instead. Restoring one replaces everything.

---

[← Back to the README](../README.md)
