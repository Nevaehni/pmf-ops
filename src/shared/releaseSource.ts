/**
 * Where this build's releases are published: the repository the updater
 * checks, and the page a build that cannot install an update itself sends
 * people to instead.
 *
 * This is a fork, and it publishes its own releases from
 * .github/workflows/fork-release.yml, so its builds update from here rather
 * than from upstream's Nevaehni/pmf-ops. An upstream build would never offer a
 * fork's changes, and a fork build updating from upstream would quietly
 * replace itself with a build that does not have them.
 *
 * The update check itself does not read this file. electron-updater reads the
 * app-update.yml that electron-builder bakes in from the `publish` block of
 * electron-builder.yml (dev-app-update.yml under `npm run dev`). This constant
 * is for everything else, and tests/forkRelease.test.ts holds all three to the
 * same answer, so the manual-download link can never point at a different
 * repository than the one the update check asked.
 *
 * Bug reports still go upstream (renderer/src/lib/reportBug.ts): GitHub turns
 * issues off on a fork by default.
 */
export const RELEASE_OWNER = 'Nevaehni'
export const RELEASE_REPO = 'pmf-ops'

/** GitHub resolves this to the newest release not marked as a prerelease. */
export const RELEASES_PAGE = `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/latest`

/** One release's page, for "What's new" (shared/whatsNew.ts). */
export function releasePage(version: string): string {
  return `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/tag/v${version.replace(/^v/, '')}`
}
