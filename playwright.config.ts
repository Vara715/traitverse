import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4173'

export default defineConfig({
  testDir: './tests/smoke',
  testMatch: '**/*.spec.ts',
  reporter: 'list',
  forbidOnly: !!process.env.CI,
  use: { baseURL, browserName: 'chromium' },
  webServer: {
    command: 'pnpm --filter @traitverse/web preview --host 127.0.0.1 --port 4173 --strictPort',
    stdout: 'pipe',
    url: baseURL,
    reuseExistingServer: false,
  },
})
