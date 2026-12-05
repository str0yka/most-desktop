import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  collectReleaseNotes,
  firstParentHistory,
  git,
  githubPullRequests,
  precedingRelease,
  renderReleaseNotes,
} from './release-notes.mjs';

const root = 'a'.repeat(40);
const policy = 'b'.repeat(40);
const later = 'c'.repeat(40);
const newest = 'd'.repeat(40);
const release = (tag_name, fields = {}) => ({ tag_name, draft: false, prerelease: false, ...fields });
const github = (releases, tagCommit = async () => assert.fail('Unexpected tag lookup')) => ({
  releases: async () => releases,
  tagCommit,
});
const pull = (number, body) => ({ number, body, url: `https://github.com/example/most/pull/${number}` });

test('first release includes a root feature and ignores chore and docs', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'most-release-history-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  git(['init', '-q', '--initial-branch=main'], cwd);
  git(['config', 'user.email', 'release-test@example.test'], cwd);
  git(['config', 'user.name', 'Release test'], cwd);
  for (const subject of [
    'main 🌉 feat(vpn): first feature',
    'main 🌉 docs: write introduction',
    'main 🌉 chore: configure repo',
    'main 🌉 fix(vpn): correct connection',
  ]) {
    git(['-c', 'core.hooksPath=.', 'commit', '--allow-empty', '-qm', subject], cwd);
  }
  const history = firstParentHistory(git(['rev-parse', 'HEAD'], cwd).trim(), cwd);
  const previous = await precedingRelease(github([]), '0.1.0');
  const firstNotes = await collectReleaseNotes({ history, previous, pullForCommit: async () => null });
  assert.deepEqual(firstNotes.feat.map(({ text }) => text), ['first feature']);
  assert.deepEqual(firstNotes.fix.map(({ text }) => text), ['correct connection']);
  assert.deepEqual(firstNotes.other, []);

  const [first, second] = history;
  git(['tag', 'v0.1.0', second.sha], cwd);
  const preceding = await precedingRelease(github(
    [release('v0.1.0', { target_commitish: first.sha })],
    async (tag) => git(['rev-parse', `refs/tags/${tag}^{commit}`], cwd).trim(),
  ), '0.2.0');
  assert.deepEqual(preceding, { tag: 'v0.1.0', sha: second.sha });
  const nextNotes = await collectReleaseNotes({ history, previous: preceding, pullForCommit: async () => null });
  assert.deepEqual(nextNotes.feat, []);
  assert.deepEqual(nextNotes.fix.map(({ text }) => text), ['correct connection']);
  assert.equal(first.subject, 'main 🌉 feat(vpn): first feature');
});

test('notes prefer merged PR text, deduplicate a PR and respect the skip marker', async () => {
  const history = [
    { sha: root, subject: 'main 🌉 feat(vpn): internal description' },
    { sha: policy, subject: 'main 🌉 feat(vpn): second commit from first PR' },
    { sha: later, subject: 'main 🌉 fix(vpn): internal cleanup' },
    { sha: newest, subject: 'main 🌉 fix(vpn): direct fix' },
  ];
  const pulls = new Map([
    [root, pull(5, "## What's new?\nChange explained for users.")],
    [policy, pull(5, "## What's new?\nChange explained for users.")],
    [later, pull(7, "## What's new?\nНет пользовательских изменений")],
  ]);
  const notes = await collectReleaseNotes({
    history,
    previous: null,
    policySha: policy,
    pullForCommit: async (sha) => pulls.get(sha) ?? null,
  });
  assert.equal(notes.feat.length, 1);
  assert.equal(notes.feat[0].text, 'Change explained for users.');
  assert.deepEqual(notes.fix.map(({ text }) => text), ['direct fix']);
});

