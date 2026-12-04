const { execFileSync } = require('node:child_process');
const { copyFile, cp, mkdir, mkdtemp, rename, rm, stat, writeFile } = require('node:fs/promises');
const { dirname, join, resolve } = require('node:path');
const { name, version, main } = require('../package.json');

const root = join(__dirname, '..');
const appName = `Most-${version}-win-x64`;
const tunnelFiles = ['tunnel.exe', 'wintun.dll', 'Wintun-LICENSE.txt'];

async function packageWindows() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('The portable package must be built on Windows x64.');
  }
  if (version !== require('../package-lock.json').version || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version)) {
    throw new Error('Use the same stable version in package.json and package-lock.json.');
  }
  const destination = resolve(process.argv[2] ?? join(root, 'dist', `${appName}.zip`));
  if (!destination.endsWith('.zip')) throw new Error('Use a .zip destination.');
  const electronDirectory = dirname(require('electron'));
  await Promise.all(tunnelFiles.map((name) => stat(join(root, 'dist', name))));
  await mkdir(dirname(destination), { recursive: true });

  const staging = await mkdtemp(join(dirname(destination), 'most-package-'));
  try {
    const portable = join(staging, appName);
    await cp(electronDirectory, portable, { recursive: true, dereference: true });
    await rename(join(portable, 'electron.exe'), join(portable, 'Most.exe'));
    const resources = join(portable, 'resources');
    await rm(join(resources, 'default_app.asar'), { force: true });
    const application = join(resources, 'app');
    await mkdir(join(application, 'dist'), { recursive: true });
    await cp(join(root, 'app'), join(application, 'app'), { recursive: true });
    await cp(
      dirname(require.resolve('flag-icons/package.json')),
      join(application, 'node_modules', 'flag-icons'),
      { recursive: true, dereference: true },
    );
    await writeFile(join(application, 'package.json'), JSON.stringify({ name, version, main }));
    await Promise.all(tunnelFiles.map((name) =>
      copyFile(join(root, 'dist', name), join(application, 'dist', name))));
    const zip = join(staging, 'package.zip');
    execFileSync('tar.exe', ['-a', '-cf', zip, '-C', staging, appName], { stdio: 'inherit' });
    await rename(zip, destination);
    console.log(`Packaged ${destination}`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

packageWindows().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
