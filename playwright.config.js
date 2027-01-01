import { defineConfig, devices } from '@playwright/test';
const only = process.env.BROWSER;
const all = [
  { name: 'chromium', use: { ...devices['Desktop Chrome'], permissions: ['clipboard-read', 'clipboard-write'] } },
  { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  { name: 'chromium-phone', use: { ...devices['Pixel 7'], permissions: ['clipboard-read', 'clipboard-write'] } },
  { name: 'webkit-phone', use: { ...devices['iPhone 14'] } },
];
export default defineConfig({
  testDir: 'e2e', fullyParallel: true, workers: process.env.CI ? 3 : 1, retries: process.env.CI ? 1 : 0, timeout: 40_000, reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://localhost:5178/', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'npx http-server -p 5178 -c-1 --silent', url: 'http://localhost:5178/', reuseExistingServer: true },
  projects: all.filter((p) => !only || p.name.startsWith(only)),
});
