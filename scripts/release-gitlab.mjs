import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

export async function sha256(stream) {
  const hash = createHash('sha256');
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

export function fileSha256(file) {
  return sha256(createReadStream(file));
}

export function gitLabProject({ origin = 'https://gitlab.com', project, token, fetcher = fetch }) {
  const server = new URL(origin);
  if (server.protocol !== 'https:' || server.username || server.password ||
      server.pathname !== '/' || server.search || server.hash || !/^[1-9]\d*$/u.test(project)) {
    throw new Error('Set GITLAB_ORIGIN to an HTTPS origin and GITLAB_PROJECT_ID to a numeric project ID.');
  }
  const api = new URL(`/api/v4/projects/${project}`, server).href;
  const headers = token ? { 'PRIVATE-TOKEN': token } : {};

  async function request(url, options = {}) {
    return fetcher(url, {
      ...options,
      headers: { ...headers, ...options.headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(600_000),
    });
  }

  async function json(path, { optional = false, body } = {}) {
    const response = await request(`${api}${path}`, body === undefined ? undefined : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (optional && response.status === 404) return null;
    if (!response.ok) throw new Error(`GitLab ${path} returned HTTP ${response.status}.`);
    return response.json();
  }

  async function packageHash(url) {
    let response = await request(url);
    for (let redirects = 0; response.status >= 300 && response.status < 400 && redirects < 5; redirects++) {
      const location = response.headers.get('location');
      if (!location) break;
      url = new URL(location, url).href;
      const next = new URL(url);
      if (next.protocol !== 'https:' || next.username || next.password) {
        throw new Error('GitLab returned an unsafe package download URL.');
      }
      await response.body?.cancel();
      response = next.origin === server.origin ? await request(url) : await fetcher(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(600_000),
      });
    }
    if (response.status === 404) return null;
    if (!response.ok || !response.body) {
      throw new Error(`GitLab package download returned HTTP ${response.status}.`);
    }
    return sha256(response.body);
  }

  async function uploadPackage(url, file) {
    const { size } = await stat(file);
    const response = await request(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/zip', 'Content-Length': String(size) },
      body: createReadStream(file),
      duplex: 'half',
    });
    if (!response.ok) throw new Error(`GitLab package upload returned HTTP ${response.status}.`);
    await response.body?.cancel();
  }

  async function releases() {
    const all = [];
    for (let page = 1; ; page++) {
      const entries = await json(`/releases?per_page=100&page=${page}`);
      if (!Array.isArray(entries)) throw new Error('GitLab did not return a list of releases.');
      all.push(...entries);
      if (entries.length < 100) return all;
    }
  }

  return { api, server, json, packageHash, uploadPackage, releases };
}

export function configuredGitLab(token = process.env.GITLAB_READ_TOKEN) {
  return gitLabProject({
    origin: process.env.GITLAB_ORIGIN || undefined,
    project: process.env.GITLAB_PROJECT_ID,
    token,
  });
}
