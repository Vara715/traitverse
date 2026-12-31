import { expect, test } from '@playwright/test'

test('Game and Analysis views switch cleanly while preserving simulation, selection, playback, and audio preferences', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))

  await page.goto('/')
  await page.getByRole('button', { name: 'Play Simulation' }).click()
  await page.getByLabel('Start playing immediately').uncheck()
  await page.getByRole('button', { name: 'Quick Start', exact: true }).click()

  await expect(page.locator('.arena-canvas-host canvas')).toBeVisible()
  await expect(page.locator('.game-arena')).toHaveAttribute('data-arena-mode', 'game')
  await expect(page.getByRole('button', { name: 'Silent' })).toBeVisible()

  // Advance 2 ticks and select Ada.
  await page.getByRole('button', { name: 'Step +1' }).click()
  await page.getByRole('button', { name: 'Step +1' }).click()
  const controls = page.getByRole('region', { name: 'Simulation playback controls' })
  await expect(controls).toContainText('2 / 1800')
  const speed = controls.getByRole('button', { name: '5×', exact: true })
  await speed.click()
  await expect(speed).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('list', { name: 'Agent rankings' }).getByRole('button', { name: /Ada/ }).click()
  const runIdText = await page.locator('header [title^="run:"]').innerText()
  await page.getByRole('tab', { name: 'Events' }).click()
  await page.getByRole('button', { name: 'Decisions', exact: true }).click()
  const history = page.getByRole('log', { name: 'Simulation event feed' })
  const recordedEvents = await history.innerText()

  // Switch to Analysis view via keyboard shortcut V — simulation, tick, runId, and selection must stay intact.
  await page.keyboard.press('v')
  await expect(page.locator('.game-arena')).toHaveAttribute('data-arena-mode', 'analysis')
  await expect(controls).toContainText('2 / 1800')
  await expect(page.locator('header [title^="run:"]')).toHaveText(runIdText)
  await expect(speed).toHaveAttribute('aria-pressed', 'true')
  await expect(controls.getByRole('button', { name: 'Resume' })).toBeEnabled()
  await expect(page.getByRole('tab', { name: 'Analysis' })).toHaveAttribute('aria-selected', 'true')

  // Open Analysis tab and verify conflicts, directional relationships, and learning sections exist.
  await page.getByRole('tab', { name: 'Analysis' }).click()
  await expect(page.getByRole('region', { name: 'Detected conflicts and tensions' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Directional relationships' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Team learning overview' })).toBeVisible()

  // Verify Inspector shows score contributions and winner margin.
  await page.getByRole('tab', { name: 'Inspector' }).click()
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Ada', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Latest recorded decision' })).toBeVisible()

  // Switch back to Game view via button — tick and selection remain preserved.
  await page.getByRole('button', { name: 'Game', exact: true }).click()
  await expect(page.locator('.game-arena')).toHaveAttribute('data-arena-mode', 'game')
  await expect(controls).toContainText('2 / 1800')
  await expect(speed).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('tab', { name: 'Events' }).click()
  await expect(history).toHaveText(recordedEvents, { useInnerText: true })
  await expect(page.getByRole('toolbar', { name: 'Camera and display controls' }).getByRole('button', { name: 'Center', exact: true })).toBeEnabled()

  // Enable sound via keyboard M and verify persistence across reload.
  await page.keyboard.press('m')
  await expect(page.getByRole('button', { name: 'Sound', exact: true })).toBeVisible()
  const mixer = page.getByRole('button', { name: 'Adjust sound levels' })
  await mixer.click()
  const master = page.getByRole('dialog', { name: 'Quick audio preferences' }).getByRole('slider', { name: /Master/ })
  await master.press('ArrowLeft')
  await expect(master).toHaveValue('55')
  await master.press('Escape')
  await expect(mixer).toBeFocused()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.locator('[data-audio-status="saved"]')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Play Simulation' }).click()
  await page.getByLabel('Start playing immediately').uncheck()
  await page.getByRole('button', { name: 'Quick Start', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sound', exact: true })).toBeVisible()
  await mixer.click()
  await expect(master).toHaveValue('55')
  await mixer.press('Escape')

  // Restore silent mode cleanly.
  await page.keyboard.press('m')
  await expect(page.getByRole('button', { name: 'Silent', exact: true })).toBeVisible()

  expect(errors).toEqual([])
})

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
]) {
  test(`no horizontal overflow in Game or Analysis view at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.goto('/')
    await page.getByRole('button', { name: 'Play Simulation' }).click()
    await page.getByLabel('Start playing immediately').uncheck()
    await page.getByRole('button', { name: 'Quick Start', exact: true }).click()
    await expect(page.locator('.arena-canvas-host canvas')).toBeVisible()

    const gameOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(gameOverflow).toBeLessThanOrEqual(1)

    await page.getByRole('button', { name: 'Analysis', exact: true }).click()
    const analysisOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(analysisOverflow).toBeLessThanOrEqual(1)
  })
}

test('victory presentation appears at run completion and respects reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByRole('button', { name: 'Play Simulation' }).click()
  await page.getByRole('button', { name: 'Quick Start', exact: true }).click()
  await expect(page.locator('.game-arena')).toHaveAttribute('data-motion', 'reduced')
  await page.getByRole('button', { name: '10×' }).click()
  await expect(page.getByRole('status', { name: 'Run outcome presentation' })).toBeVisible({ timeout: 90_000 })
  await expect(page.getByRole('list', { name: 'Victory podium' })).toBeVisible()
  await expect(page.locator('.tv-confetti')).toHaveCount(0)
})
