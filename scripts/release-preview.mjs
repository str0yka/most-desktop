import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configuredGitHub, fileSha256 } from './release-github.mjs';
import { git, releaseNotes, shaPattern, versionPattern } from './release-notes.mjs';

const hashPattern = /^[a-f0-9]{64}$/u;
export const artifactName = (version) => `Most-${version}-win-x64-setup.exe`;

export function versionAtCommit(sha, cwd) {
  if (!shaPattern.test(sha)) throw new Error('Expected a full Git commit SHA.');
  const { version } = JSON.parse(git(['show', `${sha}:package.json`], cwd));
  const lock = JSON.parse(git(['show', `${sha}:package-lock.json`], cwd));
  if (!versionPattern.test(version) || lock.version !== version || lock.packages?.['']?.version !== version) {
    throw new Error('package.json and package-lock.json must use the same stable version.');
  }
  return version;
}

export async function makePreview({ dir, sha, github, repository, githubToken, unsigned = false }) {
  const version = versionAtCommit(sha);
  const packagePath = join(dir, artifactName(version));
  const notesPath = join(dir, 'release-notes.md');
  const packageHash = await fileSha256(packagePath);
  const notes = await releaseNotes({ sha, version, github, repository, githubToken });
  await writeFile(notesPath, notes);
  const manifest = {
    sha,
    version,
    repository,
    unsigned,
    packageSha256: packageHash,
    notesSha256: await fileSha256(notesPath),
  };
  await writeFile(join(dir, 'preview.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return notes;
}

export async function loadPreview(dir, expectedSha, repository, unsigned = false) {
  const manifest = JSON.parse(await readFile(join(dir, 'preview.json'), 'utf8'));
  if (manifest.sha !== expectedSha || !shaPattern.test(manifest.sha) ||
      manifest.repository !== repository || !versionPattern.test(manifest.version) ||
      !hashPattern.test(manifest.packageSha256) || !hashPattern.test(manifest.notesSha256)) {
    throw new Error('Preview metadata does not match the successful run or the GitHub repository.');
  }
  if (manifest.unsigned !== unsigned) {
    throw new Error('Preview signing mode does not match the requested release.');
  }
  const packagePath = join(dir, artifactName(manifest.version));
  const notesPath = join(dir, 'release-notes.md');
  const [packageHash, notesHash] = await Promise.all([fileSha256(packagePath), fileSha256(notesPath)]);
  if (packageHash !== manifest.packageSha256 || notesHash !== manifest.notesSha256) {
    throw new Error('Preview files do not match their recorded SHA-256 checksums.');
  }
  return { ...manifest, packagePath, notes: await readFile(notesPath, 'utf8') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const dir = resolve(process.argv[2] ?? 'dist/release-preview');
    const sha = process.env.GITHUB_SHA ?? git(['rev-parse', 'HEAD']).trim();
    const github = configuredGitHub();
    const notes = await makePreview({
      dir,
      sha,
      github,
      repository: github.repository,
      githubToken: process.env.GITHUB_TOKEN,
      unsigned: process.env.MOST_UNSIGNED_RELEASE === 'true',
    });
    process.stdout.write(notes);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
