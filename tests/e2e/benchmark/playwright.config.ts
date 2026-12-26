import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import base from '../../../playwright.config'

export default defineConfig({
  ...base,
  testDir: '.',
  testMatch: 'ten-agents.spec.ts',
  outputDir: './artifacts',
  workers: 1,
  timeout: 90_000,
  use: { ...base.use, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  webServer: {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    command: 'pnpm --filter @traitverse/web preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
  },
})
