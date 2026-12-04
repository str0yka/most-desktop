const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { copyFile, mkdir, readFile, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const tools = join(root, '.tools');
const dist = join(root, 'dist');
const go = join(tools, 'go', 'bin', 'go.exe');
const wintunZip = join(tools, 'wintun.zip');
const wintunFolder = join(tools, 'wintun');
const wintunURL = 'https://www.wintun.net/builds/wintun-0.14.1.zip';
const wintunHash = '07c256185d6ee3652e09fa55c0b673e2624b565e02c4b9091c79ca7d2f24ef51';

async function build() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('Для сборки нужен Windows x64.');
  }
  require('electron');
  await Promise.all([mkdir(wintunFolder, { recursive: true }), mkdir(dist, { recursive: true })]);

  let archive;
  if (existsSync(wintunZip)) {
    archive = await readFile(wintunZip);
  } else {
    const response = await fetch(wintunURL, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Не удалось скачать Wintun (HTTP ${response.status}).`);
    archive = Buffer.from(await response.arrayBuffer());
  }
  const hash = createHash('sha256').update(archive).digest('hex');
  if (hash !== wintunHash) throw new Error('Контрольная сумма архива Wintun не совпала.');
  if (!existsSync(wintunZip)) await writeFile(wintunZip, archive);

  execFileSync('tar.exe', ['-xf', wintunZip, '-C', wintunFolder], { stdio: 'inherit' });
  await copyFile(join(wintunFolder, 'wintun', 'bin', 'amd64', 'wintun.dll'), join(dist, 'wintun.dll'));
  await copyFile(join(wintunFolder, 'wintun', 'LICENSE.txt'), join(dist, 'Wintun-LICENSE.txt'));

  execFileSync(existsSync(go) ? go : 'go.exe', [
    'build', '-trimpath', '-o', join(dist, 'tunnel.exe'), './cmd/tunnel',
  ], {
    cwd: root,
    env: {
      ...process.env,
      GOOS: 'windows',
      GOARCH: 'amd64',
      CGO_ENABLED: '0',
      GOMODCACHE: process.env.GOMODCACHE || join(tools, 'go-mod'),
      GOCACHE: process.env.GOCACHE || join(tools, 'go-cache'),
      GOPATH: process.env.GOPATH || join(tools, 'go-path'),
    },
    stdio: 'inherit',
  });
}

build().catch((error) => {
  console.error(error.code === 'ENOENT' ? 'Установите Go 1.27 или новее и добавьте его в PATH.' : error.message);
  process.exitCode = 1;
});
