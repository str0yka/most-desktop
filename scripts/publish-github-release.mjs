import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configuredGitHub } from './release-github.mjs';
import { firstParentHistory, git, releaseNotes } from './release-notes.mjs';
import { artifactName, loadPreview, versionAtCommit } from './release-preview.mjs';

function assertTag(tag, actualSha, expectedSha, allowMissing = false) {
  if (actualSha === null && allowMissing) return;
  if (actualSha !== expectedSha) {
    throw new Error(`GitHub tag ${tag} does not match the approved commit.`);
  }
}

function assertRelease(release, tag, preview, tagSha) {
  if (!Number.isSafeInteger(release.id) || release.id < 1 ||
      typeof release.draft !== 'boolean' || release.tag_name !== tag ||
      release.prerelease || release.name !== `Most ${tag}` || release.body !== preview.notes ||
      (tagSha === null && (!release.draft || release.target_commitish !== preview.sha))) {
    throw new Error(`GitHub release ${tag} conflicts with the approved preview.`);
  }
}

async function findAsset(github, release, name) {
  const matches = (await github.assets(release.id)).filter((asset) => asset.name === name);
  if (matches.length > 1) throw new Error(`Multiple GitHub assets match ${name}.`);
  return matches[0];
}

function assertAsset(asset, name, sha256) {
  if (asset?.name !== name || asset.state !== 'uploaded' || asset.digest !== `sha256:${sha256}`) {
    throw new Error(`GitHub asset ${name} does not match the approved installer SHA-256 checksum.`);
  }
}

export async function publishRelease({ preview, github }) {
  if (preview.unsigned && !['0.2.0', '0.3.0'].includes(preview.version)) {
    throw new Error('A Windows signature is required outside the v0.2.0 and v0.3.0 release exceptions.');
  }

  const tag = `v${preview.version}`;
  const name = artifactName(preview.version);
  const [releases, tagSha] = await Promise.all([github.releases(), github.tagCommit(tag)]);
  assertTag(tag, tagSha, preview.sha, true);

  const matches = releases.filter((release) => release.tag_name === tag);
  if (matches.length > 1) throw new Error(`Multiple GitHub releases match ${tag}.`);
  const release = matches[0] ?? await github.createDraft(tag, preview.sha, preview.notes);
  assertRelease(release, tag, preview, tagSha);

  let asset = await findAsset(github, release, name);
  if (!release.draft) {
    assertTag(tag, tagSha, preview.sha);
    assertAsset(asset, name, preview.packageSha256);
    return release;
  }

  if (asset?.state === 'starter' && asset.size === 0) {
    await github.deleteAsset(asset.id);
    asset = undefined;
  }
  asset ??= await github.uploadAsset(release, name, preview.packagePath);
  assertAsset(asset, name, preview.packageSha256);

  const currentTag = await github.tagCommit(tag);
  if (currentTag === null) {
    await github.createTag(tag, preview.sha);
    assertTag(tag, await github.tagCommit(tag), preview.sha);
  } else {
    assertTag(tag, currentTag, preview.sha);
  }

  const published = await github.publishDraft(release.id);
  assertTag(tag, await github.tagCommit(tag), preview.sha);
  assertRelease(published, tag, preview, preview.sha);
  if (published.draft || published.id !== release.id) {
    throw new Error(`GitHub did not publish the approved draft for ${tag}.`);
  }
  assertAsset(await findAsset(github, published, name), name, preview.packageSha256);
  return published;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const github = configuredGitHub();
    const main = git(['rev-parse', 'HEAD']).trim();
    const dir = resolve(process.argv[2] ?? 'dist/release-preview');
    const unsigned = process.env.MOST_UNSIGNED_RELEASE === 'true';
    const preview = await loadPreview(dir, process.env.PREVIEW_SHA, github.repository, unsigned);
    if (process.env.GITHUB_REF !== 'refs/heads/main' || process.env.GITHUB_SHA !== main ||
        !firstParentHistory(main).some(({ sha }) => sha === preview.sha)) {
      throw new Error('The preview commit must remain in the first-parent history of main.');
    }
    if (preview.version !== versionAtCommit(preview.sha)) {
      throw new Error('The preview version does not match the approved commit.');
    }
    const currentNotes = await releaseNotes({
      sha: preview.sha,
      version: preview.version,
      github,
      repository: github.repository,
      githubToken: process.env.GITHUB_TOKEN,
    });
    if (preview.notes !== currentNotes) throw new Error('Release notes changed. Create a new preview.');
    const release = await publishRelease({ preview, github });
    console.log(`Published Most ${release.tag_name} at ${preview.sha}. ${release.html_url}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
