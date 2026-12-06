import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: 'acceptance.spec.ts',
  workers: 1,
  timeout: 120000,
  use: {
    baseURL: 'http://localhost:4174',
    launchOptions: process.env.ECONOMIC_CHROMIUM ? { executablePath: process.env.ECONOMIC_CHROMIUM } : {},
  },
  webServer: {
    command: 'npm run preview -- --host localhost --port 4174 --strictPort --bypass-lock',
    url: 'http://localhost:4174',
    reuseExistingServer: false,
  },
})
