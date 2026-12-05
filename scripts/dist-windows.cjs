const { cp, mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { Arch, Platform, build } = require('electron-builder');
const nsis = require('app-builder-lib/out/targets/nsis/nsisUtil');

async function removeEarlyDirectoryCreation(templates, file, callback) {
  const path = join(templates, file);
  const original = await readFile(path, 'utf8');
  const script = original.replace(/\r\n/gu, '\n');
  const start = script.indexOf(`Function ${callback}\n`);
  const end = script.indexOf('\nFunctionEnd', start);
  const startup = script.slice(start, end);
  const setPath = '\n  SetOutPath $INSTDIR\n';
  if (start < 0 || end < 0 || startup.split(setPath).length !== 2) {
    throw new Error(`Unexpected NSIS startup in ${file}`);
  }
  await writeFile(path, script.slice(0, start) + startup.replace(setPath, '\n') + script.slice(end));
}

async function dist() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--config.forceCodeSigning=true')) {
    throw new Error('Unsupported Windows packaging option');
  }
  const temp = await realpath(tmpdir());
  const templates = await mkdtemp(join(temp, 'most-nsis-'));
  if (dirname(templates) !== temp) throw new Error('Unexpected temporary template directory');
  const originalTemplates = nsis.nsisTemplatesDir;
  try {
    await cp(originalTemplates, templates, { recursive: true });
    // SetOutPath creates /D paths before the project's validation hooks run.
    await removeEarlyDirectoryCreation(templates, 'installer.nsi', '.onInit');
    await removeEarlyDirectoryCreation(templates, 'uninstaller.nsh', 'un.onInit');
    nsis.nsisTemplatesDir = templates;
    const config = args.length === 0 ? undefined : {
      forceCodeSigning: true,
      afterPack: ({ packager }) => packager.signIf(join(packager.projectDir, 'dist', 'installer-helper.exe')),
    };
    await build({
      targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
      publish: 'never',
      config,
    });
  } finally {
    nsis.nsisTemplatesDir = originalTemplates;
    await rm(templates, { recursive: true, force: true });
  }
}

dist().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
