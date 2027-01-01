import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Local builds describe the source candidate. The public feed must also be safe
// for older consumers that compare only "version" and ignore "status".
export async function pagesVersion(candidate, repository, request = fetch, token = '') {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid release repository');
  const response = await request(`https://api.github.com/repos/${repository}/releases/latest`, {
    redirect: 'error',
    headers: {
      Accept: 'application/vnd.github+json',
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) {
    return { version: null, tag: null, status: 'unpublished', publishedAt: null, releaseUrl: null, changelog: [] };
  }
  if (!response.ok) throw new Error(`Release lookup failed (HTTP ${response.status})`);
  const release = await response.json();
  const tag = release.tag_name;
  const url = `https://github.com/${repository}/releases/tag/${tag}`;
  if (release.draft !== false || release.prerelease !== false || !/^v\d+\.\d+\.\d+$/.test(tag) ||
      typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at)) ||
      Date.parse(release.published_at) > Date.now() || release.html_url !== url) {
    throw new Error('Cannot verify a published stable release');
  }
  return {
    version: tag.slice(1), tag, status: 'published', publishedAt: release.published_at, releaseUrl: url,
    changelog: candidate.tag === tag && candidate.version === tag.slice(1) ? candidate.changelog : [],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const candidate = JSON.parse(await readFile('public/version.json', 'utf8'));
  const version = await pagesVersion(candidate, process.env.GITHUB_REPOSITORY, fetch, process.env.GH_TOKEN);
  await writeFile('dist/version.json', JSON.stringify(version, null, 2) + '\n');
}
