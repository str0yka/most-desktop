const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { _electron: electron, expect } = require('@playwright/test');

async function checkWindow(options) {
  const app = await electron.launch({ ...options, timeout: 30_000 });
  try {
    const page = await app.firstWindow({ timeout: 15_000 });
    await expect(page.locator('#subscription-empty')).toHaveText('No subscriptions yet.', { timeout: 15_000 });
    assert.equal(page.url(), 'tunnel://app/index.html');
    await expect(page.locator('#connection-status')).toHaveText('Disconnected');
    await expect(page.locator('#connection-button')).toBeDisabled();
    await expect(page.locator('#subscription-trigger')).toBeEnabled();
    await expect(page.locator('#connection-error')).toBeHidden();
    const resources = await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map(image => image.decode()));
      return {
        inter: [...document.fonts].some(font => font.family.includes('Inter') && font.status === 'loaded'),
        styles: document.styleSheets.length,
        bridge: Object.keys(window.vpn).length,
        node: typeof window.require,
      };
    });
    assert.deepEqual(resources, { inter: true, styles: 7, bridge: 13, node: 'undefined' });
    console.log('Most loaded the empty profile, isolated bridge and renderer resources.');
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
    throw new Error('This test requires the disposable Windows installer runner and its empty profile.');
  }
  checkWindow({ executablePath: resolve('dist/installer/win-unpacked/Most.exe') }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { checkWindow };
