import { existsSync } from 'node:fs';

if (
  process.env.HUSKY !== '0' &&
  (process.env.CI === undefined || process.env.CI.length === 0) &&
  process.env.NODE_ENV !== 'production' &&
  existsSync('.git')
) {
  const { default: install } = await import('husky');
  const error = install();
  if (error.length > 0) {
    console.error(`vpn-client: could not install git hooks: ${error.trim()}`);
    process.exitCode = 1;
  }
}
