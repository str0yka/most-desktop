import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const COMMITLINT_CLI = fileURLToPath(import.meta.resolve('@commitlint/cli/cli.js'));
const { status, error } = spawnSync(
  process.execPath,
  [COMMITLINT_CLI, '--edit', ...process.argv.slice(2)],
  { stdio: 'inherit' }
);
if (error !== undefined) {
  console.error(error.message);
}
process.exitCode = status ?? 1;
