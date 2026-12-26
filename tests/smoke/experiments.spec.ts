import { expect } from '@playwright/test'
import { button, downloadText, test } from './offline'

test('offline experiments cancel, release workers, rerun 100 seeds and export all outcomes', async ({ offlinePlayer: page }) => {
  test.setTimeout(360_000)
  await button(page, 'Experiments').click()
  const plan = page.getByRole('region', { name: 'Experiment plan' })
  await plan.getByLabel(/Explicit seeds/).fill('1-100')
  await plan.getByLabel(/Start rotations/).fill('1')
  await plan.getByLabel(/Worker pool size/).fill('2')
  const run = button(page, 'Run 100 Simulations')
  let created = 0, closed = 0
  page.on('worker', worker => {
    if (!worker.url().includes('experiment.worker')) return
    created++
    worker.once('close', () => { closed++ })
  })
  await run.click()
  await expect(page.getByText('Running bounded worker pool')).toBeVisible()
  await expect.poll(() => created).toBe(2)
  await button(page, 'Cancel Batch').click()
  await expect(page.getByRole('heading', { name: /^Cancelled batch/ })).toBeVisible({ timeout: 20_000 })
  const cleanup = page.getByText(/^Worker pool cleanup:/)
  await expect(cleanup).toContainText(/active 0 · queued cancelled [1-9]\d* · disposed yes/)
  await expect(page.getByText('100 / 100 settled (100%)')).toBeVisible()
  await expect.poll(() => [created, closed]).toEqual([2, 2])
  await run.click()
  await expect(page.getByText('Batch finished', { exact: true })).toBeVisible({ timeout: 300_000 })
  await expect(cleanup).toContainText('created 2 (max 2) · released 2 · active 0 · queued cancelled 0 · disposed yes')
  await expect.poll(() => [created, closed]).toEqual([4, 4])
  await expect(page.getByRole('heading', { name: /Start-slot rotation balance/ })).toBeVisible()
  const data = JSON.parse(await downloadText(page, 'Export JSON')) as {
    metadata: { completedRecords: number; incompleteRecords: number }
    records: { seed: number; status: string }[]
    incompleteRuns: { seed: number; status: string }[]
  }
  expect(data.metadata).toMatchObject({ plannedRuns: 100, totalRecords: 100, cancelledRecords: 0,
    failedRecords: 0, partialRecords: 0 })
  expect(data.records.length).toBeGreaterThan(0)
  expect(data.records).toHaveLength(data.metadata.completedRecords)
  expect(data.incompleteRuns).toHaveLength(data.metadata.incompleteRecords)
  expect(data.records.every(r => r.status === 'completed')).toBe(true)
  expect(data.incompleteRuns.every(r => r.status === 'incomplete')).toBe(true)
  expect([...data.records, ...data.incompleteRuns].map(r => r.seed).sort((a, b) => a - b))
    .toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
})
