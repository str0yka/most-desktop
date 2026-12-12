const assert = require('node:assert/strict');
const { statSync } = require('node:fs');
const { join, normalize, sep } = require('node:path');
const { extractFile, listPackage } = require('@electron/asar');

const unpacked = join(__dirname, '..', 'dist', 'installer', 'win-unpacked');
const resources = join(unpacked, 'resources');
const archive = join(resources, 'app.asar');
const read = file => extractFile(archive, normalize(file));
const entry = JSON.parse(read('package.json')).main;
assert.equal(entry, 'app/out/main.cjs');
const files = [
  entry, 'app/assets/most.ico', 'app/out/preload.cjs',
  ...['react', 'react-dom', 'scheduler', 'flag-icons'].map(name => 'app/out/' + name + '-LICENSE.txt'),
  ...['index.html', 'renderer.js', 'styles.css', 'theme/base.css', 'theme/variant-d.css',
    'theme/power-signals.css', 'theme/inline-subscription.css', 'theme/ascii-field.css',
    'theme/glass-layout.css', 'theme/most-logo.svg', 'theme/author-logo.svg',
    'theme/fonts/inter.ttf', 'theme/fonts/OFL-inter.txt', 'theme/THIRD_PARTY_NOTICES.txt',
  ].map(name => 'app/out/renderer/' + name),
];
for (const file of files) assert.ok(read(file).length, file);
for (const name of listPackage(archive)) {
  const file = name.split(sep).join('/').replace(/^\//, '');
  if (file === 'package.json' || file === 'node_modules' || /^node_modules\/flag-icons(\/|$)/.test(file)) continue;
  assert.ok(files.some(path => path === file || path.startsWith(file + '/')), 'Unexpected file: ' + file);
}
assert.equal(JSON.parse(read('node_modules/flag-icons/package.json')).name, 'flag-icons');
assert.ok(read('node_modules/flag-icons/flags/1x1/de.svg').length);
assert.doesNotMatch(read('app/out/renderer/renderer.js').toString(), /most\.example|Most demo|dev-vpn\.js/);
assert.ok(statSync(join(unpacked, 'Most.exe')).size);
for (const file of ['tunnel.exe', 'wintun.dll', 'Wintun-LICENSE.txt', 'Go-LICENSES.txt']) {
  assert.ok(statSync(join(resources, 'tunnel', file)).size, file);
}
console.log('Verified Most, app.asar, client resources, flag-icons, tunnel, Wintun and licenses.');
