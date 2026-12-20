import { expect, test } from '@playwright/test'

test('starts with six agents and supports both lineup limits', async ({ page }) => {
  await page.goto('/')
  const selector = page.getByRole('combobox', { name: 'Agents' })
  const agents = page.getByRole('list', { name: 'Agents in the starting lineup' }).getByRole('listitem')
  await expect(selector).toHaveValue('6')
  await expect(agents).toHaveCount(6)
  await selector.selectOption('2')
  await expect(agents).toHaveCount(2)
  await selector.selectOption('10')
  await expect(agents).toHaveCount(10)
})

test('opens the built application and remembers the selected profile', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  await expect(page).toHaveTitle('Traitverse')
  await expect(page.getByRole('heading', { name: 'Balanced trait weights' })).toBeVisible()
  await expect(page.locator('.recharts-surface').first()).toBeVisible()
  await page.getByRole('button', { name: 'Focused' }).click()
  await expect(page.getByText('Discipline 4', { exact: true })).toBeAttached()
  await expect(page.getByRole('status')).toHaveText('Saved locally')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Focused trait weights' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Focused' })).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})
