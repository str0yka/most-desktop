const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: __dirname,
  outputDir: '../../.audit/ui/results',
  snapshotPathTemplate: '{testDir}/baseline/{arg}{ext}',
  forbidOnly: true,
  updateSnapshots: 'none',
  use: {
    browserName: 'chromium',
    launchOptions: { args: ['--disable-lcd-text', '--font-render-hinting=none'] },
    viewport: { width: 960, height: 620 },
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'Europe/Moscow',
    reducedMotion: 'reduce',
    actionTimeout: 5000,
  },
  expect: {
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', threshold: 0.1, maxDiffPixelRatio: 0.001 },
  },
});
