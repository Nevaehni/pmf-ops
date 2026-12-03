---
docgov:
  id: architecture-and-rules
  type: engineering.development
  authority: audience
  audience:
    - engineering
  visibility: internal
  status: draft
  generation:
    mode: human-maintained
---
# Architecture and rules

How the code is laid out, and the rules a change has to keep. How to run the
tests and how a release is made are in `CLAUDE.md` at the repository root.

## Getting set up

```bash
git clone https://github.com/Nevaehni/pmf-ops.git
cd pmf-ops
npm install
npm run dev
```

Requires **Node.js 20+**. Before merging:

```bash
npm run typecheck
npm run build
npm run test
```

`build` has to run before `test`: a few integration tests spawn the compiled CLI
at `out/cli/index.js`, and skip, saying so, when it is missing.

Build installers on the platform you are targeting: a Windows installer has to be
built on Windows. `node_modules` is platform-specific, so in WSL install and build
in the same environment.

## Architecture

PMF Ops is Electron + React + TypeScript, built with electron-vite. Three
processes, three source trees:

```
src/
  main/         Node.js. Owns all I/O: SSH, SFTP, databases, crypto, files.
    services/   One module per subsystem — includes the AI/MCP bridge
                (mcpServer.ts, mcpAuth.ts, policyEngine.ts, approvals.ts, ...)
  preload/      The only bridge between main and renderer. Defines the IPC API.
  renderer/     React UI. No Node access at all.
    src/
      components/   Feature-grouped UI — components/ai/ is the AI & MCP settings panel
      store/        zustand state (app.ts) and persistence (persist.ts)
      hooks/        Shortcuts, metrics polling, click-outside
      lib/          Small shared helpers
  shared/       Types and pure functions used by more than one process
  cli/          The `pmf-ops` CLI launcher (pairing, bridge, per-client registration),
                compiled separately to out/cli/ and wrapped by bin/pmf-ops.{cmd,sh}
tests/          vitest suite — ~386 files across the whole app, not just the AI/MCP
                bridge. Assume your change needs one
```

Working on the AI/MCP bridge specifically? [docs/AI-MCP.md](../../AI-MCP.md) covers its
architecture, and [docs/AI-SECURITY.md](../../AI-SECURITY.md) covers the security model any change
there needs to preserve.

## Rules that keep it safe

1. **Secrets never reach the renderer.** The UI sends a `serverId`; the main
   process merges credentials from the encrypted store. Do not pass passwords
   or key material through IPC in the other direction.
2. **The renderer has no Node access.** `contextIsolation` is on,
   `nodeIntegration` is off. Everything goes through `preload/index.ts`.
3. **Never `eval` user input.** Shell and query input is parsed — see
   `main/services/relaxed-json.ts` for the pattern.
4. **Write files atomically.** Temp file plus rename, so a crash cannot
   truncate a user's data. See `main/services/vault.ts`.
5. **Build SSH hop lists with `sshHopsFor()`** in `renderer/src/lib/ssh.ts`.
   Hand-rolling that mapping is how hops end up with no credentials.
6. **Anything the app produces for a user to send outward goes through
   `redactOutput()`** in `main/services/secretRedaction.ts` — a log line, an
   audit entry, captured command output, anything destined for a clipboard or an
   issue. Redact at the writer, not at the display, so the stored copy is
   already clean.

   The **diagnostics block** shows both halves of this. Its own fields need no
   pass: every one is a version string, a count or a boolean, so there is
   nothing in the type for `redactOutput()` to act on. Its crash fields are the
   opposite — an `Error` the app did not write, so `main/services/diagnostics.ts`
   runs each through `redactOutput()` and only then caps it, and
   `scrubPaths()` cuts file paths to basenames on top of that. Redact before
   capping, never after: a cap can cut the END marker off a PEM block, and the
   private-key pattern then matches nothing.

   That split is also the rule for extending it. A field whose value the app
   composes itself belongs in `Diagnostics` as it is; a field carrying text from
   somewhere else needs a pass, and needs to say so. Neither removes the
   reader's job — `redactOutput()` has no hostname rule, so a crash message can
   still name a host, which is why the crash screen shows the text before it
   copies anything. The comment at the top of `shared/diagnostics.ts` is the
   long version.

## Things worth knowing

- **Connections are pooled.** `main/services/ssh.ts` keeps one authenticated
  connection per hop, shared by terminals, SFTP and metrics. This is what makes
  two-factor auth bearable. If you add a feature that opens SSH, use
  `acquire()` / `release()` — never `openChain()` directly.
- **Every tab stays mounted.** Views hide with `display: none` rather than
  unmounting, so sessions survive switching tabs, views and workspaces. If you
  add background work (polling, timers), gate it on **visibility**, not on
  being rendered.
- **State shape changes need a migration.** `replaceAll` in `store/app.ts`
  normalises older saved data. Add a default there rather than assuming a
  field exists.

## Commit messages

Conventional commits. The release notes are written from them, so the subject and
first paragraph are for a user, not a reviewer:

```
fix(ssh): carry key path onto jump hops
feat(vault): search across custom fields
```
