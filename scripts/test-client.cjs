const { execFileSync } = require('node:child_process');
const { globSync } = require('node:fs');
const { buildSync } = require('esbuild');

const tests = globSync('tests/**/*.test.ts');
const result = buildSync({
  entryPoints: tests, outdir: '.audit/client', outExtension: { '.js': '.cjs' },
  bundle: true, platform: 'node', target: 'node22', packages: 'external',
  sourcemap: 'inline', metafile: true,
});
execFileSync(process.execPath, ['--enable-source-maps', '--test', ...Object.keys(result.metafile.outputs)], {
  stdio: 'inherit',
});
