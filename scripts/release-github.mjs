import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { shaPattern } from './release-notes.mjs';

const api = 'https://api.github.com';

export async function fileSha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function githubReleaseClient({ repository, token, fetcher = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !token) {
    throw new Error('GitHub Releases requires GITHUB_REPOSITORY and GITHUB_TOKEN.');
  }
  const base = `/repos/${repository}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2026-03-10',
  };

  async function request(url, options = {}, { allowMissing = false, timeout = 30_000 } = {}) {
    const response = await fetcher(url, {
      ...options,
      headers: { ...headers, ...options.headers },
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`GitHub ${options.method ?? 'GET'} ${new URL(url).pathname} returned HTTP ${response.status}.`);
    }
    return response.status === 204 ? null : response.json();
  }

  function get(path, allowMissing = false) {
    return request(`${api}${base}${path}`, {}, { allowMissing });
  }

  function write(path, method, body) {
    return request(`${api}${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async function list(path) {
    const all = [];
    for (let page = 1; ; page += 1) {
      const entries = await get(`${path}?per_page=100&page=${page}`);
      if (!Array.isArray(entries)) throw new Error(`GitHub did not return a list for ${path}.`);
      all.push(...entries);
      if (entries.length < 100) return all;
    }
  }

  async function tagCommit(tag) {
    const ref = await get(`/git/ref/tags/${encodeURIComponent(tag)}`, true);
    if (!ref) return null;

    let object = ref.object;
    const seen = new Set();
    while (object?.type === 'tag' && shaPattern.test(object.sha) && !seen.has(object.sha)) {
      seen.add(object.sha);
      ({ object } = await get(`/git/tags/${object.sha}`));
    }
    if (object?.type !== 'commit' || !shaPattern.test(object.sha)) {
      throw new Error(`GitHub tag ${tag} does not resolve to a commit.`);
    }
    return object.sha;
  }

  async function uploadAsset(release, name, file) {
    const upload = new URL(release.upload_url.split('{')[0]);
    if (upload.origin !== 'https://uploads.github.com' || upload.username || upload.password ||
        upload.pathname !== `${base}/releases/${release.id}/assets` || upload.search || upload.hash) {
      throw new Error('GitHub returned an unexpected release upload URL.');
    }
    upload.searchParams.set('name', name);
    const { size } = await stat(file);
    return request(upload.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
      body: createReadStream(file),
      duplex: 'half',
    }, { timeout: 600_000 });
  }

  return {
    repository,
    releases: () => list('/releases'),
    tagCommit,
    createTag: (tag, sha) => write('/git/refs', 'POST', { ref: `refs/tags/${tag}`, sha }),
    createDraft: (tag, sha, notes) => write('/releases', 'POST', {
      tag_name: tag,
      target_commitish: sha,
      name: `Most ${tag}`,
      body: notes,
      draft: true,
    }),
    assets: (releaseId) => list(`/releases/${releaseId}/assets`),
    deleteAsset: (assetId) => request(`${api}${base}/releases/assets/${assetId}`, { method: 'DELETE' }),
    uploadAsset,
    publishDraft: (releaseId) => write(`/releases/${releaseId}`, 'PATCH', { draft: false }),
  };
}

export function configuredGitHub(token = process.env.GITHUB_TOKEN) {
  return githubReleaseClient({ repository: process.env.GITHUB_REPOSITORY, token });
}
