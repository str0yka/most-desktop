import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const windowURL = 'tunnel://app/index.html';
const flagDirectory = join(dirname(require.resolve('flag-icons/package.json')), 'flags', '1x1');
const assets = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['styles.css', 'text/css; charset=utf-8'],
  ['renderer.js', 'text/javascript; charset=utf-8'],
  ['theme/base.css', 'text/css; charset=utf-8'],
  ['theme/variant-d.css', 'text/css; charset=utf-8'],
  ['theme/power-signals.css', 'text/css; charset=utf-8'],
  ['theme/inline-subscription.css', 'text/css; charset=utf-8'],
  ['theme/ascii-field.css', 'text/css; charset=utf-8'],
  ['theme/glass-layout.css', 'text/css; charset=utf-8'],
  ['theme/most-logo.svg', 'image/svg+xml'],
  ['theme/author-logo.svg', 'image/svg+xml'],
  ['theme/fonts/inter.ttf', 'font/ttf'],
]);

export async function serveAsset({ url, method }: Request) {
  const prefix = 'tunnel://app/';
  if (method !== 'GET' || !url.startsWith(prefix)) return new Response(null, { status: 404 });
  const name = url.slice(prefix.length);
  const flag = /^flags\/([a-z]{2}\.svg)$/.exec(name);
  const contentType = flag ? 'image/svg+xml' : assets.get(name);
  if (!contentType) return new Response(null, { status: 404 });

  const path = flag ? join(flagDirectory, flag[1]) : join(__dirname, 'renderer', name);
  try {
    const content = await readFile(path);
    return new Response(content, { headers: { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' } });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    return new Response(null, { status: 404 });
  }
}
