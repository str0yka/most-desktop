const { build } = require('esbuild');
const { copyFile, cp, mkdir, rm } = require('node:fs/promises');
const { dirname, join } = require('node:path');

const output = join(__dirname, '..', 'app', 'out');
const renderer = join(output, 'renderer');

async function buildClient() {
  await rm(output, { force: true, recursive: true });
  await mkdir(renderer, { recursive: true });
  await build({
    entryPoints: { main: 'src/main/index.ts', preload: 'src/preload/index.ts' },
    outdir: output, outExtension: { '.js': '.cjs' },
    bundle: true, external: ['electron', 'flag-icons'], platform: 'node', target: 'node22', format: 'cjs',
  });
  await build({
    entryPoints: ['src/renderer/index.tsx'], outfile: join(renderer, 'renderer.js'),
    bundle: true, platform: 'browser', target: 'chrome130', jsx: 'automatic', minify: true,
  });
  for (const asset of ['index.html', 'styles.css', 'theme']) {
    await cp(join('src', 'renderer', asset), join(renderer, asset), { recursive: true });
  }
  for (const name of ['react', 'react-dom', 'scheduler', 'flag-icons']) {
    await copyFile(join(dirname(require.resolve(name + '/package.json')), 'LICENSE'),
      join(output, name + '-LICENSE.txt'));
  }
}

buildClient().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
