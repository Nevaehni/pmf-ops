# Databases

PostgreSQL, MySQL, SQL Server, MongoDB, Redis and ClickHouse, reached directly or through a bastion.

[← Back to the README](../README.md)

---



PMF Ops speaks **PostgreSQL, MySQL, SQL Server, MongoDB, Redis and ClickHouse**. Add a connection with discrete fields or a full connection string, and open each database in its own tab. A tab has four views: **Data** (look at and change rows without SQL), **Query** (the SQL editor), **Shell** and **Operations**.

## The Data view

Click a table, view or collection in the left column and its rows open in **Data**, a hundred at a time, on its **Rows** tab. It is the first view for every engine except Redis, and needs no SQL:

- **Sort** by clicking anywhere on a column header: ascending, descending, then back to the table's own order. Sorting is done by the server, so it covers every row, not just the page on screen. Headers show the column name; hover one for its type.
- **Column widths** fit the values on the page when it opens, up to a limit so one long value does not take the screen. Drag a header's right edge to make a column wider or narrower, or double-click it to fit everything in it; the width you set is kept while the app is open. Right-click a header to sort, filter on that column, fit one or all columns, or copy its name. The grid fills the width of the window and grows with it.
- **Move around** with the arrow keys, Tab, Page Up and Page Down, and Home and End once a cell is selected.
- **Filter** with *Filter*: pick a column, a condition (*is*, *is not*, *contains*, *starts with*, *is greater than*, *is empty*…) and a value, and press Enter. Filters add up; every row shown matches all of them. Text conditions ignore upper and lower case, and `%` and `_` in a value are plain characters, not wildcards. *is not* keeps rows where the column is empty, because those are not that value either.
- **Find** text anywhere in a row with the search box.
- **Page** with the arrows at the bottom and choose 50 to 500 rows a page. *Count rows* counts everything that matches the filters; before that, the footer shows the server's own estimate.
- **Follow a foreign key**: a value that points into another table has an arrow beside it, which opens that table filtered to the row it points at. The *Structure* tab lists the columns, their types, defaults, the primary key and where each foreign key leads.
- **Open a row** by clicking its number: every field on its own line, long text and JSON written out in full.
- **See the query**: *Show query* gives the statement that ran, to copy or to open in the Query view and carry on from.
- **Export** the page, or every matching row up to 10,000, as CSV or JSON.

**Changing rows.** In PostgreSQL, MySQL and SQL Server tables, double-click a cell to change it (*Set to NULL* is beside the input), use *Add row*, or open a row and *Delete row*. Nothing is written straight away: changed cells are marked, and a bar says how many changes are waiting. *Review and save* shows the exact statements first, and they run in one transaction: if one fails, or does not find exactly one row, none of them are saved. Paging, sorting and filtering wait until you have saved or discarded.

A row is found by its primary key, so a table without one, a view, a ClickHouse table and a MongoDB collection are read-only here, and say so. Change those with the Query view.

Values in a filter or an edit are always sent to the server as parameters, separately from the statement, so a quote or a semicolon in a value is just text.

**History and saved queries.** *History* beside the Run button lists every query run on this connection, newest first and grouped by day, with when it ran, how long it took and how many rows it returned, or the error. Click one to put it back in the editor; the table icon shows what it returned at the time (up to its first 100 rows) without running it again. Passwords written into a query (`PASSWORD '…'`, `IDENTIFIED BY '…'`, Redis `AUTH`) are removed before it is kept. The history stays on this computer, sealed with its keyring, and keeps as many queries per connection as **Entries to keep** in Settings → Terminal (200 unless you change it); turn it, or just the results, off in the same place. *Save* (Ctrl+S) keeps the query in the editor under a name, in the *Saved* list; saved queries are stored with the connection and sync with it. Right-click one to rename or delete it.

Clicking a table also puts a `SELECT` for it in the Query view, with the name quoted for the engine; the editor icon beside a table goes straight there. Query results use the same grid: every row the query returned, sortable by a header click, with export.

## Shells

Every engine gets an **interactive shell** alongside the query editor:

- **MongoDB** — `show dbs`, `use x`, `db.users.find({...}).sort({...}).limit(n)`, aggregation pipelines, `ObjectId()` / `ISODate()` helpers
- **PostgreSQL / MySQL / SQL Server** — SQL plus psql-style meta commands: `\l`, `\dt`, `\d <table>`, `\du`, `\c <database>`
- **ClickHouse** — SQL plus the same meta commands: `\l`, `\dt`, `\dv`, `\d <table>` (columns and types), `\du`, `\c <database>`. Results stop at 10,000 rows.
- **Redis** — commands passed straight through

