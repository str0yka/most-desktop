"use strict";

const { build } = require('esbuild');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { dirname, extname, join } = require('node:path');

const host = '127.0.0.1';
const port = 5173;
const url = `http://${host}:${port}/`;
const rendererDirectory = join(__dirname, '..', 'src', 'renderer');
const flagDirectory = join(dirname(require.resolve('flag-icons/package.json')), 'flags', '1x1');
const contentTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.ttf', 'font/ttf'],
]);

function resolveAsset(pathname) {
  if (pathname === '/renderer.js') return join(rendererDirectory, 'index.tsx');
  if (pathname === '/dev-vpn.js') return join(__dirname, '..', 'src', 'dev', 'index.ts');
  if (pathname === '/favicon.ico') return join(__dirname, '..', 'app', 'assets', 'most.ico');

  const flag = /^\/flags\/([a-z]{2}\.svg)$/.exec(pathname);
  if (flag) return join(flagDirectory, flag[1]);

  if (/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.[a-z]+$/i.test(pathname)) {
    return join(rendererDirectory, pathname.slice(1));
  }
}

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const [path] = request.url.split('?', 1);
  const pathname = path === '/' ? '/index.html' : path;
  const file = resolveAsset(pathname);
  const contentType = contentTypes.get(extname(pathname));
  if (!file || !contentType) {
    response.writeHead(404).end();
    return;
  }

  try {
    let content;
    if (file.endsWith('.ts') || file.endsWith('.tsx')) {
      const result = await build({
        entryPoints: [file], bundle: true, write: false, platform: 'browser', jsx: 'automatic', target: 'chrome130',
      });
      content = result.outputFiles[0].contents;
    } else {
      content = await readFile(file);
    }
    if (pathname === '/index.html') {
      content = content.toString('utf8')
        .replace('<title>Most</title>', '<title>Most (browser dev)</title>')
        .replace(/<script\b/, '<script defer src="/dev-vpn.js"></script>\n    <script');
    }

    response.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    if (error.code === 'ENOENT') {
      response.writeHead(404).end();
    } else {
      console.error(error);
      response.writeHead(500).end();
    }
  }
});

server.on('error', (error) => {
  console.error(`Could not start Most at ${url} (${error.code ?? error.message}).`);
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`Open Most in your browser at ${url}`);
  console.log('VPN actions use simulated data. Refresh the page to see source changes.');
});
