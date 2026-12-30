import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import smoke from '../../playwright.config'
import course from '../../tests/e2e/quick-start/playwright.config'
import { safeResultsPath } from './paths.mjs'

// All projects use the production build served by preview.mjs. Let the
// Playwright baseURL fixture pick up its address in each worker.
const { webServer, use, ...base } = smoke
if (!webServer || !use || !smoke.testMatch || !course.testMatch || !course.timeout || !course.use) {
  throw Error('Expected the smoke and Quick Start project settings')
}
function previewOptions({ baseURL, ...options }: NonNullable<typeof smoke.use>) {
  if (!baseURL) throw Error('Expected a configured preview origin')
  return options
}

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const resultsRoot = resolve(repoRoot, 'test-results')
const defaultOutputDir = join(resultsRoot, 'v3-browser')
const outputDir = process.env.V3_BROWSER_OUTPUT
  ? safeResultsPath(repoRoot, process.env.V3_BROWSER_OUTPUT, 'V3_BROWSER_OUTPUT')
  : defaultOutputDir
const reportFile = process.env.V3_BROWSER_REPORT
  ? safeResultsPath(repoRoot, process.env.V3_BROWSER_REPORT, 'V3_BROWSER_REPORT')
  : join(outputDir, 'report.json')

export default defineConfig({
  ...base,
  fullyParallel: true,
  globalSetup: './preview.mjs',
  testDir: '../../tests',
  outputDir,
  reporter: [['list'], ['json', { outputFile: reportFile }]],
  projects: [
    { name: 'smoke', testDir: '../../tests/smoke', testMatch: smoke.testMatch, use: previewOptions(use) },
    { name: 'recovery', testDir: '../../tests/v3/persistence', testMatch: smoke.testMatch,
      timeout: 90_000, use: previewOptions(use) },
    { name: 'web-stability', testDir: '../../tests/v3/web-stability', testMatch: smoke.testMatch,
      use: previewOptions(use) },
    { name: 'quick-start', testDir: '../../tests/e2e/quick-start', testMatch: course.testMatch,
      timeout: course.timeout, use: previewOptions(course.use) },
  ],
})
