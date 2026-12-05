# Working on PMF Ops

PMF Ops is PM Factory's SSH, database, tunnel and vault desktop app, maintained in
`Nevaehni/pmf-ops`. It is its own codebase: nothing is synced from anywhere else.

## Names

The product is **PMF Ops**: app id `nl.pmfactory.ops`, package and CLI `pmf-ops`,
MCP server key `pmf-ops`, link scheme `pmfops://`, environment variables `PMF_OPS_*`, data
files `pmf-ops-*.json` and `pmf-ops-*.jsonl` (`src/shared/productIdentity.ts`).

The app has had two earlier names, and both are retired. `tests/branding.test.ts`
fails the build if either reappears. The one just before PMF Ops is allowed in two
files only:

- `src/shared/legacyIdentity.ts`, which is how an install from that time is
  recognised and migrated. Anything that has to recognise old data imports its
  names from there; never spell them anywhere else.
- `LICENSE`, whose original copyright notice the MIT licence requires every copy
  to keep. Never remove it.

This file deliberately does not spell either name.

**Never create a repository at an earlier name of this one.** GitHub keeps a
redirect from a renamed repository, and builds released before the rename find
their updates through it. A repository at the old name replaces the redirect.

### Installs from before the rename

They are migrated, not abandoned, and `tests/productIdentity.test.ts` covers it:

- `build/installer.nsh` runs the old program's own uninstaller silently, with
  `/KEEP_APP_DATA`, before this installer creates its shortcuts. It never asks the
  uninstaller to delete data and never deletes a folder recursively.
- On first launch `src/main/legacyMigration.ts` (called from `portable.ts`,
  before anything resolves a path) moves the Windows profile folder to the new
  name, the portable data folder likewise, and renames the data files. On macOS
  and Linux the profile stays where it is, because the keychain key that encrypts
  stored secrets is named after it.
- `retargetClientConfigs` moves Claude Desktop, Claude Code and Codex entries to
  the current key and token variable; the bridge still accepts the old variable.
- The renderer moves its browser-storage keys (`lib/legacyStorage.ts`, imported
  first) and maps saved theme ids (`currentTheme`).

## Releases

A release is **a push to `main`**, and a beta is **a push to `dev`**; nothing
else publishes anything. `.github/workflows/fork-release.yml` runs on the push,
builds Windows only (the installer and the portable `.exe`, plus `latest.yml` for
the updater, and for a beta the same manifest as `beta.yml`), scans every artifact
with ClamAV, writes the notes and publishes `v<version>`. It builds and releases
only: there is no test job, so the typecheck, lint, build and the whole suite are
run locally before pushing to either branch, and nothing else stops a broken
build from being released.

A beta is published as a prerelease and never marked latest, so installs on the
stable update channel, which ask GitHub for the latest release, never see it.
Installs on the beta channel (Settings, General, Update channel) take the newest
release or beta in the release feed, and may move down to do it: that is how a
beta user comes back to a release. So a release that is published while a beta
is being built stops that beta before it is tagged. Betas are not mirrored here.
Keep `dev` up to date with `main`: a beta built from a `dev` that is missing
something `main` has takes it away from beta users.

**Releases are published to `Nevaehni/pmf-ops-releases`, not to this repository.**
The code stays here, so this repository can be private. The workflow writes there
with the `RELEASES_TOKEN` secret (a fine-grained token with Contents: read and
write on that repository), and refuses to start without it.
`src/shared/releaseSource.ts`, the `publish` block of `electron-builder.yml`,
`dev-app-update.yml` and the workflow's `RELEASE_REPO` all name it, and
`tests/forkRelease.test.ts` keeps them equal. Builds from before the move check
`Nevaehni/pmf-ops` for updates, so while this repository is public each release
is mirrored here too; that stops by itself once it is private.

`scripts/fork-version.mjs` chooses the version: 0.1.0 first, then one patch past
the newest release in either repository, skipping any tag that already exists.
A beta is the next release's number with `-beta.N` after it (`0.1.6-beta.1`,
`0.1.6-beta.2`, then `0.1.7-beta.1` once 0.1.6 is out); betas never move a
release's number.
`package.json`'s version is not used for releases; do not bump it, and do not push
tags: the workflow tags each release here itself.

The updater reads the releases without a token, so it only works while the
releases repository is public. A private one answers its request with a 404, and
the workflow refuses to publish to it.

Release notes are written from the commits since the previous release by
`scripts/release-notes.mjs`: `feat` commits become the New features list (with
the first paragraph or list of the commit body), then fixes, improvements and
the rest, with maintenance folded. So a commit's subject and first paragraph are
what users read: write them for a user, not for a reviewer.

There is no macOS release: Squirrel.Mac applies only updates signed with a
Developer ID, and there is no signing identity.

## Running the tests

`npm run build` first, or three integration tests skip: `cliPairing` and
`connectAgent` spawn `out/cli/index.js` as a real MCP server, and it is a build
artifact. They say so when they skip. A fresh git worktree also has no
`node_modules` of its own (dependencies live at the main checkout), so anything
resolving a package should ask the resolver rather than assume a relative path.

### Known failures in a cloud container

Claude Code's cloud sessions run the suite as **root**, in a container with no
systemd-logind and no `ping`. There, 41 tests in 12 files fail for reasons that
have nothing to do with the code, and pass on a normal machine:

- **Root ignores permission bits**, so tests that `chmod` a file or folder
  shut and expect a refusal get `ok` instead: `access`, `addySync`,
  `atomicWrite`, `backup`, `cron`, `drift`, `driftCommandRuns`, `localFiles`
  and `posture`.
- **No logind to ask.** The staged key change refuses when it cannot tell whether
  `KillUserProcesses` would kill its rollback, so `accessWrite` and
  `accessConfirm` fail from their first real run (later tests then trip
  over the backups the earlier ones left behind).
- **No `ping`**: `netTools`'s loopback test.

To tell whether a change broke one of these, run that file with the change
stashed: if it fails the same way, it was already failing. Do not report them
as caused by a change, and do not "fix" them by weakening the assertions.
Failures in any other file are real.

## Claims about the product

The audience checks things. Two claims that were once wrong and had to be
corrected: "sudo is refused" (only escalation *shells*, such as `sudo -i`, `su` and
`sudo bash`, are refused, and not even those in a session the user has put on the
Bypass profile; `sudo -n` is used for privileged reads and is on by default), and
"every release is scanned by 70+ engines" (releases are scanned by ClamAV only).

Verify against `src/`, not the README, before repeating a security claim.
