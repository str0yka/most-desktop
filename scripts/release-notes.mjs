import { execFileSync } from 'node:child_process';
import { headerPattern } from './commit-policy.mjs';
import { readWhatsNew } from './whats-new.mjs';

export const shaPattern = /^[a-f0-9]{40}$/u;
export const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

export function git(args, cwd = process.cwd()) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function compareVersions(left, right) {
  const leftParts = left.split('.').map(BigInt);
  const rightParts = right.split('.').map(BigInt);
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] > rightParts[index] ? 1 : -1;
  }
  return 0;
}

export async function precedingRelease(github, version) {
  if (!versionPattern.test(version)) throw new Error('Expected a stable release version.');
  const published = (await github.releases()).filter((release) =>
    typeof release.tag_name === 'string' && release.tag_name.startsWith('v') &&
    versionPattern.test(release.tag_name.slice(1)) && !release.draft && !release.prerelease);
  if (published.some((release) => compareVersions(release.tag_name.slice(1), version) > 0)) {
    throw new Error(`GitHub already has a release newer than v${version}.`);
  }
  const previous = published
    .filter((release) => release.tag_name !== `v${version}`)
    .sort((left, right) => compareVersions(right.tag_name.slice(1), left.tag_name.slice(1)))[0];
  if (!previous) return null;
  const sha = await github.tagCommit(previous.tag_name);
  if (!shaPattern.test(sha)) {
    throw new Error(`GitHub release ${previous.tag_name} did not identify its commit.`);
  }
  return { tag: previous.tag_name, sha };
}

export function firstParentHistory(sha, cwd) {
  if (!shaPattern.test(sha)) throw new Error('Expected a full Git commit SHA.');
  if (git(['rev-parse', '--is-shallow-repository'], cwd).trim() !== 'false') {
    throw new Error('Release notes require a complete checkout of main.');
  }
  return git(['log', '--first-parent', '--reverse', '--encoding=UTF-8', '--format=%H%x00%s', sha], cwd)
    .trimEnd()
    .split(/\r?\n/u)
    .map((line) => {
      const [id, subject] = line.split('\0');
      return { sha: id, subject };
    });
}

export function githubPullRequests({ repository, token, fetcher = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !token) {
    throw new Error('Release notes require GITHUB_REPOSITORY and a GitHub token with pull request read access.');
  }
  return async (sha) => {
    const matches = [];
    for (let page = 1; ; page += 1) {
      const url = `https://api.github.com/repos/${repository}/commits/${sha}/pulls?per_page=100&page=${page}`;
      const response = await fetcher(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`GitHub PR lookup for ${sha} returned HTTP ${response.status}.`);
      const pulls = await response.json();
      if (!Array.isArray(pulls)) throw new Error('GitHub did not return a list of pull requests.');
      matches.push(...pulls.filter((pull) =>
        pull.merged_at && pull.base?.ref === 'main' && pull.base?.repo?.full_name === repository));
      if (pulls.length < 100) break;
    }

    const mergedHere = matches.filter((pull) => pull.merge_commit_sha === sha);
    const candidates = mergedHere.length ? mergedHere : matches;
    if (candidates.length > 1) throw new Error(`More than one merged PR matches ${sha}.`);
    const pull = candidates[0];
    if (!pull) return null;
    if (!Number.isSafeInteger(pull.number) || pull.number < 1) {
      throw new Error(`GitHub PR lookup for ${sha} did not identify the pull request.`);
    }
    return {
      number: pull.number,
      body: pull.body,
      url: `https://github.com/${repository}/pull/${pull.number}`,
    };
  };
}

export async function collectReleaseNotes({ history, previous, policySha, pullForCommit }) {
  const start = previous ? history.findIndex((commit) => commit.sha === previous.sha) : -1;
  if (previous && start === -1) {
    throw new Error(`Previous release ${previous.tag} is outside the first-parent history of main.`);
  }
  const policyIndex = policySha ? history.findIndex((commit) => commit.sha === policySha) : -1;
  const notesByType = { feat: [], fix: [], other: [] };
  const seen = new Set();
  for (const [offset, commit] of history.slice(start + 1).entries()) {
    const header = headerPattern.exec(commit.subject);
    const type = header?.[1];
    const pull = await pullForCommit(commit.sha);
    if (pull && seen.has(pull.number)) continue;
    if (pull) seen.add(pull.number);
    const note = pull ? readWhatsNew(pull.body) : { kind: 'missing' };
    if (note.kind === 'skip') continue;
    if (note.kind === 'notes') {
      const entry = type === 'feat' || type === 'fix' ? notesByType[type] : notesByType.other;
      entry.push({ text: note.text, pull });
    } else {
      if (pull && policyIndex !== -1 && start + 1 + offset > policyIndex) {
        throw new Error(`PR #${pull.number} needs a valid What's new? section.`);
      }
      if (type === 'feat' || type === 'fix') notesByType[type].push({ text: header[3], pull });
    }
  }
  return notesByType;
}

export function renderReleaseNotes(version, notes) {
  const lines = [`# Most v${version}`];
  for (const [kind, title] of [['feat', 'Новое'], ['fix', 'Исправления'], ['other', 'Изменения']]) {
    if (!notes[kind].length) continue;
    lines.push('', `## ${title}`, '');
    for (const { text, pull } of notes[kind]) {
      const [first, ...rest] = text.split(/\r?\n/u);
      const source = pull ? ` ([#${pull.number}](${pull.url}))` : '';
      if (/^(?:[-+*]|\d+[.)])\s+/u.test(first)) {
        lines.push(`${first}${source}`, ...rest);
      } else {
        lines.push(`- ${first}${source}`);
        for (const line of rest) lines.push(line ? `  ${line}` : '');
      }
    }
  }
  if (lines.length === 1) lines.push('', 'Нет пользовательских изменений.');
  return `${lines.join('\n')}\n`;
}

export async function releaseNotes({ sha, version, github, cwd, repository, githubToken }) {
  const previous = await precedingRelease(github, version);
  const history = firstParentHistory(sha, cwd);
  const parserIntroductions = git([
    'log', '--first-parent', '--diff-filter=A', '--format=%H', sha, '--', 'scripts/whats-new.mjs',
  ], cwd).trim();
  const policySha = parserIntroductions ? parserIntroductions.split(/\r?\n/u).at(-1) : null;
  const notes = await collectReleaseNotes({
    history,
    previous,
    policySha,
    pullForCommit: githubPullRequests({ repository, token: githubToken }),
  });
  return renderReleaseNotes(version, notes);
}
