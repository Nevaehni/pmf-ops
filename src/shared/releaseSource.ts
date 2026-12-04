/**
 * Where this build's releases are published: the repository the updater
 * checks, and the page a build that cannot install an update itself sends
 * people to instead.
 *
 * A repository of its own, apart from the code. The code is in
 * Nevaehni/pmf-ops, which can then be private; the updater reads releases
 * without a token, so the releases have to be somewhere public.
 * .github/workflows/fork-release.yml builds in the code repository and
 * publishes here. Builds from before the move check Nevaehni/pmf-ops instead,
 * and the workflow mirrors each release there while that repository is still
 * public, which is how they find the release that moves them over.
 *
 * The update check itself does not read this file. electron-updater reads the
 * app-update.yml that electron-builder bakes in from the `publish` block of
 * electron-builder.yml (dev-app-update.yml under `npm run dev`). This constant
 * is for everything else, and tests/forkRelease.test.ts holds all three to the
 * same answer, so the manual-download link can never point at a different
 * repository than the one the update check asked.
 *
 * Bug reports go to no tracker: Report a bug saves a .zip the person sends to
 * the maintainer (renderer/src/lib/reportBug.ts).
 */
export const RELEASE_OWNER = 'Nevaehni'
export const RELEASE_REPO = 'pmf-ops-releases'

/** GitHub resolves this to the newest release not marked as a prerelease. */
export const RELEASES_PAGE = `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/latest`

/** One release's page, for "What's new" (shared/whatsNew.ts). */
export function releasePage(version: string): string {
  return `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/tag/v${version.replace(/^v/, '')}`
}
