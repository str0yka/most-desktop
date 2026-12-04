import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configuredGitLab } from './release-gitlab.mjs';
import { firstParentHistory, git, releaseNotes } from './release-notes.mjs';
import { artifactName, loadPreview, versionAtCommit } from './release-preview.mjs';

function pushTag(repo, sha, tag, token) {
  const auth = Buffer.from(`oauth2:${token}`).toString('base64');
  const env = {
    ...process.env,
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${auth}`,
    GIT_CONFIG_KEY_1: 'http.followRedirects',
    GIT_CONFIG_VALUE_1: 'false',
    GIT_CONFIG_KEY_2: 'credential.helper',
    GIT_CONFIG_VALUE_2: '',
    GIT_TERMINAL_PROMPT: '0',
  };
  try {
    execFileSync('git', ['push', repo, `${sha}:refs/tags/${tag}`], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new Error(`Could not push ${tag} to GitLab. Check repository and tag permissions and retry.`);
  }
}

async function gitLabRepository(gitLab) {
  const project = await gitLab.json('');
  const repo = new URL(project.http_url_to_repo);
  if (repo.origin !== gitLab.server.origin || repo.username || repo.password ||
      repo.search || repo.hash || !repo.pathname.endsWith('.git')) {
    throw new Error('GitLab returned an unexpected repository URL.');
  }
  return repo.href;
}

function verifyRelease(release, preview, packageUrl) {
  if (release.commit?.id !== preview.sha ||
      release.description !== preview.notes ||
      !release.assets?.links?.some((link) =>
        link.name === artifactName(preview.version) && link.url === packageUrl)) {
    throw new Error(`GitLab release v${preview.version} conflicts with the approved preview.`);
  }
}

export async function publishRelease({ preview, gitLab, ensureTag }) {
  const tag = `v${preview.version}`;
  const tagPath = `/repository/tags/${tag}`;
  const releasePath = `/releases/${tag}`;
  const name = artifactName(preview.version);
  const packageUrl = `${gitLab.api}/packages/generic/most/${preview.version}/${name}`;
  const [existingTag, existingRelease, existingHash] = await Promise.all([
    gitLab.json(tagPath, { optional: true }),
    gitLab.json(releasePath, { optional: true }),
    gitLab.packageHash(packageUrl),
  ]);
  if (existingTag && existingTag.commit?.id !== preview.sha) {
    throw new Error(`GitLab tag ${tag} points to a different commit.`);
  }
  if (existingHash !== null && existingHash !== preview.packageSha256) {
    throw new Error(`GitLab package ${name} has a different SHA-256 checksum.`);
  }
  if (existingRelease) verifyRelease(existingRelease, preview, packageUrl);

  if (!existingTag) {
    await ensureTag(preview.sha, tag);
    const publishedTag = await gitLab.json(tagPath);
    if (publishedTag.commit?.id !== preview.sha) {
      throw new Error(`GitLab did not confirm ${tag} at the approved commit.`);
    }
  }
  if (existingHash === null) {
    await gitLab.uploadPackage(packageUrl, preview.packagePath);
    if (await gitLab.packageHash(packageUrl) !== preview.packageSha256) {
      throw new Error(`GitLab did not confirm the uploaded ${name} checksum.`);
    }
  }
  if (!existingRelease) {
    await gitLab.json('/releases', {
      body: {
        tag_name: tag,
        name: `Most ${tag}`,
        description: preview.notes,
        assets: { links: [{ name, url: packageUrl, link_type: 'package' }] },
      },
    });
  }
  const release = await gitLab.json(releasePath);
  verifyRelease(release, preview, packageUrl);
  return release;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const token = process.env.GITLAB_RELEASE_TOKEN;
    if (!token) throw new Error('GITLAB_RELEASE_TOKEN is required to publish.');
    const main = git(['rev-parse', 'HEAD']).trim();
    const gitLab = configuredGitLab(token);
    const dir = resolve(process.argv[2] ?? 'dist/release-preview');
    const expectedSha = process.env.PREVIEW_SHA;
    const preview = await loadPreview(dir, expectedSha, gitLab.api);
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
      gitLab,
      repository: process.env.GITHUB_REPOSITORY,
      githubToken: process.env.GITHUB_TOKEN,
    });
    if (preview.notes !== currentNotes) throw new Error('Release notes changed. Create a new preview.');
    const release = await publishRelease({
      preview,
      gitLab,
      ensureTag: async (sha, tag) => pushTag(await gitLabRepository(gitLab), sha, tag, token),
    });
    console.log(`Published Most ${release.tag_name} at ${preview.sha}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
