import { execFileSync, spawnSync } from 'node:child_process';

import { lintMessage, reportProblems } from './lint-message.mjs';

/** @returns {Promise<void>} */
const lintHistory = async () => {
  const records = execFileSync('git', ['log', '--encoding=UTF-8', '--format=%H%x00%B%x00', 'HEAD'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  }).split('\0');
  let count = 0;
  while (records.length > 1) {
    const hash = records.shift()?.trim();
    const message = records.shift();
    if (hash === undefined || hash.length === 0 || message === undefined) {
      continue;
    }
    const report = await lintMessage(message);
    count += 1;
    if (!report.valid) {
      console.error(`invalid commit ${hash.slice(0, 8)}`);
      reportProblems(report);
      process.exitCode = 1;
    }
  }
  if (process.exitCode === undefined || process.exitCode === 0) {
    console.log(`checked ${count} commit(s)`);
  }
};

try {
  if (spawnSync('git', ['rev-parse', '--git-dir'], { stdio: 'ignore' }).status !== 0) {
    throw new Error('run this command inside the git repository');
  }
  if (spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { stdio: 'ignore' }).status !== 0) {
    console.log('no commits to check yet');
  } else {
    await lintHistory();
  }
} catch (error) {
  console.error(`vpn-client: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
