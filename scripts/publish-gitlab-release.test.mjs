import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gitLabProject } from './release-gitlab.mjs';
import { publishRelease } from './publish-gitlab-release.mjs';
import { artifactName, loadPreview } from './release-preview.mjs';

const sha = 'a'.repeat(40);
const zip = 'approved zip bytes';
const notes = '# Approved preview\n';
const digest = (text) => createHash('sha256').update(text).digest('hex');

function fakeGitLab({ wrongTag = false, wrongHash = false, interrupted = false } = {}) {
  const state = {
    tag: wrongTag ? 'bad commit' : null,
    hash: wrongHash ? 'bad hash' : null,
    release: null,
    writes: [],
  };
  const gitLab = {
    api: 'https://gitlab.example/api/v4/projects/1',
    packageHash: async () => state.hash,
    uploadPackage: async (_url, file) => {
      assert.equal(file, 'approved.zip');
      state.writes.push('package');
      state.hash = digest(zip);
      if (interrupted) {
        interrupted = false;
        throw new Error('network interrupted after upload');
      }
    },
    json: async (path, options) => {
      switch (path) {
        case '/repository/tags/v0.1.0':
          return state.tag ? { commit: { id: state.tag } } : null;
        case '/releases/v0.1.0':
          return state.release;
        case '/releases':
          state.writes.push('release');
          state.release = { commit: { id: state.tag }, ...options.body };
          return state.release;
        default:
          assert.fail(`Unexpected GitLab request ${path}`);
      }
    },
  };
  const preview = { sha, version: '0.1.0', notes, packagePath: 'approved.zip', packageSha256: digest(zip) };
  const ensureTag = async (target, tag) => {
    assert.equal(tag, 'v0.1.0');
    state.tag = target;
    state.writes.push('tag');
  };
  return { state, args: { preview, gitLab, ensureTag } };
}

test('Publish resumes after ZIP upload and leaves one matching release on a second retry', async () => {
  const { state, args } = fakeGitLab({ interrupted: true });
  await assert.rejects(publishRelease(args), /interrupted/);
  assert.deepEqual(state.writes, ['tag', 'package']);
  const release = await publishRelease(args);
  assert.equal(release.commit.id, sha);
  assert.equal(release.description, notes);
  assert.deepEqual(release, await publishRelease(args));
  assert.deepEqual(state.writes, ['tag', 'package', 'release']);
});

test('Publish stops before writes when an existing tag or package conflicts', async () => {
  for (const bad of [{ wrongTag: true }, { wrongHash: true }]) {
    const { state, args } = fakeGitLab(bad);
    await assert.rejects(publishRelease(args), /different/);
    assert.deepEqual(state.writes, []);
  }
});

test('a GitLab object-storage redirect never receives the GitLab token', async () => {
  const gitLab = gitLabProject({
    origin: 'https://gitlab.example',
    project: '1',
    token: 'test-token',
    fetcher: async (url, options) => {
      if (new URL(url).hostname === 'gitlab.example') {
        assert.equal(options.headers['PRIVATE-TOKEN'], 'test-token');
        return Response.redirect('https://storage.example/file', 302);
      }
      assert.equal(options.headers, undefined);
      return new Response(zip);
    },
  });
  assert.equal(await gitLab.packageHash(`${gitLab.api}/packages/generic/most/0.1.0/test.zip`), digest(zip));
});

test('Publish uses the selected preview SHA, target and checksum', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'most-preview-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const version = '0.1.0';
  const gitLabProject = 'https://gitlab.example/api/v4/projects/1';
  await writeFile(join(dir, artifactName(version)), zip);
  await writeFile(join(dir, 'release-notes.md'), notes);
  await writeFile(join(dir, 'preview.json'), JSON.stringify({
    sha, version, gitLabProject, packageSha256: digest(zip), notesSha256: digest(notes),
  }));
  assert.equal((await loadPreview(dir, sha, gitLabProject)).notes, notes);
  await assert.rejects(loadPreview(dir, 'b'.repeat(40), gitLabProject), /metadata/);
  await assert.rejects(loadPreview(dir, sha, 'https://gitlab.example/api/v4/projects/2'), /metadata/);
  await writeFile(join(dir, 'release-notes.md'), 'tampered');
  await assert.rejects(loadPreview(dir, sha, gitLabProject), /SHA-256/);
});
