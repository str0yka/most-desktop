const { readdirSync, statSync } = require('node:fs');
const { dirname, join, normalize, relative } = require('node:path');
const { extractFile, listPackage, statFile } = require('@electron/asar');

const root = join(__dirname, '..', 'dist', 'installer', 'win-unpacked');
const asar = join(root, 'resources', 'app.asar');
const flagPackage = 'node_modules/flag-icons/package.json';
const flagDirectory = 'node_modules/flag-icons/flags/1x1';
const files = [
  'package.json',
  'app/assets/most.ico',
  'app/out/main.cjs',
  'app/out/preload.cjs',
  ...[
    'index.html', 'renderer.js', 'base.css', 'variant-d.css', 'power-signals.css',
    'inline-subscription.css', 'ascii-field.css', 'glass-layout.css', 'styles.css',
    'most-logo.svg', 'author-logo.svg', 'fonts/inter.ttf', 'fonts/OFL-inter.txt',
    'THIRD_PARTY_NOTICES.txt',
  ].map(name => 'app/out/renderer/' + name),
  ...['react', 'react-dom', 'scheduler', 'flag-icons'].map(name => `app/out/licenses/${name}.txt`),
];
const native = [
  'Most.exe',
  ...['tunnel.exe', 'wintun.dll', 'Wintun-LICENSE.txt', 'Go-LICENSES.txt']
    .map(name => 'resources/tunnel/' + name),
];
function check() {
  const problems = [];
  const entries = new Set(listPackage(asar).map(name => name.replace(/\\/g, '/').replace(/^\//, '')));
  const extract = name => extractFile(asar, normalize(name));
  const localFlagDirectory = join(dirname(require.resolve('flag-icons/package.json')), 'flags', '1x1');
  const flags = readdirSync(localFlagDirectory).filter(name => /^[a-z]{2}\.svg$/.test(name));
  const required = [...files, flagPackage, ...flags.map(name => `${flagDirectory}/${name}`)];
  for (const name of required) {
    if (!entries.has(name) || !(statFile(asar, normalize(name)).size > 0)) {
      problems.push(`Missing or empty ASAR file: ${name}`);
    }
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === 'node_modules/flag-icons' ||
        name.startsWith('node_modules/flag-icons/')) continue;
    if (!files.includes(name) && !files.some(file => file.startsWith(name + '/'))) {
      problems.push(`Unexpected ASAR entry: ${name}`);
    }
  }
  for (const name of native) {
    const info = statSync(join(root, name), { throwIfNoEntry: false });
    if (!info?.isFile() || !info.size) problems.push(`Missing or empty package file: ${name}`);
  }

  if (entries.has('package.json') && JSON.parse(extract('package.json')).main !== 'app/out/main.cjs') {
    problems.push('Package entry point must be app/out/main.cjs.');
  }
  if (entries.has(flagPackage) && JSON.parse(extract(flagPackage)).name !== 'flag-icons') {
    problems.push('Invalid flag-icons package metadata.');
  }
  for (const name of files.filter(file => /\.(?:[cm]?js|html|css|svg)$/.test(file) && entries.has(file))) {
    if (/Most demo|Sample servers for the browser preview|dev-vpn\.js|most\.example/.test(extract(name).toString('utf8'))) {
      problems.push(`Browser demo data found in ${name}`);
    }
  }

  if (problems.length) throw new Error(problems.join('\n'));
  console.log(`Verified ${relative(process.cwd(), root)} and ${flags.length} country flags.`);
}

try {
  check();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
