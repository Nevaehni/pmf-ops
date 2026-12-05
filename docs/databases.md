# Databases

PostgreSQL, MySQL, SQL Server, MongoDB, Redis and ClickHouse, reached directly or through a bastion.

[← Back to the README](../README.md)

---



PMF Ops speaks **PostgreSQL, MySQL, SQL Server, MongoDB, Redis and ClickHouse**. Add a connection with discrete fields or a full connection string, browse tables and collections in the sidebar, and open each database in its own tab.

Every engine gets an **interactive shell** alongside the query editor:

- **MongoDB** — `show dbs`, `use x`, `db.users.find({...}).sort({...}).limit(n)`, aggregation pipelines, `ObjectId()` / `ISODate()` helpers
- **PostgreSQL / MySQL / SQL Server** — SQL plus psql-style meta commands: `\l`, `\dt`, `\d <table>`, `\du`, `\c <database>`
- **ClickHouse** — SQL plus the same meta commands: `\l`, `\dt`, `\dv`, `\d <table>` (columns and types), `\du`, `\c <database>`. Results stop at 10,000 rows.
- **Redis** — commands passed straight through

**ClickHouse** is reached over its HTTP interface — port 8123, or 8443 with TLS — not the native protocol on 9000. A connection string is an `http://` or `https://` URL, such as `https://user:pass@host:8443/default`. A JDBC string (`jdbc:clickhouse://host:8443/db?ssl=true`) works too. Each connection keeps one server session, so temporary tables, `SET` and `USE` carry over to the next statement, as they do in `clickhouse-client`. Behind a load balancer that doesn't keep a client on the same replica, the session can land on a fresh server. With TLS, the server certificate is checked by default against the system's trusted certificates as well as Node's bundled ones. The check uses the server's real name even through a bastion. *Verify server certificate* turns it off for a server with a self-signed certificate.

**Databases over SSH:** pick a bastion in the *SSH tunnel* field and PMF Ops opens a forward automatically, so you can reach a database that is only routable from inside the network.

**Databases over a VPN:** pick a WireGuard or OpenVPN profile in the *Network* field and the tunnel is brought up before the connection is attempted. A bastion and a VPN can both be set — the VPN is the outer transport, and the bastion is reached through it.

**Operating a database, not just querying it.** Beside the client there is a read of how the server itself is doing: replication lag, slow queries, table and index sizes, connection counts against the ceiling, and the locks and long transactions behind them. It covers **PostgreSQL, MySQL/MariaDB, SQL Server, MongoDB and Redis**. ClickHouse has the query editor and the shell but not this read yet. Its health questions are about merges, parts and replication queues, not what the SQL engines are asked, so it gets its own read rather than a copy of theirs.

A replica reporting zero lag is not the same as a replica that is healthy — a stopped one says zero too — so the read distinguishes "caught up" from "not replicating", which is the distinction a real dead replica taught it to make.

## Import from DBeaver and HeidiSQL

Bring over the connections you already have, in one go. In **Databases**, choose the import icon at the top of the sidebar (*Import from DBeaver or HeidiSQL*), or run **Import Databases from DBeaver or HeidiSQL** from the command palette. PMF Ops looks for both apps at once and lists everything it finds, under each app's name:

- Everything that can be imported and isn't in PMF Ops yet is selected. **Import** takes all of it; untick what you don't want first.
- A connection that is already here (the same engine, address, port, database and user) says *already added* and starts unticked.
- A connection PMF Ops can't use is still listed, greyed out, with the reason: an engine it doesn't speak, such as Oracle, SQLite or Snowflake, or a transport it can't use, such as a Windows named pipe or ODBC.
- A line under a connection says what doesn't come along with it: a password that was never saved, Windows authentication, certificate files, SSH jump hosts.

An imported database keeps its name, folder, engine, address, port, database, user name, TLS setting and saved password. It lands in an *Imported from DBeaver* or *Imported from HeidiSQL* folder, with the app's own folders inside it; switch off **A folder per app** to put the app's folders at the top level instead. Importing opens no tabs.

**SSH tunnels become servers.** Connections that go through the same SSH server (the same user, host and port) share one server, added to **Servers** with the tag `imported` and given the tunnel's key file or saved password. Where a server for that address is already in PMF Ops, it is used as it is and its own credentials are left alone.

**Passwords.** Both apps store saved passwords in a form that can be read back, which is what makes this one click. PMF Ops reads them in its main process and never hands them to the window. They are held in memory while the dialog is open, dropped if you close it without importing, and on import stored the way a password you type is stored. If you have a vault, **Save passwords in the vault** puts them there.

**Where PMF Ops looks:**

- **DBeaver**, every project in its workspace: `%APPDATA%\DBeaverData\workspace6` on Windows, plus the Microsoft Store edition's own; `~/Library/DBeaverData/workspace6` on macOS; `~/.local/share/DBeaverData/workspace6` on Linux, plus the Flatpak and Snap editions' own; and `~/.dbeaver4`, which versions before 6.1.3 used. Each project's `data-sources*.json` is read with the `credentials-config*.json` beside it.
- **HeidiSQL**: on Windows, its sessions in the registry (`HKEY_CURRENT_USER\Software\HeidiSQL\Servers`). Newer builds, including the Linux and macOS ones, keep them in a `settings.json` instead, which is read from `%LOCALAPPDATA%\heidisql` on Windows and `~/.config/heidisql` on Linux and macOS (on macOS, also from `~/Library/Application Support/heidisql`).

**From a file.** **Choose a file…** adds a file's connections to the same list, which is how you bring them over from a portable HeidiSQL or from another computer:

- DBeaver: a project's `data-sources.json`, found in the project's `.dbeaver` folder. Its passwords come along when the `credentials-config.json` beside it is there too.
- HeidiSQL: `portable_settings.txt` or `settings.json` from beside a portable `heidisql.exe`, the file **File › Export settings file** writes, or a `.reg` export of the registry key above.

**What doesn't come along:**

- Passwords DBeaver keeps in the system's secure storage, or protects with a project password. Those connections are imported without them.
- SSH jump hosts. Add them to the server's jump route after importing.
- A private key DBeaver keeps inside its own settings rather than in a file: the server uses your default key in `~/.ssh` until you choose a key file. A PuTTY `.ppk` key: convert it in PuTTYgen (*Conversions › Export OpenSSH key*) and choose the converted file on the server.
- Any other proxy or tunnel in front of a connection, such as SOCKS, and client certificate files.
- HeidiSQL's ClickHouse sessions use ClickHouse's MySQL port. PMF Ops talks to ClickHouse over HTTP, so they come in on port 8123.

Nothing is written back to DBeaver or HeidiSQL: importing is a copy.

---

[← Back to the README](../README.md)