**ClickHouse** is reached over its HTTP interface — port 8123, or 8443 with TLS — not the native protocol on 9000. A connection string is an `http://` or `https://` URL, such as `https://user:pass@host:8443/default`. A JDBC string (`jdbc:clickhouse://host:8443/db?ssl=true`) works too. Each connection keeps one server session, so temporary tables, `SET` and `USE` carry over to the next statement, as they do in `clickhouse-client`. Behind a load balancer that doesn't keep a client on the same replica, the session can land on a fresh server. With TLS, the server certificate is checked by default against the system's trusted certificates as well as Node's bundled ones. The check uses the server's real name even through a bastion. *Verify server certificate* turns it off for a server with a self-signed certificate.

**Databases over SSH:** pick a bastion in the *SSH tunnel* field and PMF Ops opens a forward automatically, so you can reach a database that is only routable from inside the network. The forward is opened when you open the database and closed with it, so it is not a tunnel you manage: a network icon beside the database in the sidebar names the server it goes through, and **Tunnels** lists these databases under *Via databases*, read-only, with whether each one is open now.

## Many connections at once

In the sidebar, **Ctrl+click** (Cmd+click on macOS) adds or removes one connection from a selection and **Shift+click** selects every connection between the last one clicked and this one; **Ctrl+A** selects them all and **Esc** lets go. Right-click the selection for what applies to all of it: open them, close the open ones, move them to a folder, or delete them. Drag a selection onto a folder, or onto the header for the top level, to move it all. Deleting a connection, one or many, asks first; it forgets the connection and its stored password, and leaves the database itself alone.

**Tabs.** Right-click a database tab to close it, the others, the ones to its left or right, or all of them, or to copy its address. In the tab, click the address beside the name to copy it; **⋯** has *Edit connection*, *Copy address* and *Delete*.

**Switching database.** On a PostgreSQL, MySQL, SQL Server or ClickHouse server with more than one database, the picker in the tab's header switches the tab to another one: MySQL moves the open connection with `USE`, the others open a new connection to that database. A connection saved without a database lists the server's databases where the tables would be, to pick one.

**A dropped connection.** When the server closes an idle connection, the next read opens a new one instead of failing. If a read fails anyway, the tab says what happened with a **Reconnect** button rather than leaving the server's error in place of the rows.

**Databases over a VPN:** pick a WireGuard or OpenVPN profile in the *Network* field and the tunnel is brought up before the connection is attempted. A bastion and a VPN can both be set — the VPN is the outer transport, and the bastion is reached through it.

**Operating a database, not just querying it.** Beside the client there is a read of how the server itself is doing: replication lag, slow queries, table and index sizes, connection counts against the ceiling, and the locks and long transactions behind them. It covers **PostgreSQL, MySQL/MariaDB, SQL Server, MongoDB and Redis**. ClickHouse has the query editor and the shell but not this read yet. Its health questions are about merges, parts and replication queues, not what the SQL engines are asked, so it gets its own read rather than a copy of theirs.

A replica reporting zero lag is not the same as a replica that is healthy — a stopped one says zero too — so the read distinguishes "caught up" from "not replicating", which is the distinction a real dead replica taught it to make.

## Import from DBeaver and HeidiSQL

Bring over the connections you already have, in one go. In **Databases**, choose the import icon at the top of the sidebar (*Import from DBeaver or HeidiSQL*), or run **Import Databases from DBeaver or HeidiSQL** from the command palette. Pick the app first; only then does PMF Ops look on this computer for that app's connections, and it lists everything it finds. *Other app* goes back to the choice.

- Everything that can be imported and isn't in PMF Ops yet is selected. **Import** takes all of it; untick what you don't want first.
- A connection that is already here (the same engine, address, port, database and user) says *already added* and starts unticked.
- A connection PMF Ops can't use is still listed, greyed out, with the reason: an engine it doesn't speak, such as Oracle, SQLite or Snowflake, or a transport it can't use, such as a Windows named pipe or ODBC.
- A line under a connection says what doesn't come along with it: a password that was never saved, Windows authentication, certificate files, SSH jump hosts.

An imported database keeps its name, folder, engine, address, port, database, user name, TLS setting and saved password. It lands in an *Imported from DBeaver* or *Imported from HeidiSQL* folder, with the app's own folders inside it; switch off **A folder per app** to put the app's folders at the top level instead. Importing opens no tabs.

**SSH tunnels become servers.** Connections that go through the same SSH server (the same user, host and port) share one server, added to **Servers** with the tag `imported` and given the tunnel's key file or saved password. Where a server for that address is already in PMF Ops, it is used as it is and its own credentials are left alone.

Each connection that goes through an SSH server says so in the list, *Through the SSH server* and its address, with whether that server is already in your Connections (and under which name) or will be added by the import.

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
