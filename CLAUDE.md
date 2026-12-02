# Working on PMF Ops

This fork ships as **PMF Ops**, PM Factory's build of OpsMaxx, from
`Nevaehni/pmf-ops` (formerly `Nevaehni/OpsMaxx`). Upstream is OpsMaxx: the app and
the GitHub repo are both `OpsMaxx`, slug `OpsMaxx/OpsMaxx`, and its attribution,
LICENSE and notices stay. Everything below about upstream's release surfaces
describes upstream; the fork's own rules are under "This fork".

Upstream's former product name (the one before OpsMaxx) is retired everywhere, including in URLs, and
`tests/branding.test.ts` fails the build if any spelling of it reappears. That test
is the authority; this file deliberately does not repeat the word, so that the
check can run with no exemptions at all.

**Never create a repository at upstream's previous name.** GitHub left a 301
there when it was renamed, and that redirect is what keeps every already-published
release-asset URL working. A repository at the old name replaces the redirect and
breaks all of them permanently. Nothing needs the old name for any other reason —
if you find yourself wanting to type it, you are working around the rename rather
than finishing it.

## Release surfaces

Shipping a version touches more than this repo. Pushing a `v*` tag starts it:

| Surface | Where | Automated? |
|---|---|---|
| Installers, scans, notes | `.github/workflows/release.yml` | **Yes** — on tag push |
| opsmaxx.dev download links | `OpsMaxx/opsmaxx.dev` | **Yes** — deploy hook, then daily cron |
| Homebrew cask | `OpsMaxx/homebrew-tap` | **Yes** — dispatch on release, then daily cron |
| `@opsmaxx/mcp` on npm | `OpsMaxx/opsmaxx-mcp` | **No** — but only when the bridge changes |
| MCP registry entry | `OpsMaxx/opsmaxx-mcp` `server.json` | **No** — follows an npm publish |

So a routine release is: **tag, and nothing else.** The three automated surfaces
land on their own, and the npm package is only republished when the bridge itself
changes — which a version bump here is not.

**winget is not pursued, and re-adding it is not a favour.** `packaging/winget/`
and the PR to `microsoft/winget-pkgs` were the one manual step here, and they are
retired: PR #433909 passed validation on 2026-09-18 with nothing left on our side,
and no maintainer has touched it since. Writing a manifest per release only ever
prepared a PR that cannot be opened — the `New-Package` PR has to merge before any
version bump can. Do not write or validate a manifest, do not open or update a PR
there, and do not offer it as a next step after a tag. If it is ever revived, the
manifest traps are still in `packaging/winget/README.md`.

### This fork (`Nevaehni/pmf-ops`)

**Never create a repository at `Nevaehni/OpsMaxx`.** The fork was renamed from it,
and GitHub's redirect from the old name is how OpsMaxx-era builds of the fork find
their updates. A repository there would take the redirect away from them.

**Identity.** The product is PMF Ops, app id `nl.pmfactory.ops`, package and CLI
`pmf-ops`. An existing install must keep its data, so three things stay pinned
(`src/shared/productIdentity.ts`, checked by `tests/productIdentity.test.ts`):
the app runs under the name `OpsMaxx` when an OpsMaxx profile exists, which keeps
userData and the safeStorage key (macOS Keychain, Linux secret service) the same;
`nsis.guid` in `electron-builder.yml` is the OpsMaxx installer's GUID, so the
installer upgrades in place; and stdio MCP client entries naming the old executable
are repointed at launch (`retargetClientConfigs`). Machine identifiers that other
systems hold keep their names on purpose: the MCP server key `opsmaxx`, the
`opsmaxx://` link scheme, `OPSMAXX_*` environment variables, the webhook
`source`, the `opsmaxx` theme ids, data file names, and the `opsmaxx` CLI alias.
Do not "finish the rename" on any of these without a migration.

The fork publishes its own releases and its builds update from them, not from
upstream. `src/shared/releaseSource.ts`, the `publish` block of
`electron-builder.yml` and `dev-app-update.yml` all name the fork, and
`tests/forkRelease.test.ts` keeps them equal. Do not point them back upstream
while resolving a sync conflict.

A release here is **a push to `main`, and nothing else**.
`.github/workflows/fork-release.yml` runs on the push itself and builds
Windows. CI's jobs are upstream-only and do not run here, so nothing tests or
lints a fork commit on GitHub: run them locally before merging. It publishes
`v<version>`, where `scripts/fork-version.mjs` chooses the version: PMF Ops
numbers its own releases, 0.1.0 first and then one patch past the newest
release, skipping any tag that already exists. Upstream's `v*` tags
are not pushed here, since they name upstream commits on those same numbers.
Where PMF Ops started (upstream 0.65.0) is `STARTED_FROM` in
`scripts/release-notes.mjs`, a commit, which the first release's notes compare
against. `package.json` keeps upstream's number on
purpose. Do not bump it, and do not push tags: a tag push here starts
upstream's `release.yml`, which fails without the macOS signing secrets. The
fork has no signing identity, so it ships no macOS build.

