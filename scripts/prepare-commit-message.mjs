import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

import { prefixCommitMessage } from './commit-policy.mjs';

/** @returns {string | null} */
const readCurrentBranch = () => {
  try {
    return execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return null;
  }
};

try {
  const messagePath = process.argv[2];
  if (messagePath === undefined) {
    throw new Error('missing commit message file');
  }
  const message = readFileSync(messagePath, 'utf8');
  const prepared = prefixCommitMessage(message, readCurrentBranch());
  if (prepared !== message) {
    writeFileSync(messagePath, prepared, 'utf8');
  }
} catch (error) {
  console.error(`vpn-client: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
