import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { pagesVersion } from './pagesVersion.mjs';

const repo = 'Latescent-Tan/folio';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const source = json('public/version.json');
const release = (tag, patch = {}) => ({
  draft: false, prerelease: false, tag_name: tag,
  html_url: `https://github.com/${repo}/releases/tag/${tag}`,
  published_at: '2022-03-04T05:06:07Z', ...patch,
});
const response = (body, status = 200) => vi.fn(async () => Response.json(body, { status }));

describe('release metadata on Pages', () => {
  it('never advertises a candidate download in a local build', () => {
    const { version } = json('package.json');
    expect(source).toMatchObject({
      version, tag: `v${version}`, status: 'unpublished', releaseUrl: null, publishedAt: null,
    });
    expect(json('electron/app/package.json').version).toBe(version);
  });

  it('keeps the previous stable tag and excludes candidate notes until published', async () => {
    const old = release('v1.0.0');
    const request = response(old);
    const value = await pagesVersion(source, repo, request);
    expect(request).toHaveBeenCalledWith(`https://api.github.com/repos/${repo}/releases/latest`,
      expect.objectContaining({ redirect: 'error' }));
    expect(value).toEqual({
      version: '1.0.0', tag: 'v1.0.0', status: 'published', publishedAt: old.published_at,
      releaseUrl: old.html_url, changelog: [],
    });
  });

  it('uses the matching stable release date and URL without mutating source metadata', async () => {
    const stable = release(source.tag);
    expect(await pagesVersion(source, repo, response(stable))).toEqual({
      ...source, status: 'published', publishedAt: stable.published_at, releaseUrl: stable.html_url,
    });
    expect(source.releaseUrl).toBeNull();
  });

  it('clears the advertised version if no stable release exists', async () => {
    expect(await pagesVersion(source, repo, response({}, 404))).toEqual({
      version: null, tag: null, status: 'unpublished', publishedAt: null, releaseUrl: null, changelog: [],
    });
  });

  it.each([
    { draft: true }, { prerelease: true }, { published_at: null }, { published_at: 'invalid' },
    { published_at: '2999-01-01T00:00:00Z' }, { html_url: 'https://example.invalid/fake' },
    { tag_name: 'v1.2.2-rc.1' },
  ])('rejects unverified metadata %j', async patch => {
    await expect(pagesVersion(source, repo, response(release(source.tag, patch)))).rejects.toThrow();
  });

  it('fails the deployment step on a server error, without falling back to the candidate', async () => {
    await expect(pagesVersion(source, repo, response({}, 503))).rejects.toThrow('HTTP 503');
  });
});
