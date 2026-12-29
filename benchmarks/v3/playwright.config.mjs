import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const baseURL = 'http://127.0.0.1:4174'
export default defineConfig({
  testDir: '.', testMatch: 'persistence.spec.mjs', outputDir: '../../test-results/v3-persistence',
  use: { baseURL, browserName: 'chromium' },
  reporter: 'list', workers: 1, timeout: 90_000,
  webServer: {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    command: 'pnpm --filter @traitverse/web dev --host 127.0.0.1 --port 4174 --strictPort',
    url: baseURL, reuseExistingServer: false,
  },
})
