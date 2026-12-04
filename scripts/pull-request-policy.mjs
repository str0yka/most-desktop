import { branchPattern, readBranchPrefix } from './commit-policy.mjs';
import { lintMessage } from './lint-message.mjs';
import { readWhatsNew } from './whats-new.mjs';

/**
 * @typedef {object} PullRequestInput
 * @property {{ ref: string }} [head]
 * @property {string} [title]
 * @property {string | null} [body]
 */

/**
 * @param {string | null | undefined} body
 * @param {string} issueNumber
 * @returns {boolean}
 */
const hasClosingReference = (body, issueNumber) =>
  Array.from(
    (body ?? '').matchAll(/\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\s+#([1-9]\d*)\b/giu),
    (match) => match[1]
  ).includes(issueNumber);

/**
 * @param {PullRequestInput} pullRequest
 * @returns {Promise<string[]>}
 */
export const checkPullRequest = async (pullRequest) => {
  const errors = [];
  const branch = pullRequest.head?.ref ?? '';
  const title = pullRequest.title ?? '';

  if (!branch.startsWith('issue/') || !branchPattern.test(branch)) {
    errors.push('use an issue/<number>-<lowercase-kebab-slug> source branch');
  }
  if (readBranchPrefix(title) !== branch) {
    errors.push('the pull request title must use its source branch as the prefix');
  }
  const report = await lintMessage(title);
  errors.push(...report.errors.map(({ message }) => message));
  const issueNumber = /^issue\/([1-9]\d*)-/u.exec(branch)?.[1];
  if (issueNumber !== undefined && !hasClosingReference(pullRequest.body, issueNumber)) {
    errors.push(`include "Closes #${issueNumber}" in the pull request description`);
  }
  const releaseNotes = readWhatsNew(pullRequest.body);
  if (releaseNotes.kind === 'missing' || releaseNotes.kind === 'invalid') {
    errors.push(`fill one "## What's new?" section with a user-facing change or the exact line "Нет пользовательских изменений"`);
  }
  return errors;
};
