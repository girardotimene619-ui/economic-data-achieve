import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1668, height: 943 },
    baseURL: 'http://localhost:4173',
    launchOptions: process.env.ECONOMIC_CHROMIUM ? { executablePath: process.env.ECONOMIC_CHROMIUM } : {},
  },
  webServer: {
    command: 'npm run preview -- --host localhost --port 4173 --strictPort --bypass-lock',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
  },
})
