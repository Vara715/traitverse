import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4173'

export default defineConfig({
  testDir: '.',
  testMatch: 'spectator.spec.ts',
  outputDir: '../../../test-results/v3-spectator',
  timeout: 90_000,
  reporter: 'list',
  use: { baseURL, browserName: 'chromium' },
  webServer: {
    cwd: process.cwd(),
    command: 'pnpm --filter @traitverse/web preview --host 127.0.0.1 --port 4173 --strictPort',
    url: baseURL,
  },
})
