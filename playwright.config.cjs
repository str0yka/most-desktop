const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests/ui',
  outputDir: '.audit/playwright',
  workers: 2,
  forbidOnly: true,
  use: {
    browserName: 'chromium',
    viewport: { width: 960, height: 620 },
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
  },
});
