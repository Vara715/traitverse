import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
}

test('procedural generation validates inputs, reproduces fingerprints, previews fallback, edits, and launches', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Play Simulation' }).click()
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Create' }).click()

  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Procedural generator' }) })
  const seed = form.getByLabel('Seed', { exact: true })
  const count = form.getByLabel('Participants')
  const width = form.getByLabel('Width')
  const height = form.getByLabel('Height')

  // Invalid inputs show inline alerts and focus the first invalid control.
  await seed.fill('-1')
  await count.fill('11')
  await width.fill('0')
  await height.fill('20000')
  await form.getByRole('button', { name: 'Generate preview' }).click()
  await expect(seed).toBeFocused()
  await expect(seed).toHaveAttribute('aria-invalid', 'true')
  await expect(form.getByRole('alert')).toContainText('Seed must be a whole number')
  await expect(form.getByRole('alert')).toContainText('Participants must be a whole number')
  await expect(form.getByRole('alert')).toContainText('Width must be a whole number')
  await expect(form.getByRole('alert')).toContainText('Height must be a whole number')

  // Tiny dimensions use the validated fallback and explain it honestly.
  await form.getByLabel('Template').selectOption('lanes')
  await seed.fill('7')
  await count.fill('6')
  await width.fill('12')
  await height.fill('12')
  await form.getByRole('button', { name: 'Generate preview' }).click()
  const preview = page.getByRole('region', { name: 'Course preview' })
  await expect(preview).toContainText('Used validated fallback')

  // Same template, seed, count, and size reproduce the exact fingerprint.
  await form.getByLabel('Template').selectOption('gauntlet')
  await seed.fill('42')
  await width.fill('96')
  await height.fill('56')
  await form.getByRole('button', { name: 'Generate preview' }).click()
  const firstFingerprint = await preview.getByText(/^Fingerprint:/).innerText()
  await preview.getByRole('button', { name: 'Discard preview' }).click()
  await expect(seed).toBeFocused()
  await expect(preview).toHaveCount(0)

  await form.getByRole('button', { name: 'Generate preview' }).click()
  await expect(preview.getByText(/^Fingerprint:/)).toHaveText(firstFingerprint)

  // Deterministic Next seed advances to 43.
  await form.getByRole('button', { name: 'Next seed' }).click()
  await expect(seed).toHaveValue('43')
  await form.getByRole('button', { name: 'Generate preview' }).click()
  await expect(preview).toContainText('Seed 43')

  // Open in editor handoff and Play preview launch.
  await preview.getByRole('button', { name: 'Open in editor' }).click()
  await expect(page.getByTestId('editor-workspace')).toBeVisible()
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Create' }).click()
  await form.getByLabel('Seed', { exact: true }).fill('42')
  await form.getByRole('button', { name: 'Generate preview' }).click()
  await preview.getByRole('button', { name: 'Play preview' }).click()
  await expect(page.locator('.arena-canvas-host canvas')).toBeVisible()
  await page.getByRole('button', { name: 'Stop Run' }).click()
  await expect(page.getByText(/Incomplete run:|Run completed:/)).toBeVisible()
})

test('keyboard access, modal Escape capture, and reduced motion work across setup, editor, and arena', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByRole('button', { name: 'Play Simulation' }).click()
  await expect(page.locator('.game-shell')).toHaveAttribute('data-motion', 'reduced')

  // Scenario radiogroup supports Home/End in addition to Arrow keys.
  const choices = page.getByRole('radiogroup', { name: 'Scenario choices' })
  const firstRadio = choices.getByRole('radio').first()
  const lastRadio = choices.getByRole('radio').last()
  await firstRadio.focus()
  await firstRadio.press('End')
  await expect(lastRadio).toBeFocused()
  await expect(lastRadio).toBeChecked()
  await lastRadio.press('Home')
  await expect(firstRadio).toBeFocused()
  await expect(firstRadio).toBeChecked()

  // Launch paused arena and verify Home/End on dock tabs.
  await page.getByLabel('Start playing immediately').uncheck()
  await page.getByRole('button', { name: 'Quick Start', exact: true }).click()
  await expect(page.locator('.arena-canvas-host canvas')).toBeVisible()
  await expect(page.locator('.game-arena')).toHaveAttribute('data-motion', 'reduced')
  const rankingTab = page.getByRole('tab', { name: 'Ranking' })
  const resultsTab = page.getByRole('tab', { name: 'Results' })
  await rankingTab.focus()
  await rankingTab.press('End')
  await expect(resultsTab).toBeFocused()
  await resultsTab.press('Home')
  await expect(rankingTab).toBeFocused()

  // ConfirmRestartDialog Escape trap does not cancel LiveWorldTools pick mode underneath.
  await page.getByRole('button', { name: 'Live tools' }).click()
  await page.getByRole('button', { name: 'Place resource' }).click()
  await expect(page.getByRole('button', { name: 'Stop picking' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Step +1' }).click()
  await page.getByRole('button', { name: 'Restart' }).click()
  const dialog = page.getByRole('alertdialog', { name: 'Restart simulation?' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Restart' })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Stop picking' })).toHaveAttribute('aria-pressed', 'true')
})

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 844 },
  { width: 1440, height: 900 },
] as const) {
  test(`no horizontal overflow across setup, create, editor, and arena layouts at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.goto('/')
    await page.getByRole('button', { name: 'Play Simulation' }).click()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Create' }).click()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Editor' }).click()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await page.getByRole('button', { name: 'Test Play' }).click()
    await expect(page.locator('.arena-canvas-host canvas')).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    const cinematicButton = page.getByRole('button', { name: 'Cinematic' })
    await cinematicButton.click()
    await expect(cinematicButton).toHaveAttribute('aria-pressed', 'true')
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    const portraitButton = page.getByRole('button', { name: '9:16' })
    await portraitButton.click()
    await expect(portraitButton).toHaveAttribute('aria-pressed', 'true')
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
}

test('repeated arena mount, run, and teardown cycles keep canvas and DOM counts bounded', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.goto('/')
  await page.getByRole('button', { name: 'Play Simulation' }).click()

  const domCounts: number[] = []
  for (let cycle = 0; cycle < 5; cycle += 1) {
    await page.getByLabel('Start playing immediately').uncheck()
    await page.getByRole('button', { name: 'Quick Start', exact: true }).click()
    await expect(page.locator('.arena-canvas-host canvas')).toHaveCount(1)
    await page.getByRole('button', { name: 'Step +1' }).click()
    await expect(page.getByRole('region', { name: 'Simulation playback controls' })).toContainText('1 / 1800')
    domCounts.push(await page.evaluate(() => document.querySelectorAll('*').length))
    await page.getByRole('button', { name: 'Stop Run' }).click()
    await expect(page.getByText(/Incomplete run: 0\/6 finished, 6 DNF/)).toBeVisible()
    await page.getByRole('button', { name: 'Setup', exact: true }).click()
    await expect(page.locator('.arena-canvas-host canvas')).toHaveCount(0)
  }

  expect(pageErrors).toEqual([])
  const baseline = domCounts[0]!
  const final = domCounts[domCounts.length - 1]!
  expect(final - baseline).toBeLessThanOrEqual(40)
})
