/** @import {PullRequestInput} from './pull-request-policy.mjs' */

import { readFileSync } from 'node:fs';

import { checkPullRequest } from './pull-request-policy.mjs';

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * @param {unknown} value
 * @returns {value is PullRequestInput}
 */
const isPullRequest = (value) => {
  if (!isRecord(value)) {
    return false;
  }
  const { head, title, body } = value;
  const hasValidHead = head === undefined || (isRecord(head) && typeof head.ref === 'string');
  const hasValidTitle = title === undefined || typeof title === 'string';
  const hasValidBody = body === undefined || body === null || typeof body === 'string';
  return hasValidHead && hasValidTitle && hasValidBody;
};

try {
  const {
    env: { GITHUB_EVENT_PATH: eventPath }
  } = process;
  if (eventPath === undefined || eventPath.length === 0) {
    throw new Error('GITHUB_EVENT_PATH must point to a pull request event');
  }
  /** @type {unknown} */
  const event = JSON.parse(readFileSync(eventPath, 'utf8'));
  if (!isRecord(event) || !isPullRequest(event.pull_request)) {
    throw new Error('the event does not contain a valid pull request');
  }
  const errors = await checkPullRequest(event.pull_request);
  for (const error of errors) {
    console.error(`vpn-client: ${error}`);
  }
  if (errors.length > 0) {
    process.exitCode = 1;
  } else {
    console.log('pull request title, branch, issue reference, and release notes are valid');
  }
} catch (error) {
  console.error(`vpn-client: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
