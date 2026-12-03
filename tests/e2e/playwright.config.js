// End-to-end tests: the real app in iPhone-sized Chrome and Safari engines, against a fake sheet with made-up data.
const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: '.',
  timeout: 45000,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,   // one retry on GitHub (slow shared machines); a real bug fails twice
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../../playwright-report' }]],
  outputDir: '../../test-results',
  use: {
    baseURL: 'http://127.0.0.1:8799',
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  webServer: {
    command: 'python -m http.server 8799 --bind 127.0.0.1 --directory web',
    stdout: 'ignore', stderr: 'ignore',
    cwd: '../..',
    url: 'http://127.0.0.1:8799/index.html',
    reuseExistingServer: true
  },
  projects: [
    { name: 'iphone-safari', use: { ...devices['iPhone 13'] } },
    { name: 'android-chrome', use: { ...devices['Pixel 7'] } },
    { name: 'iphone-dark', use: { ...devices['iPhone 13'], colorScheme: 'dark' }, grep: /@visual/ }
  ]
});
