import { globSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

const entries = globSync('tests/client/**/*.test.ts');
if (!entries.length) throw new Error('No client tests found.');
const result = await build({
  entryPoints: entries,
  outdir: '.audit/client-tests',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outExtension: { '.js': '.cjs' },
  metafile: true,
});
execFileSync(process.execPath, ['--test', ...Object.keys(result.metafile.outputs)], { stdio: 'inherit' });