Release notes are written from the commits since the previous fork release by
`scripts/release-notes.mjs`: `feat` commits become the New features list (with
the first paragraph or list of the commit body), then fixes, improvements and
the rest, with maintenance folded. So a commit's subject and first paragraph are
what users read: write them for a user, not for a reviewer.

### What the release workflow does

Builds all three platforms, scans (ClamAV over every artifact, Defender over every
executable the Windows build produced — `.exe`, `.dll` and `.node`, not just the
installers — VirusTotal on `.exe`, `.dmg`, `.AppImage` and `.deb` — see the `files:` list
on the VirusTotal step and the `$exts` list on the Defender step in the workflow before
repeating any narrower claim), publishes the notes with a SHA-256 table, then pings the
Cloudflare Pages deploy hook.

then tells the Homebrew tap and the site to update.

Both notifications are skipped for prereleases and neither can fail the run — the release
is already public by then, and both surfaces have a daily cron as a backstop. They need
`CF_PAGES_DEPLOY_HOOK` and `TAP_DISPATCH_TOKEN` on this repo.

`TAP_DISPATCH_TOKEN` has to be a token that can reach **the other repository**:
`github.token` is scoped to this one and a cross-repo `repository_dispatch` with it
returns 404. Without the secret the cask still updates, just on its own schedule — which
is the state that made this worth wiring. The tap has carried the
`repository_dispatch: [opsmaxx-release]` trigger since it was written and nothing ever
sent it, so `brew install` could hand someone a build up to a day old with no hint a
newer one existed. Seven releases went out in one evening and the cask sat four versions
behind the whole time.

### The site reads releases at build time

`opsmaxx.dev/src/lib/releases.ts` resolves the latest release **when the site builds**, so
the site has to rebuild for a new version to appear. Three layers: the GitHub API, then a
no-API path (`/releases/latest` redirects to the tag, asset names follow
electron-builder's scheme, a `HEAD` gives each size), then the releases page. The
unauthenticated API allows 60 requests/hour per IP and Cloudflare's builders share IPs, so
layer 2 exists because layer 1 genuinely failed in production. Setting `GITHUB_TOKEN` in
the Pages environment makes layer 1 reliable. The chosen layer is printed in the build log.

The site is deployed as an **assets-only Worker**, not classic Pages: `wrangler.jsonc`
declares `assets.directory` and `not_found_handling: "404-page"`. Without that file
`wrangler deploy` tries an interactive `astro add cloudflare` and every deploy fails while
the build still reports success — check the Cloudflare dashboard, not just `git push`.

## Running the tests

`npm run build` first, or three integration tests skip: `cliPairing` and
`connectAgent` spawn `out/cli/index.js` as a real MCP server, and it is a build
artifact. CI builds before it tests, so they only skip locally, and they say so
when they do. A fresh git worktree also has no `node_modules` of its own —
dependencies live at the main checkout — so anything resolving a package should
ask the resolver rather than assume a relative path.

## Traps that have already cost time

- **`tests/releaseWorkflow.test.ts` ratchets the release job.** Every inline `run` step
  must be listed in `CEILING` with a line limit. Adding a step without registering it
  turns `main` red.
- **Homebrew's main cask repo has a notability threshold** (~75 stars) this project does
  not meet, hence the own tap. Third-party taps also need `brew trust` before they load —
  say so in any install instructions.
- **The MCP registry is case-sensitive**: the namespace is `io.github.OpsMaxx`, matching
  the org's exact login. `mcpName` in the npm package must equal the server name exactly,
  and it lives inside the tarball, so fixing it needs a version bump. Descriptions are
  capped at 100 characters.
- **`mcp-publisher login github` (device flow) only grants your personal namespace.** Org
  namespaces need `read:org`, which that flow does not request. Use
  `mcp-publisher login github --token "$(gh auth token)"`.

## Claims about the product

This repo is public and the audience checks things. Two claims that were wrong on the site
and had to be corrected: "sudo is refused" (only escalation *shells* — `sudo -i`, `su`,
`sudo bash` — are refused, and not even those in a session the user has put on the Bypass profile;
`sudo -n` is used for privileged reads and is on by default),
and "every release is scanned by 70+ engines" (VirusTotal is a `continue-on-error` step that
only runs when `VT_API_KEY` is set, so a release can exist without it; ClamAV and Defender are
the two that can fail the build).

Verify against `src/`, not the README, before repeating a security claim.