test('a newly governed PR cannot fall back to its commit title', async () => {
  const history = [
    { sha: policy, subject: 'main 🌉 chore: add PR policy' },
    { sha: later, subject: 'main 🌉 feat: do something' },
  ];
  await assert.rejects(collectReleaseNotes({
    history,
    previous: null,
    policySha: policy,
    pullForCommit: async (sha) => sha === later ? pull(7, '## Изменения\nOld text') : null,
  }), /PR #7 needs/);
});

test('PR notes that already contain a Markdown list keep their bullets', () => {
  const notes = {
    feat: [{ text: '- First change\n- Second change', pull: pull(7, '') }],
    fix: [],
    other: [],
  };
  assert.match(renderReleaseNotes('0.1.0', notes),
    /^- First change \(\[#7\]\(https:\/\/github\.com\/example\/most\/pull\/7\)\)\n- Second change$/mu);
});

test('release notes use English section headings', () => {
  const notes = {
    feat: [{ text: 'Add a server' }],
    fix: [{ text: 'Correct the connection status' }],
    other: [{ text: 'Package Most as a ZIP' }],
  };
  assert.deepEqual(renderReleaseNotes('0.1.0', notes).match(/^## .+$/gmu), [
    '## New features',
    '## Fixes',
    '## Changes',
  ]);
});

test('empty release notes use an English message', () => {
  const notes = { feat: [], fix: [], other: [] };
  assert.equal(renderReleaseNotes('0.1.0', notes), '# Most v0.1.0\n\nNo user-facing changes.\n');
});

test('a previous release outside first-parent history fails rather than falling back to root', async () => {
  await assert.rejects(collectReleaseNotes({
    history: [{ sha: root, subject: 'main 🌉 feat: first feature' }],
    previous: { tag: 'v0.1.0', sha: later },
    pullForCommit: async () => null,
  }), /outside the first-parent history/);
});

test('previous releases are chosen by version and exclude drafts, prereleases and the current release', async () => {
  const requestedTags = [];
  const client = github([
    release('v0.9.9'),
    release('v0.10.0', { target_commitish: 'main' }),
    release('v0.10.1'),
    release('v9.0.0-rc.1'),
    release('v9.0.0', { draft: true }),
    release('v9.1.0', { prerelease: true }),
    release('v0.10.0', { draft: true }),
  ], async (tag) => {
    requestedTags.push(tag);
    return policy;
  });
  assert.deepEqual(await precedingRelease(client, '0.10.1'), { tag: 'v0.10.0', sha: policy });
  assert.deepEqual(requestedTags, ['v0.10.0']);
  await assert.rejects(precedingRelease(github([release('v0.2.0')]), '0.1.0'), /newer/);
});

test('a missing tag on a published release fails instead of using the target branch', async () => {
  const client = github([release('v0.1.0', { target_commitish: root })], async () => null);
  await assert.rejects(precedingRelease(client, '0.2.0'), /did not identify its commit/);
});

test('GitHub API errors fail, and a squash merge is matched by its commit SHA', async () => {
  const response = (entries) => new Response(JSON.stringify(entries));
  const options = { repository: 'example/most', token: 'test-token' };
  const findFailed = githubPullRequests({
    ...options,
    fetcher: async () => new Response(null, { status: 403 }),
  });
  await assert.rejects(findFailed(later), /HTTP 403/);
  const find = githubPullRequests({
    ...options,
    fetcher: async (url) => {
      assert.match(url, new RegExp(`/commits/${later}/pulls\\?`));
      const base = { ref: 'main', repo: { full_name: 'example/most' } };
      return response([
        { number: 2, merged_at: '2026-01-01', merge_commit_sha: root, base },
        { number: 3, merged_at: '2026-01-01', merge_commit_sha: later, body: 'User note', base },
        { number: 4, merged_at: null, merge_commit_sha: later, base },
      ]);
    },
  });
  assert.deepEqual(await find(later), {
    number: 3,
    body: 'User note',
    url: 'https://github.com/example/most/pull/3',
  });
});
