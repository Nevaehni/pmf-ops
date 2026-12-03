# PMF Ops

PM Factory's desktop app for working on servers: SSH, file transfer, tunnels,
databases, monitoring and a secrets vault in one window, with safe access for AI
agents.

**[Download for Windows](https://github.com/Nevaehni/pmf-ops/releases/latest)** ·
macOS and Linux: [build from source](docs/install.md#build-from-source)

![PMF Ops main window](docs/images/main-window.png)

## What it does

- **SSH terminal** with split panes and jump hosts, plus a local shell
- **SFTP** to browse, edit, upload and delete files
- **Tunnels and VPN**: port forwards, SOCKS5, WireGuard, OpenVPN, Tailscale and ngrok
- **Databases**: PostgreSQL, MySQL, SQL Server, MongoDB, Redis and ClickHouse
- **Monitoring** of CPU, memory, disk and network, with alerts
- **Docker and Kubernetes** on a server or on this machine
- **Vault** for passwords and keys, encrypted and backed by your OS keychain
- **AI agents** (Claude Code, Claude Desktop, Codex) can run commands through it
  without seeing a password, key or address

More in [Features](docs/features.md).

## Getting started

1. Install it from the [latest release](https://github.com/Nevaehni/pmf-ops/releases/latest).
   Windows warns on first run because the app is not code-signed; see
   [why, and how to continue](docs/install.md#first-run-why-windows-shows-a-warning).
2. Add a server with **+** in the Connections sidebar, or <kbd>Ctrl</kbd>+<kbd>N</kbd>.
   You can also import your `~/.ssh/config`.
3. Click the server to open a session.

## Documentation

[Install](docs/install.md) · [AI agents](docs/ai-agents.md) ·
[Workspaces](docs/workspaces.md) · [Terminal](docs/terminal.md) ·
[Databases](docs/databases.md) · [Tunnels](docs/tunnels.md) ·
[Vault](docs/vault.md) · [Security](docs/security.md) · [FAQ](docs/faq.md)

## Security

Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in a public
issue.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

[MIT](LICENSE).
