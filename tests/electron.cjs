const { app, BrowserWindow, ipcMain, protocol } = require('electron');
const { join, resolve } = require('node:path');
const assert = require('node:assert/strict');
const { launch } = require('./main/harness.cjs');

const packaged = process.argv.includes('--archive');
const output = packaged
  ? resolve('dist/installer/win-unpacked/resources/app.asar/app/out')
  : resolve('app/out');
app.setPath('userData', resolve('.audit/electron'));
protocol.registerSchemesAsPrivileged([{ scheme: 'tunnel', privileges: { standard: true, secure: true } }]);
const watchdog = setTimeout(() => app.exit(1), 20000);

app.whenReady().then(async () => {
  const { handlers } = await launch(join(output, 'main.cjs'));
  const failures = [];
  protocol.handle('tunnel', async request => {
    const response = await handlers.tunnel(request);
    if (!response.ok) failures.push(new URL(request.url).pathname);
    return response;
  });
  let ready = false;
  ipcMain.on('vpn:state-ready', () => { ready = true; });
  ipcMain.handle('vpn:request', (_event, method) => {
    assert.equal(method, 'getState');
    assert.ok(ready);
    return { snapshot: {
      revision: 1,
      state: {
        status: 'disconnected', selectedId: 'test:1',
        subscriptions: [{ id: 'test', name: 'Test', servers: [{ id: 'test:1', name: '🇫🇮 Helsinki' }] }],
      },
    } };
  });
  const window = new BrowserWindow({
    show: false, width: 960, height: 620,
    webPreferences: { preload: join(output, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.on('console-message', details => {
    if (details.level === 'error') failures.push(details.message);
  });
  await window.loadURL('tunnel://app/index.html');
  const result = await window.webContents.executeJavaScript(`
    (async () => {
      while (!document.querySelector('img.server-flag')) await new Promise(resolve => setTimeout(resolve, 50));
      await document.fonts.ready;
      return [document.title, document.querySelector('.next-country').textContent,
        document.querySelector('#connection-button').disabled, document.fonts.check('14px Inter'),
        typeof window.require, Object.keys(window.vpn).length];
    })()
  `);
  assert.deepEqual(result, ['Most', 'Helsinki', false, true, 'undefined', 13]);
  assert.deepEqual(failures, []);
  console.log('Electron window, preload, CSP, flag and font OK', packaged ? '(ASAR)' : '(local)');
  clearTimeout(watchdog);
  window.close();
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
