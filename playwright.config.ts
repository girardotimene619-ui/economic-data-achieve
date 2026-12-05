import { defineConfig, devices } from '@playwright/test'

const dev = process.env.ECONOMIC_E2E_DEV === '1'
const port = dev ? 5173 : 4173
const url = 'http://localhost:' + port

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1668, height: 943 },
    baseURL: url,
    launchOptions: process.env.ECONOMIC_CHROMIUM ? { executablePath: process.env.ECONOMIC_CHROMIUM } : {},
  },
  webServer: {
    command: (dev ? 'npm run dev' : 'npm run preview') + ' -- --host localhost --port ' + port + ' --strictPort --bypass-lock',
    url,
    reuseExistingServer: !process.env.CI,
  },
})
