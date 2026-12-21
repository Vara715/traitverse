import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import base from '../../../playwright.config'

const buildDir = '../../tests/e2e/quick-start/build'

export default defineConfig({
  ...base,
  testDir: '.',
  testMatch: 'course.spec.ts',
  outputDir: './artifacts',
  timeout: 180_000,
  webServer: {
    command: [
      `node node_modules/vite/bin/vite.js build --configLoader runner --outDir ${buildDir}`,
      `node node_modules/vite/bin/vite.js preview --configLoader runner --outDir ${buildDir} --host 127.0.0.1 --port 4173 --strictPort`,
    ].join(' && '),
    url: 'http://127.0.0.1:4173',
    cwd: fileURLToPath(new URL('../../../apps/web/', import.meta.url)),
    timeout: 120_000,
    reuseExistingServer: false,
  },
})
