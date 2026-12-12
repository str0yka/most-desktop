import { cp, mkdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';

await rm('app/out', { recursive: true, force: true });
await build({
  entryPoints: { main: 'src/main/index.ts', preload: 'src/preload/index.ts' },
  outdir: 'app/out',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron', 'flag-icons/package.json'],
});
await cp('src/renderer/public', 'app/out/renderer', { recursive: true });
await build({
  entryPoints: ['src/renderer/index.tsx'],
  outfile: 'app/out/renderer/renderer.js',
  platform: 'browser',
  bundle: true,
  minify: true,
  target: 'chrome130',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});

await mkdir('app/out/licenses');
for (const name of ['react', 'react-dom', 'scheduler', 'flag-icons']) {
  await cp(`node_modules/${name}/LICENSE`, `app/out/licenses/${name}.txt`);
}
