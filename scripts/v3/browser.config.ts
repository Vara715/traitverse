import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import smoke from '../../playwright.config'
import course from '../../tests/e2e/quick-start/playwright.config'

// Both projects use the production build served by preview.mjs. Let the
// Playwright baseURL fixture pick up its address in each worker.
const { webServer, use, ...base } = smoke
if (!webServer || !use || !smoke.testMatch || !course.testMatch || !course.timeout || !course.use) {
  throw Error('Expected the smoke and Quick Start project settings')
}
function previewOptions({ baseURL, ...options }: NonNullable<typeof smoke.use>) {
  if (!baseURL) throw Error('Expected a configured preview origin')
  return options
}

const defaultOutputDir = fileURLToPath(new URL('../../test-results/v3-browser', import.meta.url))
const outputDir = process.env.V3_BROWSER_OUTPUT ? resolve(process.env.V3_BROWSER_OUTPUT) : defaultOutputDir
const reportFile = process.env.V3_BROWSER_REPORT ? resolve(process.env.V3_BROWSER_REPORT) : join(outputDir, 'report.json')

export default defineConfig({
  ...base,
  fullyParallel: true,
  globalSetup: './preview.mjs',
  testDir: '../../tests',
  outputDir,
  reporter: [['list'], ['json', { outputFile: reportFile }]],
  projects: [
    { name: 'smoke', testDir: '../../tests/smoke', testMatch: smoke.testMatch, use: previewOptions(use) },
    { name: 'quick-start', testDir: '../../tests/e2e/quick-start', testMatch: course.testMatch,
      timeout: course.timeout, use: previewOptions(course.use) },
  ],
})
