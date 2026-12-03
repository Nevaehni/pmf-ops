import { RELEASE_OWNER, RELEASE_REPO, releasePage } from '../../shared/releaseSource'
import { VERSION_RE, cleanReleaseNotes, releasesBetween, type ReleaseNote } from '../../shared/whatsNew'

// The release notes for "What's new" (shared/whatsNew.ts). Read from the same
// public releases the updater checks, without a token, which is why it only
// works while the repository is public: the updater has the same limit.

const API = `https://api.github.com/repos/${RELEASE_OWNER}/${RELEASE_REPO}/releases?per_page=50`

interface GithubRelease {
  tag_name?: unknown
  name?: unknown
  body?: unknown
  html_url?: unknown
  published_at?: unknown
  draft?: unknown
}

/** Parses the API's answer. Anything that is not a published, versioned release is left out. */
export function parseReleases(json: unknown): ReleaseNote[] {
  if (!Array.isArray(json)) return []
  const out: ReleaseNote[] = []
  for (const r of json as GithubRelease[]) {
    if (!r || typeof r !== 'object' || r.draft === true || typeof r.tag_name !== 'string') continue
    if (!VERSION_RE.test(r.tag_name)) continue
    const version = r.tag_name.replace(/^v/, '')
    const url = typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/') ? r.html_url : releasePage(version)
    out.push({
      version,
      name: typeof r.name === 'string' && r.name ? r.name : `v${version}`,
      body: cleanReleaseNotes(typeof r.body === 'string' ? r.body : ''),
      url,
      publishedAt: typeof r.published_at === 'string' ? r.published_at : null
    })
  }
  return out
}

/**
 * The notes for an update from `from` to `to`, newest first; null when
 * GitHub could not be asked, so the caller can offer the page instead of
 * claiming there is nothing new.
 */
export async function releaseNotes(from: string | null, to: string): Promise<ReleaseNote[] | null> {
  if (!VERSION_RE.test(to) || (from !== null && !VERSION_RE.test(from))) return []
  try {
    const res = await fetch(API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'pmf-ops' },
      signal: AbortSignal.timeout(10_000)
    })
    if (!res.ok) return null
    return releasesBetween(parseReleases(await res.json()), from, to)
  } catch {
    return null
  }
}
