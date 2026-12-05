import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { githubReleaseClient } from './release-github.mjs';
import { publishRelease } from './publish-github-release.mjs';
import { artifactName, loadPreview } from './release-preview.mjs';

const sha = 'a'.repeat(40);
const otherSha = 'b'.repeat(40);
const version = '0.2.0';
const tag = `v${version}`;
const repository = 'owner/most';
const name = 'Most-0.2.0-win-x64-setup.exe';
const setup = Buffer.from([0x4d, 0x5a, 0x00, 0xff]);
const notes = '# Approved preview\n';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const preview = { sha, version, unsigned: false, notes, packagePath: name, packageSha256: digest(setup) };

function draft(releaseTag = tag) {
  return {
    id: 1,
    tag_name: releaseTag,
    target_commitish: sha,
    name: `Most ${releaseTag}`,
    body: notes,
    draft: true,
    prerelease: false,
  };
}

function installerAsset(assetName = name) {
  return { id: 3, name: assetName, size: setup.length, state: 'uploaded', digest: `sha256:${digest(setup)}` };
}

function publishingFixture({ tagSha = null, releases = [], assets = [], interruptAt, candidate = preview } = {}) {
  const state = { tagSha, releases, assets, writes: [] };
  const expectedTag = `v${candidate.version}`;
  const expectedName = artifactName(candidate.version);
  function record(step) {
    state.writes.push(step);
    if (interruptAt === step) {
      interruptAt = undefined;
      throw new Error(`Interrupted after ${step}`);
    }
  }
  const github = {
    releases: async () => state.releases,
    tagCommit: async (candidate) => {
      assert.equal(candidate, expectedTag);
      return state.tagSha;
    },
    createDraft: async (candidate, target, body) => {
      assert.equal(candidate, expectedTag);
      assert.equal(target, sha);
      assert.equal(body, notes);
      assert.equal(state.releases.length, 0);
      const release = draft(expectedTag);
      state.releases.push(release);
      record('draft');
      return release;
    },
    assets: async (id) => {
      assert.equal(id, 1);
      return state.assets;
    },
    deleteAsset: async (id) => {
      assert.equal(id, 3);
      state.assets = state.assets.filter((asset) => asset.id !== id);
      record('delete stub');
    },
    uploadAsset: async (release, candidate, file) => {
      assert.equal(release.draft, true);
      assert.equal(candidate, expectedName);
      assert.equal(file, expectedName);
      const asset = installerAsset(expectedName);
      state.assets.push(asset);
      record('upload');
      return asset;
    },
    createTag: async (candidate, target) => {
      assert.equal(candidate, expectedTag);
      assert.equal(state.tagSha, null);
      state.tagSha = target;
      record('tag');
    },
    publishDraft: async (id) => {
      assert.equal(id, 1);
      assert.equal(state.tagSha, sha);
      assert.deepEqual(state.assets, [installerAsset(expectedName)]);
      state.releases[0].draft = false;
      record('publish');
      return state.releases[0];
    },
  };
  return { state, publish: () => publishRelease({ preview: candidate, github }) };
}

test('Publish resumes at every interrupted step and reuses the already published release', async () => {
  for (const step of ['draft', 'upload', 'tag', 'publish']) {
    const { state, publish } = publishingFixture({ interruptAt: step });
    await assert.rejects(publish(), /Interrupted/);
    const published = await publish();
    assert.equal(published.draft, false);
    assert.equal(published.body, notes);
    assert.deepEqual(await publish(), published);
    assert.deepEqual(state.writes, ['draft', 'upload', 'tag', 'publish']);
  }
});

test('Publish accepts an existing matching tag and recovers an empty upload stub on the matching draft', async () => {
  const fixture = publishingFixture({
    tagSha: sha,
    releases: [draft()],
    assets: [{ id: 3, name, size: 0, state: 'starter' }],
  });
  assert.equal((await fixture.publish()).draft, false);
  assert.deepEqual(fixture.state.writes, ['delete stub', 'upload', 'publish']);
});

test('Publish allows unsigned releases only for the approved tags', async () => {
  for (const version of ['0.2.0', '0.3.0', '0.4.0']) {
    const candidate = { ...preview, version, packagePath: artifactName(version), unsigned: true };
    const allowed = publishingFixture({ candidate });
    assert.equal((await allowed.publish()).draft, false);
  }
  for (const version of ['0.2.1', '0.3.1', '0.4.1', '0.5.0']) {
    const candidate = { ...preview, version, packagePath: artifactName(version), unsigned: true };
    const rejected = publishingFixture({ candidate });
    await assert.rejects(rejected.publish(), /A Windows signature is required/);
    assert.deepEqual(rejected.state.writes, []);
  }
});

