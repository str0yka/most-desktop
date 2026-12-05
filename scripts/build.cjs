const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { copyFile, mkdir, readFile, readdir, writeFile } = require('node:fs/promises');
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

async function writeGoNotices(inspectGo, tunnel) {
  const { GoVersion, Deps } = JSON.parse(inspectGo(['version', '-m', '-json', tunnel]));
  const directories = new Map(
    inspectGo(['list', '-m', '-f', '{{.Path}}|{{.Dir}}', ...Deps.map((module) => module.Path)])
      .split(/\r?\n/u)
      .map((line) => line.split('|')),
  );
  const proxyPath = (value) => value.replace(/[A-Z]/gu, (letter) => `!${letter.toLowerCase()}`);
  const components = [
    { name: `Go ${GoVersion}`, dir: inspectGo(['env', 'GOROOT']), source: `https://go.dev/dl/#${GoVersion}` },
    ...Deps.map((module) => {
      const { Path, Version } = module.Replace ?? module;
      return {
        name: `${Path} ${Version}`,
        dir: directories.get(module.Path),
        source: `https://proxy.golang.org/${proxyPath(Path)}/@v/${proxyPath(Version)}.zip`,
      };
    }),
  ];

  const notices = await Promise.all(components.map(async ({ name, dir, source }) => {
    const files = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^(LICENSE|LICENCE|COPYING|NOTICE|PATENTS|COPYRIGHT)([._-]|$)/iu.test(entry.name))
      .map((entry) => entry.name).sort();
    if (files.length === 0) throw new Error(`No license notices found for ${name}.`);
    const texts = await Promise.all(files.map(async (file) =>
      `${file}\n\n${(await readFile(join(dir, file), 'utf8')).trimEnd()}`));
    return [name, `Source: ${source}`, ...texts].join('\n\n');
  }));
  await writeFile(join(dist, 'Go-LICENSES.txt'), `${notices.join('\n\n----------------------------------------\n\n')}\n`);
}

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

  const goCommand = existsSync(go) ? go : 'go.exe';
  const tunnel = join(dist, 'tunnel.exe');
  const goOptions = {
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
  };
  execFileSync(goCommand, ['build', '-trimpath', '-o', tunnel, './cmd/tunnel'], { ...goOptions, stdio: 'inherit' });
  if (process.argv.includes('--installer-helper')) {
    execFileSync(goCommand, ['build', '-trimpath', '-ldflags=-s -w', '-o', join(dist, 'installer-helper.exe'), './cmd/installer-helper'], {
      ...goOptions,
      stdio: 'inherit',
    });
  }
  if (process.argv.includes('--notices')) {
    const inspectGo = (args) => execFileSync(goCommand, args, { ...goOptions, encoding: 'utf8' }).trim();
    await writeGoNotices(inspectGo, tunnel);
  }
}

build().catch((error) => {
  console.error(error.code === 'ENOENT' ? 'Установите Go 1.27 или новее и добавьте его в PATH.' : error.message);
  process.exitCode = 1;
});