test('Publish rejects conflicting tags, releases and assets without writing', async () => {
  for (const [seed, error] of [
    [{ tagSha: otherSha }, /tag .*approved commit/],
    [{ releases: [{ ...draft(), target_commitish: 'main' }] }, /conflicts/],
    [{ releases: [{ ...draft(), body: 'Different notes' }] }, /conflicts/],
    [{ releases: [draft(), { ...draft(), id: 2 }] }, /Multiple GitHub releases/],
    [{ releases: [draft()], assets: [{ ...installerAsset(), digest: 'sha256:wrong' }] }, /SHA-256/],
    [{ releases: [draft()], assets: [{ ...installerAsset(), state: 'starter' }] }, /SHA-256/],
    [{ tagSha: sha, releases: [{ ...draft(), draft: false }] }, /SHA-256/],
  ]) {
    const fixture = publishingFixture(seed);
    await assert.rejects(fixture.publish(), error);
    assert.deepEqual(fixture.state.writes, []);
  }
});

test('GitHub client lists releases across pages and resolves annotated tags to commits', async () => {
  const api = githubReleaseClient({
    repository,
    token: 'test-token',
    fetcher: async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      assert.equal(options.redirect, 'error');
      const { pathname, searchParams } = new URL(url);
      switch (pathname) {
        case `/repos/${repository}/releases`:
          if (searchParams.get('page') === '1') return Response.json(Array.from({ length: 100 }, draft));
          assert.equal(searchParams.get('page'), '2');
          return Response.json([{ ...draft(), id: 101 }]);
        case `/repos/${repository}/git/ref/tags/${tag}`:
          return Response.json({ object: { type: 'tag', sha: otherSha } });
        case `/repos/${repository}/git/tags/${otherSha}`:
          return Response.json({ object: { type: 'commit', sha } });
        case `/repos/${repository}/git/ref/tags/v9.0.0`:
          return new Response(null, { status: 404 });
        default:
          assert.fail(`Unexpected GitHub request ${pathname}`);
      }
    },
  });
  const releases = await api.releases();
  assert.equal(releases.length, 101);
  assert.equal(releases.at(-1).id, 101);
  assert.equal(await api.tagCommit(tag), sha);
  assert.equal(await api.tagCommit('v9.0.0'), null);
});

test('GitHub client uploads unchanged installer bytes to the release upload URL', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'most-github-upload-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, name);
  await writeFile(file, setup);
  const uploadPath = `/repos/${repository}/releases/1/assets`;
  const api = githubReleaseClient({
    repository,
    token: 'test-token',
    fetcher: async (url, options) => {
      assert.equal(url, `https://uploads.github.com${uploadPath}?name=${name}`);
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      assert.equal(options.headers['Content-Type'], 'application/octet-stream');
      assert.equal(options.headers['Content-Length'], String(setup.length));
      assert.equal(options.duplex, 'half');
      assert.equal(options.redirect, 'error');
      const payload = [];
      for await (const chunk of options.body) payload.push(chunk);
      assert.deepEqual(Buffer.concat(payload), setup);
      return Response.json(installerAsset());
    },
  });
  const release = { ...draft(), upload_url: `https://uploads.github.com${uploadPath}{?name,label}` };
  assert.deepEqual(await api.uploadAsset(release, name, file), installerAsset());
  await assert.rejects(
    api.uploadAsset({ ...release, upload_url: release.upload_url.replace('uploads.github.com', 'other.example') }, name, file),
    /unexpected release upload URL/,
  );
});

test('Publish uses the selected preview SHA, repository and checksums', async (t) => {
  assert.equal(artifactName(version), name);
  const dir = await mkdtemp(join(tmpdir(), 'most-preview-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  await writeFile(join(dir, name), setup);
  await writeFile(join(dir, 'release-notes.md'), notes);
  const manifest = { sha, version, repository, packageSha256: digest(setup), notesSha256: digest(notes) };
  await writeFile(join(dir, 'preview.json'), JSON.stringify({ ...manifest, unsigned: false }));
  assert.equal((await loadPreview(dir, sha, repository)).notes, notes);
  await assert.rejects(loadPreview(dir, otherSha, repository), /metadata/);
  await assert.rejects(loadPreview(dir, sha, 'other/repository'), /metadata/);
  await assert.rejects(loadPreview(dir, sha, repository, true), /signing mode/);
  await writeFile(join(dir, 'preview.json'), JSON.stringify({ ...manifest, unsigned: true }));
  await assert.rejects(loadPreview(dir, sha, repository), /signing mode/);
  assert.equal((await loadPreview(dir, sha, repository, true)).notes, notes);
  await writeFile(join(dir, 'preview.json'), JSON.stringify({ ...manifest, unsigned: false }));
  await writeFile(join(dir, 'release-notes.md'), 'tampered notes');
  await assert.rejects(loadPreview(dir, sha, repository), /SHA-256/);
  await writeFile(join(dir, 'release-notes.md'), notes);
  await writeFile(join(dir, name), 'tampered installer');
  await assert.rejects(loadPreview(dir, sha, repository), /SHA-256/);
});
